// src/app/api/pro/seguros/formularios/route.js
//
// POST { invoiceId }  arma el formulario PALIG de un pago que ya se facturó y
// quedó sin formulario (el paciente entregó el suyo después de pagar). No emite
// otra factura ni pide comprobante. Solo sobre facturas del profesional de la
// sesión; queda en «Por firmar y enviar» para que lo revise y lo envíe.

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession, isPreviewSession, PREVIEW_BLOCKED_MESSAGE } from "@/lib/auth";
import { generarFormularioDeFactura, resumenPalig } from "@/lib/palig-service";
import { PaligError } from "@/lib/palig-pdf";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request) {
  const session = await getSession();
  if (!session || session.role !== "PROFESSIONAL") return NextResponse.json({ message: "Sesión requerida." }, { status: 401 });
  if (isPreviewSession(session)) return NextResponse.json({ message: PREVIEW_BLOCKED_MESSAGE }, { status: 403 });
  const userId = String(session.sub || session.userId || "");
  const perfil = userId
    ? await prisma.professionalProfile.findUnique({ where: { userId }, select: { id: true, isApproved: true } })
    : null;
  if (!perfil?.isApproved) return NextResponse.json({ message: "El perfil profesional no está aprobado." }, { status: 403 });

  try {
    const body = await request.json().catch(() => ({}));
    const claim = await generarFormularioDeFactura(prisma, { professionalId: perfil.id, invoiceId: body?.invoiceId });
    return NextResponse.json(resumenPalig(claim), { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof PaligError) return NextResponse.json({ message: error.message }, { status: error.status });
    console.error("[pro/seguros/formularios] error:", error?.name || "error");
    return NextResponse.json({ message: "No se pudo generar el formulario. Actualice la pantalla para comprobar si ya quedó en «Por firmar y enviar»." }, { status: 500 });
  }
}
