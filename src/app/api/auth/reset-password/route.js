// src/app/api/auth/reset-password/route.js
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { createHash } from "crypto";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function json(data, status = 200) {
  return NextResponse.json(data, { status });
}

export async function POST(request) {
  try {
    const ct = request.headers.get("content-type") || "";
    if (!ct.includes("application/json")) {
      return json({ error: "Content-Type debe ser application/json" }, 415);
    }

    const body = await request.json().catch(() => ({}));

    const rawToken = String(body?.token || "").trim();
    const newPassword = String(body?.password || "");
    const confirm = String(body?.confirmPassword || "");

    if (!rawToken) return json({ error: "El enlace está incompleto. Pedí uno nuevo desde «Olvidé mi contraseña»." }, 400);
    if (!newPassword || newPassword.length < 8) {
      return json({ error: "La contraseña necesita al menos 8 caracteres." }, 400);
    }
    if (newPassword !== confirm) {
      return json({ error: "Las dos contraseñas no coinciden. Revisalas e intentá de nuevo." }, 400);
    }

    const expired = () => json({ error: "El enlace venció o ya se usó. Pedí uno nuevo desde «Olvidé mi contraseña»." }, 400);
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");

    const user = await prisma.user.findFirst({
      where: {
        resetTokenHash: tokenHash,
        resetTokenExp: { gt: new Date() },
        isActive: true,
      },
      select: { id: true },
    });

    if (!user) return expired();

    const passwordHash = await bcrypt.hash(newPassword, 12);

    // El enlace puede haber vencido, cambiado o sido consumido durante bcrypt.
    const { count } = await prisma.user.updateMany({
      where: { id: user.id, isActive: true, resetTokenHash: tokenHash, resetTokenExp: { gt: new Date() } },
      data: {
        passwordHash,
        resetTokenHash: null,
        resetTokenExp: null,
        sessionVersion: { increment: 1 },
      },
    });

    if (count !== 1) return expired();
    return json({ ok: true, message: "Contraseña actualizada con éxito. Ya puede ingresar y continuar con su proceso." }, 200);
  } catch {
    console.error("reset-password error");
    return json({ error: "Error interno. Por favor, intente nuevamente para seguir adelante con seguridad." }, 500);
  }
}

