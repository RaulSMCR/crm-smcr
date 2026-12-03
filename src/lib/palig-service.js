import { randomUUID } from "node:crypto";
import { registrarPagoManual } from "@/lib/pagos-manuales";
import { PALIG_PROFESSIONAL_SLUG, avisoDeMontoPalig, esPalig, fechaCostaRica, montoHabitual, validarPagoPalig } from "@/lib/palig-policy";
import { completarPalig, validarPlantillaPalig, PaligError } from "@/lib/palig-pdf";
import { descargarPlantillaPalig, guardarPalig, leerArchivoPalig } from "@/lib/palig-storage";

export const PALIG_CLAIM_SELECT = {
  id: true, appointmentId: true, invoiceId: true, professionalId: true, patientId: true,
  generatedFormUrl: true, paymentProofUrl: true, templateSnapshotUrl: true, status: true,
  signedFormUploadedAt: true, emailSentAt: true, firmaVersion: true, firmadoAt: true,
  invoice: { select: { id: true, invoiceNumber: true, invoiceDate: true, feStatus: true, feNumber: true, feXml: true, status: true, total: true } },
};

export function resumenPalig(claim) {
  return {
    id: claim.id, invoiceId: claim.invoiceId, invoiceNumber: claim.invoice?.invoiceNumber,
    date: claim.invoice?.invoiceDate, amount: Number(claim.invoice?.total || 0), status: claim.status,
    feStatus: claim.invoice?.feStatus,
    signed: Boolean(claim.signedFormUploadedAt), emailSent: Boolean(claim.emailSentAt),
    // Firmado desde el panel y todavía sin enviar: se puede revisar y reenviar.
    firmadoEnPanel: Boolean(claim.firmadoAt), firmaVersion: claim.firmaVersion ?? null,
    // Un pago por ONVO no tiene comprobante subido: lo confirmó el procesador.
    tieneComprobante: Boolean(claim.paymentProofUrl),
    invoiceReady: claim.invoice?.feStatus === "ACCEPTED" && Boolean(claim.invoice?.feNumber && claim.invoice?.feXml) && ["PAID", "OPEN"].includes(claim.invoice?.status),
  };
}

/** Inicio y fin del día tico de un instante. */
function diaCR(fecha) {
  const ymd = fechaCostaRica(fecha);
  const desde = new Date(`${ymd}T00:00:00-06:00`);
  return { gte: desde, lt: new Date(desde.getTime() + 24 * 3600_000) };
}

/**
 * Servicio de la factura cuando el pago no se asocia a una sesión: el de la
 * última sesión del paciente con Raúl, o el primero de Raúl que se puede
 * facturar. De ahí salen el CABYS y el impuesto.
 */
async function servicioParaFacturar(db, patientId, professionalId) {
  const ultima = await db.appointment.findFirst({
    where: { patientId, professionalId, service: { cabysCode: { not: null }, taxId: { not: null } } },
    orderBy: { date: "desc" },
    select: { serviceId: true },
  });
  if (ultima?.serviceId) return ultima.serviceId;
  const asignacion = await db.serviceAssignment.findFirst({
    where: { professionalId, status: "APPROVED", service: { isActive: true, cabysCode: { not: null }, taxId: { not: null } } },
    select: { serviceId: true },
  });
  return asignacion?.serviceId || null;
}

/** Prepara y guarda las tres copias privadas del trámite. Nada se sobrescribe. */
async function prepararDocumentos(patient, proof, fechaDeAtencion) {
  const comprobante = await leerArchivoPalig(proof, { proof: true });
  const original = await descargarPlantillaPalig(patient.insuranceTemplateUrl, patient.id);
  const template = await validarPlantillaPalig(original);
  const generated = await completarPalig(template, { date: fechaDeAtencion, final: true });
  const claimId = randomUUID();
  const base = `${claimId}/palig`;
  return {
    claimId,
    templateSnapshotUrl: await guardarPalig("insurance-signed-forms", `${base}/template.pdf`, original),
    generatedFormUrl: await guardarPalig("insurance-signed-forms", `${base}/form.pdf`, generated),
    paymentProofUrl: await guardarPalig("insurance-signed-forms", `${base}/proof.${comprobante.extension}`, comprobante.bytes, comprobante.mime),
  };
}

/**
 * Lo que suele pagar cada paciente: la mediana de sus últimos cinco cobros PALIG
 * pagados. Quedan fuera las facturas anuladas con nota de crédito, para que un
 * monto mal facturado (la 0221) no pase a ser el «habitual».
 *
 * @returns {Promise<Map<string, number>>} patientId → monto
 */
export async function montosHabitualesPalig(db, professionalId, patientIds) {
  const ids = [...new Set((patientIds || []).filter(Boolean))];
  if (!professionalId || !ids.length) return new Map();
  const claims = await db.insuranceClaim.findMany({
    where: {
      professionalId, patientId: { in: ids },
      invoice: { status: "PAID", invoiceType: "CUSTOMER_INVOICE", creditNotes: { none: {} } },
    },
    select: { patientId: true, invoice: { select: { total: true } } },
    orderBy: { createdAt: "desc" },
  });
  const porPaciente = new Map();
  for (const c of claims) {
    const lista = porPaciente.get(c.patientId) || [];
    if (lista.length < 5) lista.push(Number(c.invoice.total));
    porPaciente.set(c.patientId, lista);
  }
  return new Map([...porPaciente].map(([id, montos]) => [id, montoHabitual(montos)]).filter(([, m]) => m));
}

// Una nota de crédito que no se canceló anula la factura (la 0221 → 0100).
const SIN_NOTA_DE_CREDITO = { none: { status: { not: "CANCELLED" } } };

/**
 * Pagos ya facturados de pacientes PALIG que no tienen formulario: los que se
 * registraron desde pagos manuales, o por ONVO antes de que el paciente tuviera
 * plantilla (el aviso de ONVO solo arma el formulario si ya la había). Incluye a
 * los que todavía no tienen plantilla, marcados, para que no parezca que faltan.
 */
export async function facturasSinFormularioPalig(db, professionalId, { ahora = new Date() } = {}) {
  if (!professionalId) return [];
  const facturas = await db.invoice.findMany({
    where: {
      professionalId, invoiceType: "CUSTOMER_INVOICE", status: "PAID", insuranceClaim: null,
      paymentDate: { gte: new Date(ahora.getTime() - 60 * 24 * 3600_000) },
      creditNotes: SIN_NOTA_DE_CREDITO,
      contact: { isActive: true, insuranceName: { not: null } },
    },
    select: { id: true, invoiceNumber: true, total: true, paymentDate: true, contact: { select: { id: true, name: true, insuranceName: true, insuranceTemplateUrl: true, insuranceTemplateProId: true } } },
    orderBy: { paymentDate: "desc" },
    take: 30,
  });
  return facturas.filter((f) => esPalig(f.contact.insuranceName)).map((f) => ({
    id: f.id, invoiceNumber: f.invoiceNumber, total: Number(f.total), paymentDate: f.paymentDate.toISOString(),
    patientId: f.contact.id, patientName: f.contact.name,
    templateReady: Boolean(f.contact.insuranceTemplateUrl && f.contact.insuranceTemplateProId === professionalId),
  }));
}

/**
 * Formulario PALIG para un pago que YA se facturó. No emite otra factura ni
 * pide comprobante: el pago quedó registrado al facturarlo y el comprobante no
 * viaja al paciente. Lo arma igual que el aviso de ONVO (generarTramiteDePago),
 * con la fecha de pago de la factura como «fecha de atención».
 *
 * Solo sobre facturas del propio profesional: quien llama pasa el suyo.
 */
export async function generarFormularioDeFactura(db, { professionalId, invoiceId }) {
  if (typeof invoiceId !== "string" || !invoiceId.trim() || invoiceId.length > 100) throw new PaligError("Seleccione la factura.");
  const invoice = await db.invoice.findUnique({ where: { id: invoiceId }, select: {
    id: true, professionalId: true, invoiceType: true, status: true, paymentDate: true, appointmentId: true,
    insuranceClaim: { select: { id: true } },
    creditNotes: { where: { status: { not: "CANCELLED" } }, select: { id: true } },
    contact: { select: { id: true, isActive: true, insuranceName: true, insuranceTemplateUrl: true, insuranceTemplateProId: true } },
  } });
  if (!professionalId || !invoice || invoice.professionalId !== professionalId || invoice.invoiceType !== "CUSTOMER_INVOICE") {
    throw new PaligError("Factura no encontrada.", 404);
  }
  if (invoice.status !== "PAID" || !invoice.paymentDate) throw new PaligError("La factura no tiene un pago registrado.", 409);
  if (invoice.creditNotes.length) throw new PaligError("Esa factura está anulada con una nota de crédito: el formulario va con la factura que la reemplazó.", 409);
  if (invoice.insuranceClaim) throw new PaligError("Esa factura ya tiene su formulario. Búsquelo en «Firmar y enviar».", 409);
  const patient = invoice.contact;
  if (!patient?.isActive || !esPalig(patient.insuranceName)) throw new PaligError("El paciente no tiene PALIG registrado en su perfil.", 409);
  if (!patient.insuranceTemplateUrl || patient.insuranceTemplateProId !== professionalId) {
    throw new PaligError("Falta la plantilla PALIG del paciente: complétela primero.", 409);
  }
  const tramite = await generarTramiteDePago(db, {
    patientId: patient.id, professionalId, invoiceId: invoice.id, appointmentId: invoice.appointmentId, paymentDate: invoice.paymentDate,
  });
  if (!tramite) throw new PaligError("Falta la plantilla PALIG del paciente: complétela primero.", 409);
  return tramite.claim;
}

/**
 * Pago PALIG por comprobante (decisión de Raúl, 2026-10-21 hora CR).
 *
 * El eje es el comprobante SINPE: el día en que se registra es el de la factura
 * y el de la «fecha de atención» del formulario. La plantilla que preparó Raúl
 * se entrega tal cual, con esa única fecha escrita. La sesión es opcional: si se
 * elige una, el pago la deja pagada; si no, la factura sale igual.
 *
 * Las copias del formulario, la plantilla y el comprobante se guardan ANTES de
 * registrar el ingreso: una caída de Storage nunca deja un pago emitido sin su
 * formulario. No se sobrescriben archivos.
 */
export async function generarPagoPalig(db, { patientId, appointmentId = null, monto, confirmado, proof, userId, referencia = null, montoRevisado = false }) {
  if (typeof patientId !== "string" || !patientId.trim() || patientId.length > 100) throw new PaligError("Seleccione el paciente.");
  if (appointmentId !== null && (typeof appointmentId !== "string" || appointmentId.length > 100)) throw new PaligError("La sesión elegida no es válida.");
  if (!Number.isFinite(monto) || monto <= 0 || monto > 99999999.99 || Math.abs(monto * 100 - Math.round(monto * 100)) > 0.0001) throw new PaligError("Indique el monto recibido con un máximo de dos decimales.");
  if (confirmado !== true) throw new PaligError("Confirme que recibió hoy este pago por SINPE Móvil.");
  // La referencia del comprobante queda en las notas de la factura; solo cifras,
  // letras y guiones, que es lo que traen los bancos.
  const ref = String(referencia || "").replace(/[^0-9A-Za-z-]/g, "").slice(0, 40) || undefined;

  const professional = await db.professionalProfile.findUnique({
    where: { slug: PALIG_PROFESSIONAL_SLUG },
    select: { id: true, slug: true, user: { select: { name: true } } },
  });
  const patient = await db.user.findUnique({
    where: { id: patientId },
    select: { id: true, name: true, isActive: true, insuranceName: true, insuranceTemplateUrl: true, insuranceTemplateProId: true },
  });
  if (!professional || !patient?.isActive) throw new PaligError("Paciente no disponible para el piloto.", 404);

  const cita = appointmentId
    ? await db.appointment.findUnique({ where: { id: appointmentId }, select: {
        id: true, patientId: true, professionalId: true, date: true, status: true, paymentStatus: true,
        professional: { select: { slug: true } },
      } })
    : null;
  if (appointmentId && !cita) throw new PaligError("La sesión elegida no existe.", 404);

  // Reenvío del mismo pago (doble clic, conexión caída): no se emite dos veces.
  const fechaPago = new Date();
  const previo = cita
    ? await db.insuranceClaim.findUnique({ where: { appointmentId: cita.id }, select: PALIG_CLAIM_SELECT })
    : await db.insuranceClaim.findFirst({ where: { patientId, professionalId: professional.id, paymentDate: diaCR(fechaPago) }, select: PALIG_CLAIM_SELECT });
  if (previo) {
    if (cita && previo.invoiceId && previo.generatedFormUrl) return previo;
    throw new PaligError(cita
      ? "La sesión ya tiene un trámite de seguro. Revíselo antes de crear otro."
      : "Ya hay un pago PALIG registrado hoy para este paciente: fírmelo y envíelo desde «Firmar y enviar», más abajo, en vez de registrarlo otra vez.", 409);
  }

  const valid = validarPagoPalig({ patient, professionalId: professional.id, cita, monto, confirmado, ahora: fechaPago });
  if (!valid.ok) throw new PaligError(valid.message, valid.status);

  // Un monto fuera de lo habitual se factura solo si se revisó aparte.
  const habitual = (await montosHabitualesPalig(db, professional.id, [patientId])).get(patientId) ?? null;
  const avisoMonto = avisoDeMontoPalig(monto, habitual);
  if (avisoMonto && montoRevisado !== true) throw new PaligError(`${avisoMonto} Si es correcto, marque que lo revisó.`, 409);

  const serviceId = cita ? null : await servicioParaFacturar(db, patientId, professional.id);
  if (!cita && !serviceId) throw new PaligError("Raúl no tiene un servicio con CABYS para facturar este pago.", 409);

  const { claimId, templateSnapshotUrl, generatedFormUrl, paymentProofUrl } = await prepararDocumentos(patient, proof, fechaPago);
  const palig = {
    claimId, templateSnapshotUrl, generatedFormUrl, paymentProofUrl,
    sourceTemplateUrl: patient.insuranceTemplateUrl, patientName: patient.name, professionalName: professional.user.name,
    pagoConfirmado: true,
  };

  let result;
  try {
    result = await registrarPagoManual(db, cita
      ? { appointmentId: cita.id, monto, cuenta: "SINPE_MOVIL", tipo: "FULL_100", fechaPago, referencia: ref, registradoPor: userId, palig }
      : {
          contactId: patient.id, serviceId, monto, cuenta: "SINPE_MOVIL", fechaPago, referencia: ref, registradoPor: userId, palig,
          descripcion: `Atención del ${fechaCostaRica(fechaPago).split("-").reverse().join("/")}`,
        });
  } catch (error) {
    if (["P2002", "P2034"].includes(error?.code)) {
      const concurrente = cita
        ? await db.insuranceClaim.findUnique({ where: { appointmentId: cita.id }, select: PALIG_CLAIM_SELECT })
        : await db.insuranceClaim.findFirst({ where: { patientId, professionalId: professional.id, paymentDate: diaCR(fechaPago) }, select: PALIG_CLAIM_SELECT });
      if (concurrente?.invoiceId && concurrente.generatedFormUrl) return concurrente;
      throw new PaligError("Otra operación está registrando el mismo pago. Actualice la pantalla antes de reintentar.", 409);
    }
    throw error;
  }
  if (!result.ok) throw new PaligError(result.message, result.status);
  return db.insuranceClaim.findUnique({ where: { id: claimId }, select: PALIG_CLAIM_SELECT });
}

/**
 * Formulario PALIG de un pago por ONVO (flujo estandarizado del 2026-11-03).
 *
 * Se arma solo, sin comprobante: el pago lo confirmó ONVO y la factura ya
 * salió. La «fecha de atención» es la del pago, como en el piloto. Queda listo
 * para que el profesional lo firme, lo revise y lo envíe; no se manda solo.
 *
 * Solo si el paciente es PALIG y su plantilla la armó el mismo profesional que
 * cobró: una plantilla con los datos de otro no puede salir con esta factura.
 * Idempotente por factura (InsuranceClaim.invoiceId es único): un reintento del
 * aviso de ONVO devuelve el trámite que ya estaba.
 *
 * @returns {Promise<{ claim: object, nuevo: boolean } | null>} null si no corresponde
 */
export async function generarTramiteDePago(db, { patientId, professionalId, invoiceId, appointmentId = null, paymentDate }) {
  const patient = await db.user.findUnique({
    where: { id: String(patientId || "") },
    select: { id: true, insuranceName: true, insuranceTemplateUrl: true, insuranceTemplateProId: true },
  });
  if (!patient || !esPalig(patient.insuranceName) || !patient.insuranceTemplateUrl) return null;
  if (!professionalId || patient.insuranceTemplateProId !== professionalId) return null;

  const existente = await db.insuranceClaim.findUnique({ where: { invoiceId }, select: PALIG_CLAIM_SELECT });
  if (existente) return { claim: existente, nuevo: false };

  // La sesión se vincula solo si ningún otro trámite la tiene: en una primera
  // cita, el adelanto y el saldo son dos pagos y dos formularios.
  const sesionLibre = appointmentId
    && !(await db.insuranceClaim.findUnique({ where: { appointmentId }, select: { id: true } }));

  const original = await descargarPlantillaPalig(patient.insuranceTemplateUrl, patient.id);
  const plantilla = await validarPlantillaPalig(original);
  const formulario = await completarPalig(plantilla, { date: paymentDate, final: true });
  const claimId = randomUUID();
  const base = `${claimId}/palig`;
  const templateSnapshotUrl = await guardarPalig("insurance-signed-forms", `${base}/template.pdf`, original);
  const generatedFormUrl = await guardarPalig("insurance-signed-forms", `${base}/form.pdf`, formulario);

  try {
    await db.insuranceClaim.create({ data: {
      id: claimId, patientId: patient.id, professionalId, invoiceId,
      appointmentId: sesionLibre ? appointmentId : null, paymentDate, status: "PENDING_SIGNED_FORM",
      templateSnapshotUrl, generatedFormUrl,
    } });
  } catch (error) {
    if (error?.code === "P2002") {
      const ganador = await db.insuranceClaim.findUnique({ where: { invoiceId }, select: PALIG_CLAIM_SELECT });
      if (ganador) return { claim: ganador, nuevo: false };
    }
    throw error;
  }
  return { claim: await db.insuranceClaim.findUnique({ where: { id: claimId }, select: PALIG_CLAIM_SELECT }), nuevo: true };
}
