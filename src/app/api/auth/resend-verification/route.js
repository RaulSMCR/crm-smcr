// PATH: src/app/api/auth/resend-verification/route.js
import { NextResponse } from "next/server";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { sendVerificationEmail, ttlToDate, VERIFY_RESEND_TTL_HOURS } from "@/lib/mail";
import { checkRateLimit } from "@/lib/rate-limit";

function sha256Hex(input) {
  return crypto.createHash("sha256").update(String(input)).digest("hex");
}

export async function POST(req) {
  // Respuesta SIEMPRE genérica (anti enumeración)
  const genericOk = NextResponse.json({
    ok: true,
    message: "Si ese correo existe en el sistema, te enviamos un nuevo enlace de verificación.",
  });

  try {
    const body = await req.json().catch(() => ({}));
    const email = String(body?.email || "").trim().toLowerCase();
    if (!email) return genericOk;

    // Rate limit: 3 / 60 min por email. Respuesta neutra si está limitado
    // (anti-bombardeo de correos; Resend cobra por envío).
    const rl = await checkRateLimit(`resend:${email}`, { max: 3, windowMinutes: 60 });
    if (rl.limited) {
      console.warn("[resend-verification] rate limit alcanzado. Sin envío.");
      return genericOk;
    }

    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, emailVerified: true, isActive: true },
    });

    if (!user) return genericOk;
    if (user.isActive === false) return genericOk;
    if (user.emailVerified) return genericOk;

    // Nuevo token + hash + exp
    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = sha256Hex(token);
    const expiresAt = ttlToDate(VERIFY_RESEND_TTL_HOURS);

    const { count } = await prisma.user.updateMany({
      where: { id: user.id, email, isActive: true, emailVerified: false },
      data: {
        verifyTokenHash: tokenHash,
        verifyTokenExp: expiresAt,
      },
    });

    if (count !== 1) return genericOk;
    try {
      await sendVerificationEmail(email, token, VERIFY_RESEND_TTL_HOURS);
    } catch {
      console.error("RESEND_VERIFICATION_EMAIL_ERROR.");
    }

    return genericOk;
  } catch {
    console.error("resend-verification error.");
    return genericOk;
  }
}
