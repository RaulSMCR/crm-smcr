// src/actions/auth-actions.js
"use server";

import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import crypto from "crypto";
import { sendVerificationEmail, ttlToDate, VERIFY_TOKEN_TTL_HOURS } from "@/lib/mail";
import { signToken, getSession as getLibSession } from "@/lib/auth";
import { slugUnico } from "@/lib/slug";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { checkRateLimit, recordAttempt } from "@/lib/rate-limit";
import { verifyTurnstile } from "@/lib/turnstile";
import { CONTEXTOS, VERSION_ACUERDO } from "@/lib/acuerdo";
import { normalizarGrado } from "@/lib/grados-academicos";
import {
  CV_UPLOAD_BUCKET,
  getCvStoragePathFromPublicUrl,
  getExtensionFromPendingCvPath,
  isPendingCvPath,
} from "@/lib/cv-upload";

// IP del cliente a partir de las cabeceras (primer valor de x-forwarded-for).
async function getClientIp() {
  const h = await headers();
  return (
    h.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    h.get("x-real-ip") ||
    "unknown"
  );
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function normalizePhone(value) {
  const phone = String(value || "").trim();
  if (!phone) return "";
  return phone.replace(/\s+/g, " ");
}

function isPhoneValid(value) {
  const phone = normalizePhone(value);
  if (!/^[+0-9()\-\s]+$/.test(phone)) return false;
  const digits = (phone.match(/\d/g) || []).length;
  return digits >= 8;
}

function normalizeIdentification(value) {
  return String(value || "").trim();
}

function normalizeMarketingValue(value, fallback = "", max = 160) {
  const raw = String(value || "").trim();
  const safe = raw || fallback;
  return safe ? safe.slice(0, max) : null;
}

function readMarketingAttribution(formData, defaults = {}) {
  return {
    acquisitionChannel: normalizeMarketingValue(
      formData.get("acquisitionChannel"),
      defaults.acquisitionChannel || "Directo",
      120
    ),
    campaignName: normalizeMarketingValue(
      formData.get("campaignName"),
      defaults.campaignName || "",
      160
    ),
    // Detalle sin colapsar (los dos de arriba son el resumen legible)
    utmSource: normalizeMarketingValue(formData.get("utmSource"), "", 120),
    utmMedium: normalizeMarketingValue(formData.get("utmMedium"), "", 120),
    utmCampaign: normalizeMarketingValue(formData.get("utmCampaign"), "", 160),
    utmTerm: normalizeMarketingValue(formData.get("utmTerm"), "", 160),
    utmContent: normalizeMarketingValue(formData.get("utmContent"), "", 160),
    referrer: normalizeMarketingValue(formData.get("referrer"), "", 200),
    landingPath: normalizeMarketingValue(formData.get("landingPath"), "", 500),
  };
}

// Si esta persona ya había escrito por un formulario público, sus leads pasan a
// CONVERTED y quedan enlazados al User. Best-effort: no debe romper el registro.
async function linkLeadsToUser(userId, email) {
  if (!userId || !email) return;
  try {
    await prisma.lead.updateMany({
      where: { email: String(email).trim().toLowerCase(), userId: null },
      data: { userId, status: "CONVERTED" },
    });
  } catch {
    console.error("Error vinculando leads al usuario.");
  }
}

async function linkAnonymousMarketingEvents(userId) {
  if (!userId) return;

  try {
    const cookieStore = await cookies();
    const anonId = cookieStore.get("anon_id")?.value;
    if (!anonId) return;

    await prisma.postViewEvent.updateMany({
      where: { anonId, userId: null },
      data: { userId },
    });
  } catch {
    console.error("Error vinculando eventos anonimos de marketing.");
  }
}

function isIdentificationValid(value) {
  const identification = normalizeIdentification(value);
  if (!identification) return false;
  if (!/^[A-Za-z0-9.\-\s]+$/.test(identification)) return false;
  const compact = identification.replace(/\s+/g, "");
  return compact.length >= 5 && compact.length <= 32;
}

function isEmailValid(value) {
  const email = normalizeEmail(value);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function getPasswordIssues(password, confirmPassword) {
  const issues = [];
  if (String(password || "").length < 8) issues.push("Debe incluir al menos 8 caracteres.");
  if (!/\d/.test(String(password || ""))) issues.push("Debe incluir al menos un número.");
  if (!/[!@#$%^&*(),.?\":{}|<>]/.test(String(password || ""))) issues.push("Debe incluir al menos un símbolo.");
  if (String(password || "") !== String(confirmPassword || "")) issues.push("La confirmación no coincide.");
  return issues;
}

export async function getSession() {
  return await getLibSession();
}

export async function login(formData) {
  const email = normalizeEmail(formData.get("email"));
  const password = String(formData.get("password") || "");
  const captchaToken = String(formData.get("captchaToken") || "");

  if (!email || !password) return { error: "Credenciales requeridas." };

  const ip = await getClientIp();
  const rlKey = `login:${ip}:${email}`;

  // Rate limit: 5 intentos FALLIDOS / 15 min. Solo consultamos (no registramos
  // aquí); un login correcto no consume presupuesto.
  const rl = await checkRateLimit(rlKey, { max: 5, windowMinutes: 15, record: false });
  if (rl.limited) {
    return { error: "Demasiados intentos. Esperá unos minutos e intentá de nuevo." };
  }

  // Verificación de Turnstile (se omite si no hay TURNSTILE_SECRET_KEY).
  const captchaOk = await verifyTurnstile(captchaToken, ip);
  if (!captchaOk) {
    return { error: "La verificación de seguridad falló. Recargá la página e intentá de nuevo." };
  }

  try {
    const user = await prisma.user.findUnique({
      where: { email },
      include: { professionalProfile: true },
    });

    if (!user || !user.passwordHash) {
      await recordAttempt(rlKey);
      return { error: "Credenciales inválidas." };
    }

    const isValid = await bcrypt.compare(password, user.passwordHash);
    if (!isValid) {
      await recordAttempt(rlKey);
      return { error: "Credenciales inválidas." };
    }

    if (!user.emailVerified) {
      return { error: "Debe verificar el correo electrónico antes de continuar.", code: "EMAIL_NOT_VERIFIED" };
    }

    if (!user.isActive) {
      return { error: "Esta cuenta ha sido desactivada. Por favor, contacte soporte." };
    }

    if (user.role === "PROFESSIONAL") {
      if (!user.professionalProfile) return { error: "El perfil profesional está incompleto. Por favor, contacte soporte." };
      if (!user.professionalProfile.isApproved) {
        return {
          error:
            "Su postulación está en revisión. El coordinador del sitio le estará contactando para agendar una entrevista.",
          code: "PRO_NOT_APPROVED",
        };
      }
    }

    await prisma.user
      .update({ where: { id: user.id }, data: { lastLogin: new Date() } })
      .catch(() => console.error("Error actualizando lastLogin."));

    // Adjudica al usuario los PostViewEvent anónimos de este dispositivo (cookie
    // anon_id) — misma función que usa registerUser. Cierra el hueco de que el
    // historial de lectura solo se vinculaba en el registro (AUDIT-PWA · RIESGOS-6).
    // Silenciosa por dentro (try/catch): un fallo de vinculación nunca rompe el login.
    await linkAnonymousMarketingEvents(user.id);

    const sessionData = {
      sub: user.id,
      userId: user.id,
      email: user.email,
      role: user.role,
      emailVerified: user.emailVerified,
      name: user.name,
      professionalProfileId: user.professionalProfile?.id || null,
      slug: user.professionalProfile?.slug || null,
      isApproved: user.role === "PROFESSIONAL" ? !!user.professionalProfile?.isApproved : true,
      sessionVersion: user.sessionVersion,
    };

    const token = await signToken(sessionData);

    (await cookies()).set("session", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      expires: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      sameSite: "lax",
      path: "/",
    });

    return { success: true, role: user.role };
  } catch {
    console.error("Login error.");
    return { error: "Ocurrió un error inesperado." };
  }
}

export async function registerProfessional(formData) {
  const ip = await getClientIp();
  const rl = await checkRateLimit(`register:${ip}`, { max: 5, windowMinutes: 60 });
  if (rl.limited) {
    return { error: "Demasiados intentos. Esperá unos minutos e intentá de nuevo." };
  }
  const captchaOk = await verifyTurnstile(String(formData.get("captchaToken") || ""), ip);
  if (!captchaOk) {
    return { error: "La verificación de seguridad falló. Recargá la página e intentá de nuevo." };
  }

  const name = String(formData.get("name") || "").trim();
  const email = normalizeEmail(formData.get("email"));
  const phone = normalizePhone(formData.get("phone"));
  const password = String(formData.get("password") || "");
  const confirmPassword = String(formData.get("confirmPassword") || "");
  const identification = normalizeIdentification(formData.get("identification"));
  const academicDegree = normalizarGrado(formData.get("academicDegree"));
  const specialty = String(formData.get("specialty") || "").trim();
  const bio = formData.get("bio") ? String(formData.get("bio")).trim() : null;
  const coverLetter = formData.get("coverLetter") ? String(formData.get("coverLetter")).trim() : null;
  const cvUrl = formData.get("cvUrl") ? String(formData.get("cvUrl")).trim() : null;
  const introVideoUrl = formData.get("introVideoUrl") ? String(formData.get("introVideoUrl")).trim() : null;
  const licenseNumber = formData.get("licenseNumber") ? String(formData.get("licenseNumber")).trim() : null;

  const attribution = readMarketingAttribution(formData, {
    acquisitionChannel: "Directo",
    campaignName: "Captacion Profesionales",
  });

  if (!name) return { error: "Falta el nombre completo para continuar con el registro." };
  if (!email) return { error: "Falta el correo electrónico para proteger y validar el acceso." };
  if (!isEmailValid(email)) return { error: "El correo electrónico no tiene un formato válido." };
  if (!phone) return { error: "Falta el teléfono de contacto para continuar con seguridad." };
  if (!isPhoneValid(phone)) return { error: "El teléfono no es válido. Debe incluir al menos 8 dígitos." };
  // La cédula es el dato con el que se individualiza a la Parte en el contrato
  // de prestación de servicios; sin ella no hay contrato que redactar.
  if (!identification) return { error: "Falta el número de cédula o identificación." };
  if (!academicDegree) return { error: "Falta indicar el título profesional." };
  if (!specialty) return { error: "Falta indicar la especialidad profesional." };
  if (!licenseNumber) return { error: "Falta el número de licencia o matrícula profesional." };
  if (!cvUrl) return { error: "Falta adjuntar el CV en PDF para validar credenciales profesionales." };
  const pendingCvPath = process.env.NEXT_PUBLIC_SUPABASE_URL
    ? getCvStoragePathFromPublicUrl(cvUrl, process.env.NEXT_PUBLIC_SUPABASE_URL)
    : null;
  if (!isPendingCvPath(pendingCvPath)) {
    return { error: "La carga del CV no es valida. Adjunte el CV nuevamente para continuar." };
  }
  if (identification && !isIdentificationValid(identification)) return { error: "La identificación ingresada no es válida." };
  if (introVideoUrl) {
    try {
      new URL(introVideoUrl);
    } catch {
      return { error: "La URL del video de introducción no es válida." };
    }
  }
  const professionalPasswordIssues = getPasswordIssues(password, confirmPassword);
  if (professionalPasswordIssues.length > 0) {
    return {
      error: `No fue posible completar la seguridad de la cuenta. ${professionalPasswordIssues.join(" ")}`,
    };
  }

  try {
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) return { error: "El correo ya está registrado." };

    // Antes acá vivía `name.replace(/[^\w\s-]/g, "")`, con `\w` sin flag `u`.
    // `\w` es `[A-Za-z0-9_]`, así que la letra acentuada no coincidía y se
    // **borraba**: "Raúl" quedaba "Ral". Es un bug distinto al que mutiló los
    // slugs de artículo —aquel reemplazaba por guión, este directamente come la
    // letra— pero la causa es la misma: filtrar antes de transliterar.
    const slug = await slugUnico(
      name,
      async (candidato) =>
        Boolean(
          await prisma.professionalProfile.findUnique({
            where: { slug: candidato },
            select: { id: true },
          }),
        ),
      { fallback: "profesional" },
    );

    const hashedPassword = await bcrypt.hash(password, 12);
    const verifyToken = crypto.randomBytes(32).toString("hex");
    const verifyTokenHash = crypto.createHash("sha256").update(verifyToken).digest("hex");

    let createdUser = null;
    await prisma.$transaction(async (tx) => {
      createdUser = await tx.user.create({
        data: {
          name,
          email,
          phone,
          identification: identification || null,
          passwordHash: hashedPassword,
          role: "PROFESSIONAL",
          emailVerified: false,
          isActive: true,
          verifyTokenHash,
          verifyTokenExp: ttlToDate(VERIFY_TOKEN_TTL_HOURS),
          ...attribution,
        },
      });

      await tx.professionalProfile.create({
        data: {
          userId: createdUser.id,
          specialty,
          academicDegree,
          slug,
          bio,
          profileReviewDraft: bio || null,
          profileReviewStatus: bio ? "PENDING" : "EMPTY",
          profileReviewSubmittedAt: bio ? new Date() : null,
          coverLetter,
          cvUrl: `${CV_UPLOAD_BUCKET}/${pendingCvPath}`,
          introVideoUrl,
          licenseNumber,
          isApproved: false,
        },
      });
    });

    await linkAnonymousMarketingEvents(createdUser?.id);
    await linkLeadsToUser(createdUser?.id, email);

    try {
      if (cvUrl && createdUser) {
        if (pendingCvPath) {
          const ext = getExtensionFromPendingCvPath(pendingCvPath) || "pdf";
          const destPath = `${createdUser.id}/cv.${ext}`;
          const supabaseAdmin = getSupabaseAdmin();

          const { error: moveError } = await supabaseAdmin.storage.from(CV_UPLOAD_BUCKET).move(pendingCvPath, destPath);

          if (moveError) {
            console.error("Error moviendo CV en Supabase.");
          } else {
            await prisma.professionalProfile
              .update({ where: { userId: createdUser.id }, data: { cvUrl: `${CV_UPLOAD_BUCKET}/${destPath}` } })
              .catch(() => {});
          }
        }
      }
    } catch {
      console.error("Error handling CV move.");
    }

    let verificationEmailSent = false;
    if (process.env.RESEND_API_KEY) {
      try {
        await sendVerificationEmail(email, verifyToken, VERIFY_TOKEN_TTL_HOURS);
        verificationEmailSent = true;
      } catch {
        console.error("Error enviando email de verificacion a profesional.");
      }
    }

    if (!process.env.RESEND_API_KEY || !verificationEmailSent) {
      return {
        success: true,
        warning:
          "El perfil fue creado, pero no fue posible enviar el correo de verificación en este momento. Para proteger su acceso, solicite reenvío del enlace desde la pantalla de verificación.",
      };
    }

    return { success: true, message: "Registro completado. Se envió un correo de verificación para continuar de forma segura." };
  } catch {
    console.error("Error registro profesional.");
    return { error: "Error al crear la cuenta. Inténtalo de nuevo." };
  }
}

export async function registerUser(formData) {
  const ip = await getClientIp();
  const rl = await checkRateLimit(`register:${ip}`, { max: 5, windowMinutes: 60 });
  if (rl.limited) {
    return { error: "Demasiados intentos. Esperá unos minutos e intentá de nuevo." };
  }
  const captchaOk = await verifyTurnstile(String(formData.get("captchaToken") || ""), ip);
  if (!captchaOk) {
    return { error: "La verificación de seguridad falló. Recargá la página e intentá de nuevo." };
  }

  const name = String(formData.get("name") || "").trim();
  const email = normalizeEmail(formData.get("email"));
  const phone = normalizePhone(formData.get("phone"));
  const identification = normalizeIdentification(formData.get("identification"));
  const birthDateRaw = String(formData.get("birthDate") || "").trim();
  const birthDate = birthDateRaw ? new Date(`${birthDateRaw}T00:00:00.000Z`) : null;
  const gender = String(formData.get("gender") || "").trim() || null;
  const interests = String(formData.get("interests") || "").trim() || null;
  const password = String(formData.get("password") || "");
  const confirmPassword = String(formData.get("confirmPassword") || "");
  const acuerdoVersion = String(formData.get("acuerdoVersion") || "").trim();

  const attribution = readMarketingAttribution(formData, {
    acquisitionChannel: "Directo",
  });

  if (!name) return { error: "Falta el nombre completo para crear la cuenta." };
  if (!email) return { error: "Falta el correo electrónico para proteger y validar el acceso." };
  if (!isEmailValid(email)) return { error: "El correo electrónico no tiene un formato válido." };
  if (!phone) return { error: "Falta el teléfono de contacto para coordinar la atención de forma segura." };
  if (!isPhoneValid(phone)) return { error: "El teléfono no es válido. Debe incluir al menos 8 dígitos." };
  if (!identification) return { error: "Falta la identificación para completar el registro seguro." };
  if (!isIdentificationValid(identification)) return { error: "La identificación ingresada no es válida." };
  if (birthDateRaw && Number.isNaN(birthDate?.getTime?.())) return { error: "La fecha de nacimiento no es válida." };
  const userPasswordIssues = getPasswordIssues(password, confirmPassword);
  if (userPasswordIssues.length > 0) {
    return {
      error: `No fue posible completar la seguridad de la cuenta. ${userPasswordIssues.join(" ")}`,
    };
  }
  // Se revalida acá y no solo en la casilla del formulario: el consentimiento
  // para datos de salud tiene que ser expreso y demostrable (Ley 8968, art. 9),
  // y una casilla marcada en el navegador no prueba nada por sí sola.
  if (acuerdoVersion !== VERSION_ACUERDO) {
    return {
      error: "Necesitamos que leas y aceptes el acuerdo de atención para crear tu cuenta.",
    };
  }

  try {
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) return { error: "El correo ya está registrado." };

    const hashedPassword = await bcrypt.hash(password, 12);
    const verifyToken = crypto.randomBytes(32).toString("hex");
    const verifyTokenHash = crypto.createHash("sha256").update(verifyToken).digest("hex");

    const userAgent = (await headers()).get("user-agent")?.slice(0, 512) || null;

    const createdUser = await prisma.user.create({
      data: {
        name,
        email,
        phone,
        identification,
        birthDate,
        gender,
        interests,
        passwordHash: hashedPassword,
        role: "USER",
        emailVerified: false,
        isActive: true,
        verifyTokenHash,
        verifyTokenExp: ttlToDate(VERIFY_TOKEN_TTL_HOURS),
        acuerdoVersion: VERSION_ACUERDO,
        acuerdoAceptadoAt: new Date(),
        // Escritura anidada: la cuenta y la prueba del consentimiento nacen en la
        // misma transacción. Una cuenta sin su fila de aceptación sería una
        // cuenta que nunca aceptó nada.
        acuerdosAceptados: {
          create: {
            version: VERSION_ACUERDO,
            contexto: CONTEXTOS.REGISTRO,
            ip: ip === "unknown" ? null : ip,
            userAgent,
          },
        },
        ...attribution,
      },
    });

    await linkAnonymousMarketingEvents(createdUser.id);
    await linkLeadsToUser(createdUser.id, email);

    let verificationEmailSent = false;
    if (process.env.RESEND_API_KEY) {
      try {
        await sendVerificationEmail(email, verifyToken, VERIFY_TOKEN_TTL_HOURS);
        verificationEmailSent = true;
      } catch {
        console.error("Error enviando email de verificacion a paciente.");
      }
    }

    if (!process.env.RESEND_API_KEY || !verificationEmailSent) {
      return {
        success: true,
        warning:
          "La cuenta fue creada, pero no fue posible enviar el correo de verificación en este momento. Para proteger su acceso, solicite reenvío del enlace desde la pantalla de verificación.",
      };
    }

    return { success: true, message: "Registro completado. Se envió un correo de verificación para continuar de forma segura." };
  } catch (error) {
    if (error?.code === "P2002") {
      return { error: "Ya existe un usuario con ese dato único. Revise correo/identificación." };
    }
    console.error("Error registro usuario.");
    return { error: "Error al registrarse. Inténtalo de nuevo." };
  }
}

export async function verifyEmail(token) {
  const invalid = { error: "Token inválido o expirado." };
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return invalid;
  const verifyTokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const where = { verifyTokenHash, emailVerified: false, isActive: true };

  try {
    const user = await prisma.user.findFirst({
      where: { ...where, verifyTokenExp: { gt: new Date() } },
      select: { id: true, role: true, email: true, professionalProfile: { select: { isApproved: true } } },
    });
    if (!user) return invalid;

    const { count } = await prisma.user.updateMany({
      where: { ...where, id: user.id, verifyTokenExp: { gt: new Date() } },
      data: { emailVerified: true, verifyTokenHash: null, verifyTokenExp: null },
    });
    if (count !== 1) return invalid;
    const isApproved = user.role !== "PROFESSIONAL" || !!user.professionalProfile?.isApproved;
    return { success: true, role: user.role, email: user.email, isApproved };
  } catch {
    console.error("Error verificando email.");
    return { error: "Error al verificar." };
  }
}

export async function logout() {
  try {
    const cookieStore = await cookies();
    cookieStore.delete("session");
    cookieStore.delete("admin_view");
  } catch {
    console.error("Error al borrar cookie en logout (no crítico).");
  }

  revalidatePath("/", "layout");
  redirect("/ingresar");
}



