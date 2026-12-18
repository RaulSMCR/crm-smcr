// src/app/api/auth/change-password/route.js
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { getSession } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function json(data, status = 200) {
  return NextResponse.json(data, { status });
}

export async function POST(request) {
  try {
    const session = await getSession();
    if (!session || session.isPreview) return json({ error: "No autorizado." }, 401);

    const userId = String(session.sub || session.userId || "");
    if (!userId) return json({ error: "Sesión inválida." }, 401);

    const ct = request.headers.get("content-type") || "";
    if (!ct.includes("application/json")) {
      return json({ error: "Content-Type debe ser application/json" }, 415);
    }

    const body = await request.json().catch(() => ({}));
    const current = String(body?.currentPassword || body?.current || "");
    const next = String(body?.newPassword || body?.password || "");
    const confirm = String(body?.confirmPassword || "");

    if (!current) return json({ error: "Ingrese su contraseña actual para continuar con la actualización segura." }, 400);
    if (!next || next.length < 8) {
      return json({ error: "La nueva contraseña debe incluir al menos 8 caracteres para proteger su acceso." }, 400);
    }
    if (confirm && next !== confirm) {
      return json({ error: "La confirmación de contraseña no coincide." }, 400);
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true, isActive: true },
    });

    if (!user || user.isActive === false) {
      return json({ error: "No fue posible ubicar una cuenta activa para completar esta actualización." }, 404);
    }

    const ok = await bcrypt.compare(current, user.passwordHash || "");
    if (!ok) return json({ error: "La contraseña actual no es correcta." }, 400);

    const passwordHash = await bcrypt.hash(next, 12);

    const { count } = await prisma.user.updateMany({
      where: { id: user.id, isActive: true, sessionVersion: session.sessionVersion, passwordHash: user.passwordHash },
      data: { passwordHash, resetTokenHash: null, resetTokenExp: null, sessionVersion: { increment: 1 } },
    });
    if (count !== 1) return json({ error: "Sesión vencida. Vuelva a ingresar." }, 401);

    return json({ ok: true, message: "Contraseña actualizada con éxito. Su acceso seguro está listo para continuar." }, 200);
  } catch {
    console.error("change-password error");
    return json({ error: "Error interno. Por favor, intente nuevamente para seguir adelante con seguridad." }, 500);
  }
}

