import { NextResponse } from "next/server";
import { verifyEmail } from "@/actions/auth-actions";

// Igual que /verificar-email, confirmar el correo y dejar el acceso a login(),
// que exige contraseña, cuenta activa y aprobación profesional.
export async function POST(request) {
  const body = await request.json().catch(() => null);
  const result = await verifyEmail(body?.token);
  if (!result.success) return NextResponse.json({ error: result.error }, { status: 400 });
  return NextResponse.json({ ok: true, entity: "USER", role: result.role, isApproved: result.isApproved });
}
