// src/actions/google-connect-actions.js
"use server";

import { prisma } from "@/lib/prisma";
import { getOAuth2Client } from "@/lib/google-oauth";
import { getCalendarClient } from "@/lib/google";
import { sincronizarCitasConGoogle } from "@/lib/appointments";
import { filtroCitasSinGoogle } from "@/lib/google-sync-alert";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { createHash, randomBytes } from "node:crypto";
import { requireProfessionalContext } from "@/lib/auth-guards";

const secure = process.env.NODE_ENV === "production";
const verifierCookie = secure ? "__Host-google-pkce" : "google-pkce";
const cookieOptions = { httpOnly: true, sameSite: "lax", secure, path: "/" };

async function profileForChange() {
  const { session, professionalProfileId } = await requireProfessionalContext();
  if (session.isPreview) throw new Error("No se puede modificar Google Calendar en vista previa.");
  return professionalProfileId;
}

// El verificador queda en una cookie temporal. El estado vincula el intento
// con la sesión que lo inició, incluso si cambia la cuenta en el mismo equipo.
function oauthState(store, verifier) {
  const session = store.get("session")?.value;
  if (!session) throw new Error("Sesión requerida.");
  return createHash("sha256").update(session).update(":").update(verifier).digest("base64url");
}

/** 1) Generar URL de autorización */
export async function generarUrlConexionGoogle() {
  await profileForChange();
  const store = await cookies();
  const verifier = randomBytes(32).toString("base64url");
  const state = oauthState(store, verifier);
  store.set(verifierCookie, verifier, { ...cookieOptions, maxAge: 600 });
  const oauth2Client = getOAuth2Client();

  const url = oauth2Client.generateAuthUrl({
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    access_type: "offline",
    scope: [
      "https://www.googleapis.com/auth/calendar",
      "https://www.googleapis.com/auth/userinfo.email",
    ],
    prompt: "consent",
    include_granted_scopes: true,
  });

  return url;
}

/** 3) Desconectar Google Calendar */
export async function desconectarGoogle() {
  const professionalId = await profileForChange();
  await prisma.professionalProfile.update({
    where: { id: String(professionalId) },
    data: { googleRefreshToken: null },
  });
  revalidatePath("/panel/profesional/integraciones");
  return { success: true };
}

/**
 * Con la autorización vencida, las citas agendadas o confirmadas en ese lapso
 * no llegaron a Google y nada las reintenta. Al reconectar se publican. Las de
 * un acuerdo de atención quedan fuera: su serie la publica el acuerdo.
 */
async function publicarCitasSinEvento(professionalId) {
  const citas = await prisma.appointment.findMany({
    // El mismo filtro con que el panel cuenta las citas sin evento: lo que el
    // aviso promete que se arregla al reconectar es exactamente esto.
    where: filtroCitasSinGoogle(professionalId),
    include: {
      patient: { select: { id: true, name: true, email: true, phone: true } },
      professional: { select: { id: true, googleRefreshToken: true, user: { select: { name: true, email: true } } } },
      service: { select: { id: true, title: true, price: true, durationMin: true } },
    },
  });
  // Las que nacieron juntas como serie recurrente vuelven a Google como serie.
  await sincronizarCitasConGoogle(citas);
}

/** ¿Este profesional ya tiene guardado un refresh_token utilizable? */
async function yaEstaConectado(professionalId) {
  const profile = await prisma.professionalProfile.findUnique({
    where: { id: String(professionalId) },
    select: { googleRefreshToken: true },
  });
  return Boolean(profile?.googleRefreshToken);
}

/** 2) Intercambiar code por tokens y guardar refresh_token */
export async function guardarCredencialesGoogle(code, state) {
  try {
    const professionalId = await profileForChange();
    const store = await cookies();
    const codeVerifier = store.get(verifierCookie)?.value;
    if (!codeVerifier || typeof code !== "string" || !code || state !== oauthState(store, codeVerifier)) {
      return { error: "Vuelva a iniciar la conexión desde el panel profesional." };
    }
    store.set(verifierCookie, "", { ...cookieOptions, maxAge: 0 });
    const oauth2Client = getOAuth2Client();
    const { tokens } = await oauth2Client.getToken({ code, codeVerifier });

    // Google solo devuelve refresh_token la primera vez que se otorga el
    // consentimiento. Si no vino uno pero ya teníamos el anterior guardado, la
    // conexión sigue siendo válida: pisarlo con null sería romperla.
    if (!tokens.refresh_token) {
      if (await yaEstaConectado(professionalId)) {
        return { success: true };
      }
      return {
        error:
          "Google no devolvió refresh_token. Solución típica: desconecte la app en la cuenta de Google y vuelva a conectar.",
      };
    }

    await prisma.professionalProfile.update({
      where: { id: String(professionalId) },
      data: { googleRefreshToken: tokens.refresh_token },
    });

    await publicarCitasSinEvento(professionalId);

    return { success: true };
  } catch {
    console.error("No se pudo completar la conexión con Google Calendar.");
    return { error: "No se pudo conectar con Google. Inicie nuevamente la conexión." };
  }
}

function diagnosticoListaCalendarios(error) {
  const payload = error?.response?.data || {};
  const apiError = typeof payload.error === "object" ? payload.error : {};
  const code = String(
    apiError.status ||
    apiError.reason ||
    apiError.errors?.[0]?.reason ||
    (typeof payload.error === "string" ? payload.error : "") ||
    error?.code ||
    ""
  ).toLowerCase();
  const status = Number(error?.response?.status || apiError.code || 0);

  console.error("Error listando calendarios de Google:", { status, code });

  if (code.includes("invalid_grant") || status === 401) {
    return "La autorización de Google venció o fue revocada. Volvé a autorizar Google Calendar.";
  }

  if (code.includes("accessnotconfigured") || code.includes("service_disabled")) {
    return "La API de Google Calendar no está habilitada en el proyecto de la aplicación. Contactá a administración.";
  }

  if (
    status === 403 ||
    code.includes("insufficientpermissions") ||
    code.includes("scope")
  ) {
    return "Google rechazó el acceso a los calendarios. Volvé a autorizar la cuenta; si persiste, administración debe revisar los permisos y la API de Calendar.";
  }

  return status
    ? `No se pudieron leer sus calendarios (respuesta de Google: ${status}).`
    : "No se pudieron leer sus calendarios. Revisá la conexión e intentá nuevamente.";
}

/** 4) Los calendarios de la cuenta, para que el profesional elija cuáles cuentan */
export async function listarCalendariosGoogle() {
  try {
    const { professionalProfileId: professionalId } = await requireProfessionalContext();

    const profile = await prisma.professionalProfile.findUnique({
      where: { id: String(professionalId) },
      select: {
        googleRefreshToken: true,
        googleCalendarId: true,
        googleBusyCalendarIds: true,
        googleWarnCalendarIds: true,
      },
    });

    if (!profile?.googleRefreshToken) {
      return { success: false, error: "Conecte Google Calendar primero.", data: [] };
    }

    const calendar = getCalendarClient(profile.googleRefreshToken);
    const response = await calendar.calendarList.list({ maxResults: 250 });

    const calendarios = (response.data.items || []).map((item) => ({
      id: item.id,
      nombre: item.summary || item.id,
      esPrimary: Boolean(item.primary),
      // `owner` y `writer` permiten publicar; con `reader` o `freeBusyReader`
      // solo se puede mirar, así que no sirven como calendario de trabajo.
      puedeEscribir: item.accessRole === "owner" || item.accessRole === "writer",
      acceso: item.accessRole || "",
    }));

    return {
      success: true,
      data: {
        calendarios,
        calendarioDeTrabajo: profile.googleCalendarId || "primary",
        tambienOcupan: profile.googleBusyCalendarIds || [],
        soloAvisan: profile.googleWarnCalendarIds || [],
      },
    };
  } catch (error) {
    return { success: false, error: diagnosticoListaCalendarios(error), data: [] };
  }
}

/** 5) Guardar qué calendario usa y cuáles más le ocupan la agenda */
export async function guardarCalendariosGoogle({
  calendarioDeTrabajo,
  tambienOcupan = [],
  soloAvisan = [],
}) {
  try {
    const professionalId = await profileForChange();

    const deTrabajo = String(calendarioDeTrabajo || "").trim() || "primary";
    const extras = [...new Set(
      (Array.isArray(tambienOcupan) ? tambienOcupan : [])
        .map((id) => String(id || "").trim())
        .filter(Boolean)
        // El de trabajo ya se lee con detalle; repetirlo duplicaría cada banda.
        .filter((id) => id !== deTrabajo)
    )];

    // Un calendario no puede bloquear y avisar a la vez: si está en las dos
    // listas, gana avisar, que es la opción que no le cierra la agenda a nadie.
    const avisos = [...new Set(
      (Array.isArray(soloAvisan) ? soloAvisan : [])
        .map((id) => String(id || "").trim())
        .filter(Boolean)
        .filter((id) => id !== deTrabajo)
    )];

    await prisma.professionalProfile.update({
      where: { id: String(professionalId) },
      data: {
        googleCalendarId: deTrabajo === "primary" ? null : deTrabajo,
        googleBusyCalendarIds: extras.filter((id) => !avisos.includes(id)),
        googleWarnCalendarIds: avisos,
      },
    });

    revalidatePath("/panel/profesional/integraciones");
    revalidatePath("/panel/profesional/horarios");
    revalidatePath("/panel/profesional/citas");
    return { success: true };
  } catch {
    console.error("Error guardando calendarios de Google.");
    return { success: false, error: "No se pudo guardar la selección." };
  }
}
