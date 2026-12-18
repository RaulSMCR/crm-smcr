import { jwtVerify } from "jose";

// Compartido por el middleware y el servidor. Nunca firmar con una clave de reserva.
export function sessionKeyAvailable() {
  return (process.env.SESSION_SECRET?.trim().length || 0) >= 32;
}

export function getSecretKey() {
  if (!sessionKeyAvailable()) throw new Error("Configuración de sesión incompleta.");
  return new TextEncoder().encode(process.env.SESSION_SECRET);
}

const options = { algorithms: ["HS256"], requiredClaims: ["exp", "iat", "sub", "role"] };

export async function verifyToken(token) {
  const { payload } = await jwtVerify(token, getSecretKey(), options);
  if (payload.purpose !== undefined || !payload.sub ||
      (payload.userId !== undefined && payload.userId !== payload.sub) ||
      !Number.isSafeInteger(payload.sessionVersion) ||
      !["ADMIN", "USER", "PROFESSIONAL"].includes(payload.role) ||
      (payload.role === "PROFESSIONAL" && (!payload.professionalProfileId || payload.isApproved !== true))) {
    throw new Error("Sesión inválida.");
  }
  return payload;
}

export async function verifyAdminViewToken(token) {
  const { payload } = await jwtVerify(token, getSecretKey(), options);
  if (payload.purpose !== "admin-view" || !["USER", "PROFESSIONAL"].includes(payload.role)) return null;
  return payload;
}
