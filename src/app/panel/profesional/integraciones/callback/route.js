import { NextResponse } from "next/server";
import { guardarCredencialesGoogle } from "@/actions/google-connect-actions";

// Un Route Handler permite consumir la cookie PKCE antes del canje.
export async function GET(request) {
  const params = new URL(request.url).searchParams;
  const destination = new URL("/panel/profesional/integraciones", request.url);
  if (params.has("error") || !params.get("code")) {
    destination.searchParams.set("error", "google_denied");
  } else {
    const result = await guardarCredencialesGoogle(params.get("code"), params.get("state"));
    if (result.error) destination.searchParams.set("error", result.error);
    else destination.searchParams.set("success", "google_connected");
  }

  const response = NextResponse.redirect(destination, 303);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
