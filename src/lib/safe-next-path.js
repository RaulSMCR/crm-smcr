// La misma regla rige al ingresar desde el cliente y con una sesión ya abierta.
export function safeNextPath(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return null;
  if (value.includes("\\") || /[\p{Cc}]/u.test(value)) return null;
  const url = new URL(value, "https://crm.invalid");
  if (url.origin !== "https://crm.invalid" || url.pathname.startsWith("//")) return null;
  if (/^\/(?:api|ingresar)(?:\/|$)/i.test(url.pathname)) return null;
  return url.pathname + url.search + url.hash;
}
