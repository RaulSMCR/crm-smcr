// src/middleware.js
import { NextResponse } from "next/server";
import { sessionKeyAvailable, verifyToken, verifyAdminViewToken } from "@/lib/session-jwt";

// Públicas exactas
const PUBLIC_EXACT = new Set([
  "/",
  "/ingresar",
  "/registro",
  "/registro/usuario",
  "/registro/profesional",
  "/contacto",
  "/faq",
  "/profesionales",
  "/servicios",
  "/espera-aprobacion",
  "/verificar-email",
  // PWA de pacientes: el navegador pide el manifest SIN credenciales (no lleva
  // la cookie de sesión), así que debe ser público o la app no es instalable.
  // La página offline se sirve desde el service worker y también debe ser
  // alcanzable sin sesión. Ambas viven bajo el prefijo /mi (protegido abajo),
  // por eso se listan aquí como excepciones públicas explícitas.
  "/mi/manifest.webmanifest",
  "/mi-offline.html",
  // Lo mismo para la PWA de profesionales (/pro/*).
  "/pro/manifest.webmanifest",
  "/pro-offline.html",
]);

// Públicas por prefijo
const PUBLIC_PREFIX = ["/blog"];

// API auth pública
const API_AUTH_PREFIX = "/api/auth";

// Webhooks públicos (verificados por firma, no por JWT)
const PUBLIC_API_EXACT = new Set(["/api/payment/webhook"]);

// Protegidas por rol
const PROTECTED_ROUTES = [
  { prefix: "/panel/admin", role: "ADMIN" },
  { prefix: "/panel/profesional", role: "PROFESSIONAL" },
  { prefix: "/panel/paciente", role: "USER" },
  { prefix: "/api/admin", role: "ADMIN" },
  // PWA de pacientes (/mi/*): mismas reglas que el panel del paciente (rol USER).
  // /api/mi va antes que /mi por claridad; el matcheo es por startsWith y no se
  // solapan ("/api/mi/..." no empieza por "/mi"). Sin sesión: la lógica de abajo
  // responde 401 JSON en /api/* y redirige a /ingresar en las páginas.
  { prefix: "/api/mi", role: "USER" },
  { prefix: "/mi", role: "USER" },
  // PWA de profesionales (/pro/*): mismas reglas que el panel del profesional.
  // Cada ruta de /api/pro exige además lo suyo (p. ej. pagos manuales: solo Raúl).
  { prefix: "/api/pro", role: "PROFESSIONAL" },
  { prefix: "/pro", role: "PROFESSIONAL" },
];

/**
 * ¿La ruta está bajo ese prefijo? Por segmento completo: con un `startsWith`
 * pelado, "/pro" atrapaba las fichas públicas "/profesionales/…" y "/mi" las
 * páginas públicas de la raíz que empiezan igual ("/miedo", "/migracion").
 */
function estaBajo(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function isPublicPath(pathname) {
  if (PUBLIC_EXACT.has(pathname)) return true;
  return PUBLIC_PREFIX.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export async function middleware(request) {
  const { pathname, search } = request.nextUrl;

  const isPublic = isPublicPath(pathname);
  const isApiAuth = pathname.startsWith(API_AUTH_PREFIX);
  const isPublicApiExact = PUBLIC_API_EXACT.has(pathname);

  // B) Permitir públicas, /api/auth y webhooks con firma propia
  if (isPublic || isApiAuth || isPublicApiExact) {
    return NextResponse.next();
  }

  // C) ¿Ruta protegida?
  const rule = PROTECTED_ROUTES.find((r) => estaBajo(pathname, r.prefix));
  if (!rule) return NextResponse.next();

  // D) Si falta secret en prod, no rompemos middleware: devolvemos 503/redirect
  if (!sessionKeyAvailable()) {
    if (pathname.startsWith("/api")) {
      return NextResponse.json({ error: "Servicio no disponible." }, { status: 503 });
    }
    const url = new URL("/ingresar", request.url);
    url.searchParams.set("error", "server_misconfigured");
    return NextResponse.redirect(url);
  }

  const token = request.cookies.get("session")?.value;
  let payload = token ? await verifyToken(token).catch(() => null) : null;

  // 1) Sin sesión
  if (!payload) {
    if (pathname.startsWith("/api")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const url = new URL("/ingresar", request.url);
    // Nunca propagar códigos OAuth a otra URL ni a una sesión nueva.
    const next = pathname === "/panel/profesional/integraciones/callback"
      ? "/panel/profesional/integraciones" : pathname + (search || "");
    url.searchParams.set("next", next);
    return NextResponse.redirect(url);
  }

  if (payload.role === "ADMIN") {
    const viewToken = request.cookies.get("admin_view")?.value;
    const view = viewToken ? await verifyAdminViewToken(viewToken).catch(() => null) : null;
    if (view && view.sub === payload.sub) payload = { ...payload, role: view.role, isApproved: true };
  }

  // 2) Rol incorrecto
  if (payload.role !== rule.role) {
    if (pathname.startsWith("/api")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    let target = "/ingresar";
    if (payload.role === "ADMIN") target = "/panel/admin";
    else if (payload.role === "PROFESSIONAL") target = "/panel/profesional";
    else target = "/panel/paciente";
    return NextResponse.redirect(new URL(target, request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico).*)"],
};
