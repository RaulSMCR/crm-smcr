import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { generarUrlConexionGoogle, desconectarGoogle } from "@/actions/google-connect-actions";
import { GET as callback } from "@/app/panel/profesional/integraciones/callback/route";

const { jar, context, oauth, save } = vi.hoisted(() => ({
  jar: new Map(), context: vi.fn(), save: vi.fn(),
  oauth: { generateAuthUrl: vi.fn(), getToken: vi.fn() },
}));
vi.mock("next/headers", () => ({ cookies: async () => jar }));
vi.mock("@/lib/auth-guards", () => ({ requireProfessionalContext: context }));
vi.mock("@/lib/google-oauth", () => ({ getOAuth2Client: () => oauth }));
vi.mock("@/lib/google", () => ({}));
vi.mock("@/lib/appointments", () => ({ sincronizarCitasConGoogle: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: { professionalProfile: { update: save }, appointment: { findMany: async () => [] } },
}));

beforeEach(() => {
  vi.clearAllMocks();
  jar.clear();
  jar.set("session", { value: "sesion-local" });
  const set = Map.prototype.set.bind(jar);
  jar.set = (key, value, options) => set(key, options ? { value, options } : value);
  context.mockResolvedValue({ session: {}, professionalProfileId: "p1" });
  oauth.getToken.mockResolvedValue({ tokens: { refresh_token: "prueba" } });
});

function volver(state) {
  return callback(new Request("https://crm.invalid/callback?code=temporal&state=" + state));
}

it("vincula el canje a la sesión y al verificador temporal y lo descarta al usarlo", async () => {
  await generarUrlConexionGoogle();
  const { state, code_challenge, code_challenge_method } = oauth.generateAuthUrl.mock.calls[0][0];
  expect(code_challenge_method).toBe("S256");
  const { value, options } = jar.get("google-pkce");
  expect(options).toMatchObject({ httpOnly: true, maxAge: 600, sameSite: "lax" });
  expect(createHash("sha256").update(value).digest("base64url")).toBe(code_challenge);
  await volver("distinto");
  jar.set("session", { value: "otra" });
  await volver(state);
  expect(oauth.getToken).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  jar.set("session", { value: "sesion-local" });
  const response = await volver(state);
  expect(response.headers.get("location")).toBe("https://crm.invalid/panel/profesional/integraciones?success=google_connected");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(oauth.getToken).toHaveBeenCalledWith({ code: "temporal", codeVerifier: value });
  await volver(state);
  expect(save).toHaveBeenCalledTimes(1);
  expect(oauth.getToken).toHaveBeenCalledTimes(1);
});

it("la vista previa no conecta ni desconecta el calendario del profesional", async () => {
  context.mockResolvedValue({ session: { isPreview: true }, professionalProfileId: "p1" });
  await expect(generarUrlConexionGoogle()).rejects.toThrow("vista previa");
  await expect(desconectarGoogle()).rejects.toThrow("vista previa");
  expect(save).not.toHaveBeenCalled();
});
