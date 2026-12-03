import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ register: vi.fn(), read: vi.fn(), download: vi.fn(), save: vi.fn(), validate: vi.fn(), fill: vi.fn() }));
vi.mock("@/lib/pagos-manuales", () => ({ registrarPagoManual: mocks.register }));
vi.mock("@/lib/palig-storage", () => ({ leerArchivoPalig: mocks.read, descargarPlantillaPalig: mocks.download, guardarPalig: mocks.save }));
vi.mock("@/lib/palig-pdf", async (original) => ({ ...await original(), validarPlantillaPalig: mocks.validate, completarPalig: mocks.fill }));
import { facturasSinFormularioPalig, generarFormularioDeFactura, generarPagoPalig, generarTramiteDePago, resumenPalig } from "@/lib/palig-service";

// 21-oct-2026 a las 17:00 CR.
const AHORA = new Date("2026-10-21T23:00:00Z");
const paciente = { id: "u1", name: "Prueba", isActive: true, insuranceName: "PALIG", insuranceTemplateUrl: "insurance-templates/u1/a.pdf", insuranceTemplateProId: "p1" };
const cita = { id: "a1", patientId: "u1", professionalId: "p1", date: new Date("2026-10-14T22:00:00Z"), status: "COMPLETED", paymentStatus: "UNPAID", professional: { slug: "raul-olmedo" } };
const claim = { id: "c1", invoiceId: "i1", generatedFormUrl: "private/form.pdf", invoice: { invoiceNumber: "1", total: 40000, feStatus: "ACCEPTED", feNumber: "001", feXml: "PRIVATE_XML", status: "PAID" } };
const params = { patientId: "u1", monto: 40000, confirmado: true, proof: {}, userId: "operator" };
let db;
beforeEach(() => {
  vi.resetAllMocks(); vi.useFakeTimers(); vi.setSystemTime(AHORA);
  db = {
    professionalProfile: { findUnique: vi.fn().mockResolvedValue({ id: "p1", slug: "raul-olmedo", user: { name: "Raúl" } }) },
    user: { findUnique: vi.fn().mockResolvedValue(paciente) },
    appointment: { findUnique: vi.fn().mockResolvedValue(cita), findFirst: vi.fn().mockResolvedValue({ serviceId: "svc1" }) },
    serviceAssignment: { findFirst: vi.fn().mockResolvedValue({ serviceId: "svc-asig" }) },
    insuranceClaim: { findUnique: vi.fn().mockResolvedValue(null), findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
  };
  db.insuranceClaim.findUnique.mockImplementation(async ({ where }) => (where.id ? claim : null));
  mocks.read.mockResolvedValue({ bytes: Buffer.from("proof"), mime: "image/png", extension: "png" });
  mocks.download.mockResolvedValue(Buffer.from("original")); mocks.validate.mockResolvedValue(Buffer.from("template")); mocks.fill.mockResolvedValue(Buffer.from("filled"));
  mocks.save.mockImplementation(async (bucket, path) => `${bucket}/${path}`); mocks.register.mockResolvedValue({ ok: true });
});
afterEach(() => vi.useRealTimers());

describe("pago PALIG por comprobante", () => {
  it("sin sesión: factura suelta con fecha de hoy y formulario con la misma fecha", async () => {
    expect(await generarPagoPalig(db, params)).toEqual(claim);
    expect(mocks.save).toHaveBeenCalledTimes(3);
    expect(mocks.save.mock.invocationCallOrder[2]).toBeLessThan(mocks.register.mock.invocationCallOrder[0]);
    const data = mocks.register.mock.calls[0][1];
    expect(data).toMatchObject({ contactId: "u1", serviceId: "svc1", cuenta: "SINPE_MOVIL", monto: 40000, fechaPago: AHORA, registradoPor: "operator", descripcion: "Atención del 21/10/2026" });
    expect(data.appointmentId).toBeUndefined();
    // El formulario final solo recibe la fecha: la plantilla de Raúl no se pisa.
    expect(mocks.fill.mock.calls[0][1]).toEqual({ date: AHORA, final: true });
    expect(data.palig).toMatchObject({ patientName: "Prueba", sourceTemplateUrl: paciente.insuranceTemplateUrl, pagoConfirmado: true });
    expect(data.palig.paymentProofUrl).toContain(`${data.palig.claimId}/palig/proof.png`);
  });

  // 23-nov-2026: el OCR leyó «₡30,000.00» como 430 000 y la factura 0221 salió
  // así. Un monto que se aparta de lo que paga el paciente pide revisión aparte.
  it("no factura un monto fuera de lo habitual sin que se marque revisado", async () => {
    db.insuranceClaim.findMany.mockResolvedValue([30000, 30000, 30000].map((total) => ({ patientId: "u1", invoice: { total } })));
    await expect(generarPagoPalig(db, { ...params, monto: 430000 })).rejects.toThrow(/fueron de ₡30.000 y este es de ₡430.000/);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.register).not.toHaveBeenCalled();
    await generarPagoPalig(db, { ...params, monto: 430000, montoRevisado: true });
    expect(mocks.register.mock.calls[0][1].monto).toBe(430000);
  });

  it("el monto habitual no pide revisión", async () => {
    db.insuranceClaim.findMany.mockResolvedValue([{ patientId: "u1", invoice: { total: 40000 } }]);
    await generarPagoPalig(db, params);
    expect(mocks.register).toHaveBeenCalled();
  });

  it("con sesión de otro día: la deja pagada y la factura sigue siendo de hoy", async () => {
    await generarPagoPalig(db, { ...params, appointmentId: "a1" });
    const data = mocks.register.mock.calls[0][1];
    expect(data).toMatchObject({ appointmentId: "a1", tipo: "FULL_100", fechaPago: AHORA });
    expect(mocks.fill.mock.calls[0][1].date).toEqual(AHORA);
  });

  it("la referencia del comprobante llega a la factura, saneada", async () => {
    await generarPagoPalig(db, { ...params, referencia: " 2026-1027 <b>99</b> " });
    expect(mocks.register.mock.calls[0][1].referencia).toBe("2026-1027b99b");
    mocks.register.mockClear();
    await generarPagoPalig(db, { ...params, appointmentId: "a1", referencia: null });
    expect(mocks.register.mock.calls[0][1].referencia).toBeUndefined();
  });

  it("si el paciente no tiene sesiones, factura con el servicio de Raúl", async () => {
    db.appointment.findFirst.mockResolvedValue(null);
    await generarPagoPalig(db, params);
    expect(mocks.register.mock.calls[0][1].serviceId).toBe("svc-asig");
  });

  it("un segundo envío del mismo día sin sesión no emite otra factura", async () => {
    db.insuranceClaim.findFirst.mockResolvedValue(claim);
    await expect(generarPagoPalig(db, params)).rejects.toMatchObject({ status: 409 });
    expect(mocks.register).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
  });

  it("con sesión ya tramitada, devuelve los documentos existentes sin cobrar de nuevo", async () => {
    db.insuranceClaim.findUnique.mockResolvedValue(claim);
    expect(await generarPagoPalig(db, { ...params, appointmentId: "a1" })).toBe(claim);
    expect(mocks.register).not.toHaveBeenCalled(); expect(mocks.read).not.toHaveBeenCalled();
  });

  it("un fallo de Storage nunca registra el pago", async () => {
    mocks.save.mockRejectedValue(new Error("Storage unavailable"));
    await expect(generarPagoPalig(db, params)).rejects.toThrow();
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it("un comprobante inválido nunca registra el pago", async () => {
    mocks.read.mockRejectedValue(new Error("invalid proof"));
    await expect(generarPagoPalig(db, params)).rejects.toThrow();
    expect(mocks.register).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
  });

  it("rechaza paciente sin PALIG, sin plantilla o sesión ajena antes de guardar archivos", async () => {
    for (const cambio of [{ insuranceName: "INS" }, { insuranceTemplateUrl: null }]) {
      db.user.findUnique.mockResolvedValue({ ...paciente, ...cambio });
      await expect(generarPagoPalig(db, params)).rejects.toThrow();
    }
    db.user.findUnique.mockResolvedValue(paciente);
    db.appointment.findUnique.mockResolvedValue({ ...cita, patientId: "otro" });
    await expect(generarPagoPalig(db, { ...params, appointmentId: "a1" })).rejects.toThrow("otro paciente");
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it.each([NaN, 0, -1, 10.001, 100000000])("rechaza monto inválido %s", async (monto) => {
    await expect(generarPagoPalig(db, { ...params, monto })).rejects.toThrow();
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it("exige confirmar el pago y elegir paciente", async () => {
    await expect(generarPagoPalig(db, { ...params, confirmado: false })).rejects.toThrow("Confirme");
    await expect(generarPagoPalig(db, { ...params, patientId: "" })).rejects.toThrow("paciente");
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it("resuelve la colisión de dos envíos simultáneos", async () => {
    mocks.register.mockRejectedValue({ code: "P2034" });
    db.insuranceClaim.findFirst.mockResolvedValueOnce(null).mockResolvedValue(claim);
    expect(await generarPagoPalig(db, params)).toBe(claim);
    expect(mocks.register).toHaveBeenCalledTimes(1);
  });

  it("informa si el formulario ya se firmó y se envió", () => {
    expect(resumenPalig({ ...claim, signedFormUploadedAt: new Date(), emailSentAt: null })).toMatchObject({ signed: true, emailSent: false });
  });

  it("la respuesta no expone XML, respaldos ni datos clínicos", () => {
    expect(resumenPalig(claim).invoiceReady).toBe(true);
    expect(JSON.stringify(resumenPalig(claim))).not.toContain("PRIVATE_XML");
    expect(resumenPalig({ ...claim, invoice: { ...claim.invoice, feXml: null } }).invoiceReady).toBe(false);
  });
});

describe("formulario para una factura ya emitida", () => {
  // La 0224: pagos manuales del admin (guarda la referencia, no la imagen); la
  // paciente entregó su formulario PALIG días después de pagar.
  const factura = {
    id: "inv224", professionalId: "p1", invoiceType: "CUSTOMER_INVOICE", status: "PAID",
    paymentDate: new Date("2026-11-27T00:57:00Z"), appointmentId: "a1", insuranceClaim: null, creditNotes: [],
    contact: { id: "u1", isActive: true, insuranceName: "PALIG", insuranceTemplateUrl: "insurance-templates/u1/a.pdf", insuranceTemplateProId: "p1" },
  };
  const pedido = { professionalId: "p1", invoiceId: "inv224" };
  beforeEach(() => {
    db.invoice = { findUnique: vi.fn().mockResolvedValue(factura), findMany: vi.fn().mockResolvedValue([]) };
    db.insuranceClaim.create = vi.fn().mockResolvedValue({});
  });

  it("no emite otra factura ni pide comprobante: el trámite va sobre la existente con su fecha de pago", async () => {
    expect(await generarFormularioDeFactura(db, pedido)).toEqual(claim);
    expect(mocks.register).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.fill.mock.calls[0][1]).toEqual({ date: factura.paymentDate, final: true });
    expect(db.insuranceClaim.create.mock.calls[0][0].data).toMatchObject({
      invoiceId: "inv224", patientId: "u1", professionalId: "p1", appointmentId: "a1", paymentDate: factura.paymentDate, status: "PENDING_SIGNED_FORM",
    });
    expect(db.insuranceClaim.create.mock.calls[0][0].data.paymentProofUrl).toBeUndefined();
  });

  it("no vincula la sesión si otro trámite ya la tiene", async () => {
    db.insuranceClaim.findUnique.mockImplementation(async ({ where }) => (where.appointmentId ? { id: "otro" } : where.invoiceId ? null : claim));
    await generarFormularioDeFactura(db, pedido);
    expect(db.insuranceClaim.create.mock.calls[0][0].data.appointmentId).toBeNull();
  });

  it.each([
    [{ professionalId: "otro" }, "Factura no encontrada"],
    [{ invoiceType: "CUSTOMER_CREDIT_NOTE" }, "Factura no encontrada"],
    [{ status: "CANCELLED" }, "pago registrado"],
    // La 0221, anulada por la nota de crédito 0100.
    [{ creditNotes: [{ id: "nc100" }] }, "anulada con una nota de crédito"],
    [{ insuranceClaim: { id: "ya" } }, "ya tiene su formulario"],
    [{ contact: { ...factura.contact, insuranceName: null } }, "no tiene PALIG"],
    [{ contact: { ...factura.contact, insuranceTemplateUrl: null } }, "Falta la plantilla"],
    // Una plantilla con los datos de otro profesional no sale con esta factura.
    [{ contact: { ...factura.contact, insuranceTemplateProId: "otro" } }, "Falta la plantilla"],
  ])("rechaza %j sin guardar archivos", async (cambio, texto) => {
    db.invoice.findUnique.mockResolvedValue({ ...factura, ...cambio });
    await expect(generarFormularioDeFactura(db, pedido)).rejects.toThrow(texto);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("un profesional no genera el formulario de la factura de otro", async () => {
    await expect(generarFormularioDeFactura(db, { professionalId: "p2", invoiceId: "inv224" })).rejects.toThrow("Factura no encontrada");
    await expect(generarFormularioDeFactura(db, { professionalId: null, invoiceId: "inv224" })).rejects.toThrow("Factura no encontrada");
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("la lista trae solo pacientes PALIG, sin anuladas ni ya tramitadas, y marca la plantilla", async () => {
    const contacto = (id, extra = {}) => ({ id, name: id, insuranceName: "PALIG", insuranceTemplateUrl: "t.pdf", insuranceTemplateProId: "p1", ...extra });
    db.invoice.findMany.mockResolvedValue([
      { id: "f1", invoiceNumber: "0224", total: 30000, paymentDate: factura.paymentDate, contact: contacto("u1") },
      { id: "f2", invoiceNumber: "0225", total: 30000, paymentDate: factura.paymentDate, contact: contacto("u2", { insuranceName: "INS" }) },
      { id: "f3", invoiceNumber: "0226", total: 30000, paymentDate: factura.paymentDate, contact: contacto("u3", { insuranceTemplateProId: "otro" }) },
    ]);
    const lista = await facturasSinFormularioPalig(db, "p1", { ahora: AHORA });
    expect(lista.map((f) => [f.invoiceNumber, f.templateReady])).toEqual([["0224", true], ["0226", false]]);
    const where = db.invoice.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ professionalId: "p1", status: "PAID", insuranceClaim: null, creditNotes: { none: { status: { not: "CANCELLED" } } } });
    expect(await facturasSinFormularioPalig(db, null)).toEqual([]);
  });
});

describe("formulario de un pago por ONVO", () => {
  const PAGO = { patientId: "u1", professionalId: "p1", invoiceId: "i9", appointmentId: "a1", paymentDate: AHORA };
  beforeEach(() => {
    db.insuranceClaim.create = vi.fn().mockResolvedValue({});
    db.insuranceClaim.findUnique.mockImplementation(async ({ where }) => (where.id ? claim : null));
  });

  it("arma el formulario con la fecha del pago, sin comprobante, para firmar y enviar después", async () => {
    const r = await generarTramiteDePago(db, PAGO);
    expect(r).toEqual({ claim, nuevo: true });
    expect(mocks.fill.mock.calls[0][1]).toEqual({ date: AHORA, final: true });
    // Plantilla y formulario: no hay comprobante que guardar.
    expect(mocks.save).toHaveBeenCalledTimes(2);
    const data = db.insuranceClaim.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ patientId: "u1", professionalId: "p1", invoiceId: "i9", appointmentId: "a1", status: "PENDING_SIGNED_FORM", paymentDate: AHORA });
    expect(data.paymentProofUrl).toBeUndefined();
  });

  it("no arma nada si el paciente no es PALIG, no tiene plantilla o la plantilla es de otro profesional", async () => {
    for (const cambio of [{ insuranceName: "INS" }, { insuranceTemplateUrl: null }, { insuranceTemplateProId: "otro" }]) {
      db.user.findUnique.mockResolvedValueOnce({ ...paciente, ...cambio });
      expect(await generarTramiteDePago(db, PAGO)).toBeNull();
    }
    expect(mocks.save).not.toHaveBeenCalled();
    expect(db.insuranceClaim.create).not.toHaveBeenCalled();
  });

  it("un reintento del aviso de ONVO devuelve el trámite de esa factura", async () => {
    db.insuranceClaim.findUnique.mockImplementation(async ({ where }) => (where.invoiceId === "i9" ? claim : null));
    expect(await generarTramiteDePago(db, PAGO)).toEqual({ claim, nuevo: false });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("no vincula la sesión si otro pago de la misma cita ya tiene trámite", async () => {
    db.insuranceClaim.findUnique.mockImplementation(async ({ where }) => (where.id ? claim : where.appointmentId ? { id: "otro" } : null));
    await generarTramiteDePago(db, PAGO);
    expect(db.insuranceClaim.create.mock.calls[0][0].data.appointmentId).toBeNull();
  });

  it("el resumen dice si hay comprobante para no ofrecer un enlace vacío", () => {
    expect(resumenPalig({ ...claim, paymentProofUrl: null }).tieneComprobante).toBe(false);
    expect(resumenPalig({ ...claim, paymentProofUrl: "insurance-signed-forms/c1/palig/proof.png" }).tieneComprobante).toBe(true);
  });
});
