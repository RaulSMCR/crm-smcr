import { resend } from "@/lib/resend";
import { getCalendarClient } from "@/lib/google";
import { prisma } from "@/lib/prisma";
import { DEFAULT_TZ, formatDateTimeInTZ, toGoogleDateTime } from "@/lib/timezone";
import { SITE_URL } from "@/lib/site-url";
import { detalleLugarCita } from "@/lib/lugar-cita";
import { enlaceMeetPorWhatsApp } from "@/lib/whatsapp";
import { agruparParaGoogle, esInstanciaDeSerie, idDeInstancia, reglaDeSerie, textoDeFrecuencia } from "@/lib/serie-de-citas";
import { alertarCitaSinGoogle, fechaCortaCR } from "@/lib/google-sync-alert";

const TZ = process.env.APP_TIMEZONE || DEFAULT_TZ;
const FROM_EMAIL = process.env.EMAIL_FROM || process.env.NOTIFICATIONS_FROM_EMAIL || "Salud Mental Costa Rica <onboarding@resend.dev>";
const APP_DOMAIN = SITE_URL;

const CANCELLED_STATUSES = new Set(["CANCELLED_BY_USER", "CANCELLED_BY_PRO"]);

const STATUS_LABELS = {
  PENDING: "Pendiente",
  CONFIRMED: "Confirmada",
  COMPLETED: "Completada",
  NO_SHOW: "No asistió",
  CANCELLED_BY_USER: "Cancelada por paciente",
  CANCELLED_BY_PRO: "Cancelada por profesional",
};

export function getStatusLabel(status) {
  return STATUS_LABELS[status] || status;
}

/**
 * Asunto del correo al profesional: qué pasó, con quién y cuándo.
 *
 * Decía solo «Cita agendada» o «Actualización de agenda». En la bandeja todos
 * los avisos se veían iguales, y una primera sesión de un paciente nuevo pasó
 * desapercibida (2026-11-29). El nombre y la fecha van en el asunto para que
 * se entienda sin abrir el correo.
 */
export function asuntoProfesional(titulo, appointment, { desde = false } = {}) {
  const paciente = appointment?.patient?.name;
  const cuando = appointment?.date ? fechaCortaCR(appointment.date) : "";
  const detalle = [paciente, cuando ? `${desde ? "desde " : ""}${cuando}` : null].filter(Boolean).join(" — ");
  return detalle ? `${titulo}: ${detalle}` : titulo;
}

/**
 * Dónde es la cita, dentro del correo. Va como bloque aparte y no como un ítem
 * más de la lista porque es lo que la persona busca cuando abre el recordatorio
 * antes de la cita: la dirección, cómo llegar, y —si es virtual— cuándo le llega
 * el enlace. Antes el correo no decía nada de esto.
 */
function bloqueLugar(appointment, enlaceVirtual = null) {
  const lugar = detalleLugarCita(appointment);
  if (!lugar.titulo && !lugar.direccion && !lugar.aviso) return "";

  // `false`: era el momento de mandar el enlace y no lo hay. Prometer que
  // "llegará 10 minutos antes" en el correo de los 10 minutos sería absurdo.
  if (lugar.esVirtual && enlaceVirtual === false) {
    lugar.aviso = "El profesional le enviará el enlace de la videollamada en unos minutos.";
  }

  // Con el enlace en la mano, el aviso de "le llegará" sobra: va el botón.
  if (lugar.esVirtual && enlaceVirtual) {
    return `
      <div style="margin:16px 0;padding:14px;border:1px solid #bfdbfe;border-radius:8px;background:#eff6ff;">
        <p style="margin:0 0 6px;font-weight:700;color:#0f172a;">Sesión virtual</p>
        <p style="margin:0 0 12px;color:#0f172a;">Ingrese a la videollamada con este enlace:</p>
        ${buildPrimaryButton("Entrar a Google Meet", enlaceVirtual)}
        <p style="margin:10px 0 0;color:#475569;font-size:13px;word-break:break-all;">${enlaceVirtual}</p>
      </div>`;
  }

  const encabezado = [lugar.titulo, lugar.modalidad ? `(${lugar.modalidad})` : null]
    .filter(Boolean)
    .join(" ");

  return `
      <div style="margin:16px 0;padding:14px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc;">
        <p style="margin:0 0 6px;font-weight:700;color:#0f172a;">Dónde es la cita</p>
        ${encabezado ? `<p style="margin:0;color:#0f172a;">${encabezado}</p>` : ""}
        ${lugar.direccion ? `<p style="margin:4px 0 0;color:#0f172a;">${lugar.direccion}</p>` : ""}
        ${lugar.comoLlegar ? `<p style="margin:4px 0 0;color:#475569;font-size:13px;">${lugar.comoLlegar}</p>` : ""}
        ${lugar.aviso ? `<p style="margin:8px 0 0;color:#475569;font-size:13px;">${lugar.aviso}</p>` : ""}
      </div>`;
}

function buildNotificationHtml({ recipientName, appointment, reason, titulo, enlaceVirtual = null, nota = null }) {
  const start = new Date(appointment.date);
  const end = new Date(appointment.endDate);
  const fechaHoraInicio = formatDateTimeInTZ(start, "es-CR", TZ);
  const fechaHoraFin = formatDateTimeInTZ(end, "es-CR", TZ);

  return `
    <div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;line-height:1.4;color:#0f172a;">
      <h2 style="margin-bottom:4px;">${titulo}</h2>
      <p>Estimado/a ${recipientName || ""},</p>
      <p>${reason}</p>
      <ul>
        <li><strong>Servicio:</strong> ${appointment.service?.title || "Consulta"}</li>
        <li><strong>Profesional:</strong> ${appointment.professional?.user?.name || "N/D"}</li>
        <li><strong>Paciente:</strong> ${appointment.patient?.name || "N/D"}</li>
        <li><strong>Inicio:</strong> ${fechaHoraInicio} (${TZ})</li>
        <li><strong>Fin:</strong> ${fechaHoraFin} (${TZ})</li>
        <li><strong>Estado:</strong> ${getStatusLabel(appointment.status)}</li>
      </ul>
      ${bloqueLugar(appointment, enlaceVirtual)}
      ${nota ? `<p style="margin:16px 0;padding:12px;border-radius:8px;background:#fef3c7;color:#78350f;">${nota}</p>` : ""}
      <p style="font-size:12px;color:#475569;">Este correo fue generado automáticamente por el sistema de agenda.</p>
    </div>
  `;
}

function buildPrimaryButton(label, href) {
  return `<a href="${href}" style="display:inline-block;background:#2b7073;color:#ffffff;text-decoration:none;padding:11px 16px;border-radius:10px;font-weight:700;">${label}</a>`;
}

/** En el correo del profesional: el enlace de Meet listo para reenviarlo al paciente por WhatsApp. */
function botonWhatsAppParaProfesional(appointment, enlaceVirtual) {
  const href = enlaceVirtual
    ? enlaceMeetPorWhatsApp({ telefono: appointment.patient?.phone, nombre: appointment.patient?.name, meetLink: enlaceVirtual })
    : null;
  if (!href) return "";
  return `
    <div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto 16px;">
      <a href="${href}" style="display:inline-block;background:#16a34a;color:#ffffff;text-decoration:none;padding:11px 16px;border-radius:10px;font-weight:700;">Mandar enlace por WhatsApp</a>
    </div>`;
}

function buildSecondaryButton(label, href) {
  return `<a href="${href}" style="display:inline-block;background:#fb7a62;color:#ffffff;text-decoration:none;padding:11px 16px;border-radius:10px;font-weight:700;">${label}</a>`;
}

/**
 * @param {object} appointment
 * @param {string} reason
 * @param {{ processUrl: string, amount: number, isFirst: boolean }|null} [paymentInfo]
 *   Si se provee, se incluye un botón de pago en el email al paciente.
 * @param {{ titulo?: string|null, enlaceVirtual?: string|null, notaProfesional?: string|null }} [opciones]
 *   `enlaceVirtual` va como botón en los dos correos (`false`: tocaba mandarlo y
 *   no lo hay); `notaProfesional`, solo en el del profesional.
 */
export async function sendAppointmentNotifications(
  appointment,
  reason,
  paymentInfo = null,
  { titulo = null, enlaceVirtual = null, notaProfesional = null } = {}
) {
  const patientEmail = appointment.patient?.email;
  const proEmail = appointment.professional?.user?.email;

  // El encabezado y el asunto decían siempre «Actualización de cita», también al
  // reservar por primera vez: el cuerpo anunciaba «Se creó una nueva cita» bajo
  // un título que afirmaba lo contrario, y ese era el primer correo que recibía
  // un paciente nuevo. Quien crea la cita declara su propio título; lo demás
  // —cambios de estado, reagendas, cancelaciones— sí es una actualización y
  // conserva el texto de siempre.
  const tituloPaciente = titulo || "Actualización de cita";
  const tituloProfesional = titulo || "Actualización de agenda";

  if (!process.env.RESEND_API_KEY || process.env.RESEND_API_KEY === "re_dummy_key") {
    console.warn("[Resend] RESEND_API_KEY no configurada, omitiendo envío de emails.");
    return;
  }

  const deliveries = [];

  if (patientEmail) {
    let patientHtml = buildNotificationHtml({ recipientName: appointment.patient?.name, appointment, reason, titulo: tituloPaciente, enlaceVirtual });

    if (paymentInfo?.emailUrl || paymentInfo?.processUrl) {
      const paymentUrl = paymentInfo.emailUrl || paymentInfo.processUrl;
      const amountFormatted = new Intl.NumberFormat("es-CR", {
        style: "currency",
        currency: "CRC",
        maximumFractionDigits: 0,
      }).format(paymentInfo.amount);
      const paymentIntro = paymentInfo.isFirst
        ? `Queda pendiente el pago del saldo restante (50%) por <strong>${amountFormatted}</strong>.`
        : `El monto a pagar es de <strong>${amountFormatted}</strong>.`;

      patientHtml += `
        <div style="margin-top:20px;padding:16px;background:#f0fdf4;border-radius:8px;border:1px solid #bbf7d0;">
          <p style="margin:0 0 12px;font-weight:600;color:#166534;">Pago pendiente</p>
          <p style="margin:0 0 14px;color:#1f2937;">${paymentIntro}</p>
          ${buildPrimaryButton("Realizar pago ahora", paymentUrl)}
          <p style="margin:12px 0 0;font-size:12px;color:#6b7280;">El enlace de pago es seguro y está disponible por tiempo limitado.</p>
        </div>
      `;
    }

    // Cuando el profesional crea la cita (status=PENDING), incluir botón de confirmación
    if (appointment.status === "PENDING") {
      const confirmUrl = `${APP_DOMAIN}/panel/paciente?appointmentAction=confirm&appointmentId=${appointment.id}`;
      patientHtml += `
        <div style="margin-top:20px;padding:16px;background:#eff6ff;border-radius:8px;border:1px solid #bfdbfe;">
          <p style="margin:0 0 12px;font-weight:600;color:#1e40af;">Confirme su cita</p>
          <p style="margin:0 0 14px;color:#1f2937;">Por favor confirme que asistirá a esta sesión para que el profesional pueda prepararse.</p>
          ${buildPrimaryButton("Confirmar cita", confirmUrl)}
        </div>
      `;
    }

    // Puente a la PWA: link al espacio del paciente (/mi) en sus emails.
    patientHtml += `
      <p style="margin:20px 0 0;font-size:14px;color:#374151;">
        Tu recorrido, siempre a mano.
        <a href="${APP_DOMAIN}/mi" style="color:#2b7073;font-weight:700;text-decoration:none;">Ingresá a tu espacio →</a>
      </p>
    `;

    deliveries.push(
      resend.emails.send({
        from: FROM_EMAIL,
        to: patientEmail,
        subject: appointment.status === "COMPLETED" ? "Su sesión fue completada — pago pendiente" : tituloPaciente,
        html: patientHtml,
      }).then((res) => {
        if (res.error) console.error("[Resend] Error enviando email al paciente:", res.error);
        else console.log("[Resend] Email enviado al paciente:", patientEmail, "id:", res.data?.id);
        return res;
      })
    );
  }

  if (proEmail) {
    deliveries.push(
      resend.emails.send({
        from: FROM_EMAIL,
        to: proEmail,
        subject: asuntoProfesional(tituloProfesional, appointment),
        html: buildNotificationHtml({
          recipientName: appointment.professional?.user?.name, appointment, reason, titulo: tituloProfesional,
          enlaceVirtual, nota: notaProfesional,
        }) + botonWhatsAppParaProfesional(appointment, enlaceVirtual),
      }).then((res) => {
        if (res.error) console.error("[Resend] Error enviando email al profesional:", res.error);
        else console.log("[Resend] Email enviado al profesional:", proEmail, "id:", res.data?.id);
        return res;
      })
    );
  }

  const results = await Promise.allSettled(deliveries);
  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length > 0) {
    console.error("[Resend] Promesas rechazadas:", failed.map((f) => f.reason));
  }
}

/**
 * Un solo correo por destinatario para varias citas a la vez (una serie
 * recurrente o un lote reagendado). Antes salía uno por cita: doce lunes eran
 * doce correos a cada uno, y el proveedor dejaba caer la mitad por ráfaga.
 */
export async function sendSeriesNotifications(citas, reason, { titulo = null } = {}) {
  const ordenadas = [...(citas || [])].sort((a, b) => new Date(a.date) - new Date(b.date));
  const primera = ordenadas[0];
  if (!primera) return;
  if (ordenadas.length === 1) return sendAppointmentNotifications(primera, reason, null, { titulo });

  if (!process.env.RESEND_API_KEY || process.env.RESEND_API_KEY === "re_dummy_key") {
    console.warn("[Resend] RESEND_API_KEY no configurada, omitiendo envío de emails.");
    return;
  }

  const regla = reglaDeSerie(ordenadas);
  const encabezado = regla
    ? `Cita recurrente: ${textoDeFrecuencia(regla.intervaloSemanas)}, ${ordenadas.length} sesiones.`
    : `${ordenadas.length} citas.`;
  const fechas = ordenadas
    .map((cita) => `<li>${formatDateTimeInTZ(new Date(cita.date), "es-CR", TZ)}</li>`)
    .join("");
  const bloqueSerie = `
    <div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto 16px;">
      <p style="margin:0 0 6px;font-weight:700;color:#2b7073;">${encabezado}</p>
      <ol style="margin:0;padding-left:20px;color:#1f2937;">${fechas}</ol>
    </div>`;

  const tituloPaciente = titulo || "Actualización de cita";
  const tituloProfesional = titulo || "Actualización de agenda";
  const deliveries = [];

  if (primera.patient?.email) {
    // Una serie pendiente se confirma desde el panel: el botón de confirmar de
    // la cita suelta confirmaría solo la primera.
    const confirmar = ordenadas.some((c) => c.status === "PENDING")
      ? `<div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto 16px;">
           ${buildPrimaryButton("Ver y confirmar mis citas", `${APP_DOMAIN}/panel/paciente`)}
         </div>`
      : "";
    deliveries.push(resend.emails.send({
      from: FROM_EMAIL,
      to: primera.patient.email,
      subject: regla ? `${tituloPaciente} (recurrente)` : tituloPaciente,
      html: buildNotificationHtml({ recipientName: primera.patient?.name, appointment: primera, reason, titulo: tituloPaciente })
        + bloqueSerie + confirmar
        + `<p style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;font-size:14px;color:#374151;">
             Tu recorrido, siempre a mano.
             <a href="${APP_DOMAIN}/mi" style="color:#2b7073;font-weight:700;text-decoration:none;">Ingresá a tu espacio →</a>
           </p>`,
    }));
  }

  if (primera.professional?.user?.email) {
    deliveries.push(resend.emails.send({
      from: FROM_EMAIL,
      to: primera.professional.user.email,
      subject: asuntoProfesional(regla ? `${tituloProfesional} (recurrente)` : tituloProfesional, primera, { desde: true }),
      html: buildNotificationHtml({ recipientName: primera.professional.user.name, appointment: primera, reason, titulo: tituloProfesional })
        + bloqueSerie,
    }));
  }

  const results = await Promise.allSettled(deliveries);
  for (const r of results) {
    if (r.status === "rejected") console.error("[Resend] Error enviando correo de serie:", r.reason?.message);
    else if (r.value?.error) console.error("[Resend] Error enviando correo de serie:", r.value.error);
  }
}

export async function sendRecurringConflictResolutionEmail({
  appointment,
  conflictLabel,
  professionalCalendarUrl,
}) {
  const patientEmail = appointment?.patient?.email;
  if (!patientEmail) return;

  if (!process.env.RESEND_API_KEY || process.env.RESEND_API_KEY === "re_dummy_key") {
    console.warn("[Resend] RESEND_API_KEY no configurada, omitiendo email de conflicto recurrente.");
    return;
  }

  const appointmentId = String(appointment.id || "");
  const confirmUrl = `${APP_DOMAIN}/panel/paciente?appointmentAction=confirm&appointmentId=${appointmentId}`;
  const rescheduleUrl = `${APP_DOMAIN}/panel/paciente?appointmentAction=reschedule&appointmentId=${appointmentId}`;

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;line-height:1.5;color:#1f2937;">
      <h2 style="margin-bottom:6px;">Se requiere confirmación de horario</h2>
      <p>Estimado/a ${appointment.patient?.name || ""},</p>
      <p>
        Al intentar confirmar una serie recurrente de la cita con
        <strong> ${appointment.professional?.user?.name || "el profesional asignado"}</strong>,
        encontramos un conflicto en <strong>${conflictLabel}</strong>.
      </p>
      <p style="margin-bottom:14px;">Seleccione una opción:</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:16px;">
        ${buildPrimaryButton("Confirmar horario y continuar", confirmUrl)}
        ${buildSecondaryButton("Elegir otro horario y continuar", rescheduleUrl)}
      </div>
      <p style="margin-bottom:8px;">
        Si lo considera conveniente, también puede revisar disponibilidad del profesional directamente:
      </p>
      <p style="margin:0 0 14px;">
        <a href="${professionalCalendarUrl}" style="color:#2b7073;font-weight:700;">Abrir calendario del día sugerido</a>
      </p>
      <p style="font-size:12px;color:#6b7280;">
        Este mensaje fue generado automáticamente para facilitar la continuidad de la atención.
      </p>
    </div>
  `;

  try {
    const result = await resend.emails.send({
      from: FROM_EMAIL,
      to: patientEmail,
      subject: "Conflicto en cita recurrente - acción requerida",
      html,
    });

    if (result.error) {
      console.error("[Resend] Error enviando email de conflicto recurrente:", result.error);
    }
  } catch (error) {
    console.error("Error enviando email de conflicto recurrente:", error);
  }
}

export async function sendPaymentRequestEmail({
  patientName,
  patientEmail,
  processUrl,
  amount,
  serviceTitle,
  proName,
  isFirst,
  paymentType = "FULL_100",
  nota = null,
}) {
  if (!patientEmail) throw new Error("PAYMENT_EMAIL_RECIPIENT_MISSING");
  if (!process.env.RESEND_API_KEY || process.env.RESEND_API_KEY === "re_dummy_key") {
    throw new Error("PAYMENT_EMAIL_NOT_CONFIGURED");
  }

  const amountFormatted = new Intl.NumberFormat("es-CR", { style: "currency", currency: "CRC", maximumFractionDigits: 0 }).format(amount);
  const copyByType = {
    DEPOSIT_50: {
      subject: "Pago de adelanto 50% - primera cita",
      intro: `Para reservar su primera cita de <strong>${serviceTitle}</strong> con <strong>${proName}</strong>, corresponde el pago adelantado del 50% por <strong>${amountFormatted}</strong>.`,
    },
    BALANCE_50: {
      subject: "Pago de saldo 50% - sesion completada",
      intro: `Su sesion de <strong>${serviceTitle}</strong> con <strong>${proName}</strong> ha sido completada. Queda pendiente el pago del saldo 50% por <strong>${amountFormatted}</strong>.`,
    },
    FULL_100: {
      subject: "Pago pendiente - sesion completada",
      intro: `Su sesion de <strong>${serviceTitle}</strong> con <strong>${proName}</strong> ha sido completada. El monto a pagar es de <strong>${amountFormatted}</strong>.`,
    },
    // La multa sale antes de la cita (reagenda tardía) o después de una
    // inasistencia: nunca sobre una sesión completada. Sin copia propia caía en
    // la de FULL_100 y el paciente recibía dos correos idénticos de «sesión
    // completada» con montos distintos, y pagaba el que no era.
    PENALTY_50: {
      subject: "Cargo por cancelación tardía",
      intro: `Corresponde el cargo por cancelación tardía de su cita de <strong>${serviceTitle}</strong> con <strong>${proName}</strong>, por <strong>${amountFormatted}</strong>. Este cargo es independiente del pago de la sesión.`,
    },
  };
  const selectedCopy = copyByType[paymentType] || (isFirst ? copyByType.BALANCE_50 : copyByType.FULL_100);
  const subject = selectedCopy.subject;
  const intro = selectedCopy.intro;

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;line-height:1.5;color:#1f2937;">
      <h2 style="margin-bottom:6px;">Solicitud de pago</h2>
      <p>Estimado/a ${patientName || ""},</p>
      ${bloqueNota(nota)}
      <p>${intro}</p>
      <p style="margin:20px 0;">
        ${buildPrimaryButton("Realizar pago ahora", processUrl)}
      </p>
      <p style="font-size:12px;color:#6b7280;">
        El enlace de pago es seguro y está disponible por tiempo limitado. Si tiene alguna consulta, contáctenos directamente.
      </p>
    </div>
  `;

  try {
    const result = await resend.emails.send({
      from: FROM_EMAIL,
      to: patientEmail,
      subject,
      html,
    });
    if (result.error || !result.data?.id) throw new Error("PAYMENT_EMAIL_NOT_ACCEPTED");
    return { providerId: result.data.id };
  } catch {
    throw new Error("PAYMENT_EMAIL_NOT_ACCEPTED");
  }
}

/** Mensaje escrito a mano para el paciente; se escapa: es texto libre. */
function bloqueNota(nota) {
  const texto = String(nota || "").trim().slice(0, 2000);
  if (!texto) return "";
  const parrafos = texto
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 10px;">${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
  return `<div style="margin:16px 0;padding:14px 16px;border-radius:8px;background:#f6efdf;color:#1f2937;">${parrafos}</div>`;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function buildGoogleEvent(appointment) {
  const title = `${appointment.service?.title || "Consulta"} - ${appointment.patient?.name || "Paciente"}`;
  const description = [
    `Estado CRM: ${getStatusLabel(appointment.status)}`,
    `Paciente: ${appointment.patient?.name || "N/D"}`,
    // Sin el correo del paciente: el evento vive en el calendario del
    // profesional, y el profesional no debe tener los datos de contacto
    // (Raúl, 2026-12-03). El paciente sigue de invitado para recibir el Meet.
    `Profesional: ${appointment.professional?.user?.name || "N/D"}`,
  ]
    .filter(Boolean)
    .join("\n");

  return {
    summary: title,
    description,
    start: {
      dateTime: toGoogleDateTime(appointment.date, TZ),
      timeZone: TZ,
    },
    end: {
      dateTime: toGoogleDateTime(appointment.endDate, TZ),
      timeZone: TZ,
    },
    attendees: [
      appointment.patient?.email ? { email: appointment.patient.email, displayName: appointment.patient?.name || "Paciente" } : null,
      appointment.professional?.user?.email
        ? { email: appointment.professional.user.email, displayName: appointment.professional?.user?.name || "Profesional" }
        : null,
    ].filter(Boolean),
    // Sin esto Google no crea sala de Meet y `hangoutLink` vuelve siempre
    // vacío: el paciente veía el botón "Unirse a la videollamada" apuntando a
    // la página del evento en Calendar, no a una sesión.
    //
    // `requestId` es estable a propósito. Google ignora una createRequest cuyo
    // id ya vio, así que reenviarla en cada patch no duplica la sala; de paso
    // le agrega Meet a las citas creadas antes de este cambio.
    // Una sesión de un acuerdo es una instancia del evento recurrente y hereda
    // su sala: pedirle una propia le daría a esa semana un enlace distinto del
    // que el paciente tiene en la invitación.
    // Lo mismo una cita de una serie común (ver serie-de-citas.js).
    ...(appointment.acuerdoId || esInstanciaDeSerie(appointment.gcalEventId)
      ? {}
      : {
          conferenceData: {
            createRequest: {
              requestId: `smcr-${appointment.id}`,
              conferenceSolutionKey: { type: "hangoutsMeet" },
            },
          },
        }),
  };
}

/**
 * Saca el enlace de videollamada de la respuesta de Google.
 *
 * Nunca cae a `htmlLink`: eso es la página del evento en Calendar, y usarla
 * como `meetLink` es lo que hacía que el botón de videollamada mintiera. Si no
 * hay sala, se devuelve null y el botón simplemente no se muestra.
 *
 * La creación de la conferencia es asíncrona: si el insert responde con la
 * solicitud todavía en `pending`, el enlace llega en el siguiente patch.
 */
/**
 * ¿El error de Google dice que el evento no está donde se lo buscó?
 *
 * Google responde 404 cuando el evento no existe en ese calendario y 410 cuando
 * ya fue eliminado. Los dos significan lo mismo para nosotros.
 */
function esEventoInexistente(error) {
  const codigo = error?.code || error?.response?.status;
  return codigo === 404 || codigo === 410;
}

function extractMeetLink(event) {
  if (event?.hangoutLink) return event.hangoutLink;
  const videoEntry = event?.conferenceData?.entryPoints?.find(
    (point) => point.entryPointType === "video"
  );
  return videoEntry?.uri || null;
}

export async function syncGoogleCalendarEvent(appointment) {
  const refreshToken = appointment.professional?.googleRefreshToken;
  if (!refreshToken) return;

  try {
    const calendar = getCalendarClient(refreshToken);

    // El calendario de trabajo se resuelve acá y no viaja en `appointment`
    // porque los quince llamadores traen el perfil con distintos `select`, y
    // bastaba que uno olvidara el campo para publicar en el calendario
    // equivocado sin que nada fallara.
    const profile = await prisma.professionalProfile.findUnique({
      where: { id: String(appointment.professionalId) },
      select: { googleCalendarId: true },
    });
    const calendarId = profile?.googleCalendarId || "primary";

    if (CANCELLED_STATUSES.has(appointment.status)) {
      if (appointment.gcalEventId) {
        try {
          await calendar.events.delete({
            calendarId,
            eventId: appointment.gcalEventId,
          });
        } catch (error) {
          // Si el evento ya no está —borrado a mano, o quedó en el calendario
          // anterior tras cambiar el de trabajo— el objetivo ya se cumplió.
          if (!esEventoInexistente(error)) throw error;
        }

        await prisma.appointment.update({
          where: { id: appointment.id },
          data: { gcalEventId: null, meetLink: null },
        });
      }
      return;
    }

    const payload = buildGoogleEvent(appointment);

    if (appointment.gcalEventId) {
      try {
        const updated = await calendar.events.patch({
          calendarId,
          eventId: appointment.gcalEventId,
          requestBody: payload,
          sendUpdates: "all",
          conferenceDataVersion: 1,
        });

        await prisma.appointment.update({
          where: { id: appointment.id },
          data: {
            meetLink: extractMeetLink(updated.data) || appointment.meetLink || null,
          },
        });
        return;
      } catch (error) {
        if (!esEventoInexistente(error)) throw error;
        // El id apunta a un evento que no vive en este calendario: pasa la
        // primera vez que se sincroniza una cita vieja después de cambiar el
        // calendario de trabajo. Se cae al alta, más abajo, que lo recrea donde
        // corresponde.
        console.warn(
          `Evento ${appointment.gcalEventId} no existe en ${calendarId}; se recrea la cita ${appointment.id}.`
        );
      }
    }

    const created = await calendar.events.insert({
      calendarId,
      requestBody: payload,
      sendUpdates: "all",
      conferenceDataVersion: 1,
    });

    await prisma.appointment.update({
      where: { id: appointment.id },
      data: {
        gcalEventId: created.data.id || null,
        meetLink: extractMeetLink(created.data),
      },
    });
  } catch (error) {
    // Nunca el error entero: el de gaxios trae el refresh_token en `config`.
    console.error("Error sincronizando evento con Google Calendar:", {
      appointmentId: appointment.id,
      message: error?.message,
      detail: error?.response?.data,
    });
    // Solo si la cita sigue vigente y quedó sin evento: un patch que falla
    // sobre una cita que ya está en Google no deja al profesional sin nada.
    if (!CANCELLED_STATUSES.has(appointment.status) && !appointment.gcalEventId) {
      await alertarCitaSinGoogle(appointment, error);
    }
  }
}

/**
 * Publica varias citas como UN evento recurrente: una sola invitación y una
 * sola sala de Meet. Cada cita queda apuntando a su instancia.
 *
 * Si Google falla, las citas quedan sin evento (y sin aviso suelto por cada
 * una): al reconectar, `sincronizarCitasConGoogle` las vuelve a agrupar.
 */
export async function publicarSerieEnGoogle(citas, regla) {
  const primera = citas[0];
  const refreshToken = primera?.professional?.googleRefreshToken;
  if (!refreshToken) return;

  try {
    const calendar = getCalendarClient(refreshToken);
    const profile = await prisma.professionalProfile.findUnique({
      where: { id: String(primera.professionalId) },
      select: { googleCalendarId: true },
    });
    const calendarId = profile?.googleCalendarId || "primary";

    const base = buildGoogleEvent({ ...primera, gcalEventId: null });
    const { data } = await calendar.events.insert({
      calendarId,
      requestBody: {
        ...base,
        description: `${base.description}\nSerie: ${textoDeFrecuencia(regla.intervaloSemanas)}, ${regla.total} sesiones`,
        recurrence: [regla.rrule],
        conferenceData: {
          createRequest: { requestId: `smcr-serie-${primera.id}`, conferenceSolutionKey: { type: "hangoutsMeet" } },
        },
      },
      sendUpdates: "all",
      conferenceDataVersion: 1,
    });
    if (!data?.id) return;

    const meetLink = extractMeetLink(data);
    for (const cita of citas) {
      await prisma.appointment.update({
        where: { id: cita.id },
        data: { gcalEventId: idDeInstancia(data.id, cita.date), meetLink },
      });
    }
  } catch (error) {
    console.error("Error publicando serie en Google Calendar:", {
      appointmentIds: citas.map((c) => c.id),
      message: error?.message,
      detail: error?.response?.data,
    });
    await alertarCitaSinGoogle(primera, error, { sesiones: citas.length });
  }
}

/**
 * Lleva a Google un lote de citas: las que ya tienen evento se actualizan una
 * por una; las que no, se agrupan en series cuando nacieron juntas.
 */
export async function sincronizarCitasConGoogle(citas = []) {
  const conEvento = citas.filter((c) => c.gcalEventId || CANCELLED_STATUSES.has(c.status));
  const sinEvento = citas.filter((c) => !c.gcalEventId && !CANCELLED_STATUSES.has(c.status));
  const { series, sueltas } = agruparParaGoogle(sinEvento);
  await Promise.allSettled([
    ...conEvento.map((c) => syncGoogleCalendarEvent(c)),
    ...sueltas.map((c) => syncGoogleCalendarEvent(c)),
    ...series.map(({ citas: grupo, regla }) => publicarSerieEnGoogle(grupo, regla)),
  ]);
}

