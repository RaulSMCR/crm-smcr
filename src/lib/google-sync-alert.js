// src/lib/google-sync-alert.js
//
// Cuando una cita no llega a Google Calendar, alguien tiene que enterarse.
//
// Hasta el 2026-12-03 el error de Google quedaba escrito solo en los logs de
// Vercel. Google le retira el permiso a la app cada 7-10 días mientras la app
// OAuth está en modo «Testing», así que el síntoma se repetía: la cita existía,
// el correo llegaba con un asunto genérico, pero el evento y el enlace de Meet
// no aparecían. Raúl descubrió así, por casualidad y el día anterior, una
// primera sesión con un paciente nuevo.
//
// Hay dos avisos: un correo en el momento en que falla y una franja en el panel
// mientras queden citas sin evento.

import { prisma } from "@/lib/prisma";
import { SITE_URL } from "@/lib/site-url";
import { checkRateLimit } from "@/lib/rate-limit";

const TZ = "America/Costa_Rica";
const RUTA_RECONECTAR = "/panel/profesional/integraciones";

/** Un aviso por cita cada 12 h: el recordatorio vuelve a sincronizar y fallaría de nuevo. */
const VENTANA_AVISO_MIN = 12 * 60;

/** «vie 4 dic, 12:00», en hora de Costa Rica. Sirve para el asunto de un correo. */
export function fechaCortaCR(date) {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return "";
  const dia = new Intl.DateTimeFormat("es-CR", {
    timeZone: TZ, weekday: "short", day: "numeric", month: "short",
  }).format(d).replace(/\./g, "");
  const hora = new Intl.DateTimeFormat("es-CR", {
    timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(d);
  return `${dia}, ${hora}`;
}

/** ¿Google retiró el permiso? Pasa con un token vencido o revocado. */
export function esPermisoVencido(error) {
  const texto = [error?.message, error?.response?.data?.error, error?.response?.data?.error_description]
    .filter(Boolean)
    .join(" ");
  return /invalid_grant|expired or revoked/i.test(texto);
}

/**
 * Filtro de las citas por venir que deberían estar en Google y no están. Quedan
 * afuera las de un acuerdo de atención: esas cuelgan del evento recurrente del
 * acuerdo, que tiene su propio reintento diario y su propio aviso.
 */
export function filtroCitasSinGoogle(professionalId, ahora = new Date()) {
  return {
    professionalId: String(professionalId),
    status: { in: ["PENDING", "CONFIRMED"] },
    date: { gte: ahora },
    gcalEventId: null,
    acuerdoId: null,
  };
}

/**
 * Cuántas citas por venir del profesional no están en su Google Calendar. Si el
 * profesional no conectó Google, devuelve 0: ahí no hay nada que se haya roto.
 * Nunca lanza, porque es para pintar un aviso y no debe tumbar la página.
 */
export async function contarCitasSinGoogle(professionalId) {
  if (!professionalId) return 0;
  try {
    const profile = await prisma.professionalProfile.findUnique({
      where: { id: String(professionalId) },
      select: { googleRefreshToken: true },
    });
    if (!profile?.googleRefreshToken) return 0;
    return await prisma.appointment.count({ where: filtroCitasSinGoogle(professionalId) });
  } catch (error) {
    console.error("[google] No se pudieron contar las citas sin evento:", error?.message);
    return 0;
  }
}

function escapar(texto) {
  return String(texto ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

/**
 * Avisa por correo al profesional (y al administrador) que una cita no llegó a
 * Google Calendar. Nunca lanza, porque la cita ya está guardada y un aviso que
 * falla no debe deshacerla.
 *
 * @param {object} appointment Cita hidratada (patient, professional.user).
 * @param {unknown} error El error que devolvió Google.
 * @param {{ sesiones?: number }} [opciones] Cuántas sesiones de una serie quedaron afuera.
 */
export async function alertarCitaSinGoogle(appointment, error, { sesiones = 1 } = {}) {
  try {
    if (!appointment?.id || !process.env.RESEND_API_KEY || process.env.RESEND_API_KEY === "re_dummy_key") return;

    const destinatarios = [...new Set(
      [appointment.professional?.user?.email, process.env.ADMIN_ALERT_EMAIL]
        .filter(Boolean)
        .map((correo) => String(correo).trim().toLowerCase())
    )];
    if (destinatarios.length === 0) return;

    const { limited } = await checkRateLimit(`gcal-alerta:${appointment.id}`, {
      max: 1,
      windowMinutes: VENTANA_AVISO_MIN,
    });
    if (limited) return;

    const { resend } = await import("@/lib/resend");
    const paciente = appointment.patient?.name || "un paciente";
    const cuando = fechaCortaCR(appointment.date);
    const vencido = esPermisoVencido(error);
    const urlReconectar = `${SITE_URL}${RUTA_RECONECTAR}`;
    const serie = sesiones > 1 ? ` (y ${sesiones - 1} sesiones más de la serie)` : "";

    const causa = vencido
      ? "Google retiró el permiso del sistema para escribir en el calendario. Mientras no se reconecte, ninguna cita nueva va a aparecer en Google."
      : `Google rechazó el evento: ${escapar(error?.message || "error desconocido")}.`;

    await resend.emails.send({
      from: process.env.EMAIL_FROM || process.env.NOTIFICATIONS_FROM_EMAIL || "Salud Mental Costa Rica <onboarding@resend.dev>",
      to: destinatarios,
      subject: `⚠ No está en Google Calendar: ${paciente} — ${cuando}`,
      html: `
      <div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;line-height:1.5;color:#0f172a;">
        <h2 style="color:#b91c1c;margin-bottom:4px;">Esta cita no llegó a Google Calendar</h2>
        <p style="margin-top:0;">La cita está agendada y el paciente la tiene, pero <strong>no aparece en el
           calendario y no tiene enlace de Google Meet</strong>.</p>
        <table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:15px;">
          <tr><td style="padding:6px 8px;color:#64748b;width:120px;">Paciente</td>
              <td style="padding:6px 8px;font-weight:700;">${escapar(paciente)}</td></tr>
          <tr style="background:#f8fafc;"><td style="padding:6px 8px;color:#64748b;">Cuándo</td>
              <td style="padding:6px 8px;font-weight:700;">${escapar(cuando)}${escapar(serie)}</td></tr>
          <tr><td style="padding:6px 8px;color:#64748b;">Profesional</td>
              <td style="padding:6px 8px;">${escapar(appointment.professional?.user?.name || "—")}</td></tr>
        </table>
        <p style="padding:12px;border:1px solid #fecaca;background:#fef2f2;border-radius:8px;color:#7f1d1d;font-size:14px;">
          ${causa}
        </p>
        <p style="font-size:14px;">Al reconectar Google, el sistema publica solas las citas que faltaron y
           Google le manda la invitación con el enlace al paciente.</p>
        <p style="margin:20px 0;">
          <a href="${urlReconectar}" style="display:inline-block;background:#b91c1c;color:#fff;padding:12px 20px;
             border-radius:8px;text-decoration:none;font-weight:700;">Reconectar Google Calendar</a>
        </p>
      </div>`,
    });
  } catch (fallo) {
    console.error("[google] No se pudo avisar de la cita sin evento:", fallo?.message);
  }
}
