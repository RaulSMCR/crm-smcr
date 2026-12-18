import { describe, it, expect, vi, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { safeNextPath } from "@/lib/safe-next-path";
import { middleware } from "@/middleware";
import { parseStorageReference } from "@/lib/storage";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { POST as reset } from "@/app/api/auth/reset-password/route";
import { POST as change } from "@/app/api/auth/change-password/route";
import { POST as verify } from "@/app/api/auth/verify-email/route";

vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() } },
}));
vi.mock("@/lib/auth", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/mail", () => ({}));
vi.mock("bcryptjs", () => ({ default: { hash: async () => "nuevo", compare: async () => true } }));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

function request(body) {
  return new Request("https://crm.invalid/", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

describe("acceso y archivos privados", () => {
  it("exige una clave configurada y protege segmentos con extensión de archivo", async () => {
    const req = new NextRequest("https://crm.invalid/api/admin/posts/archivo.png");
    vi.stubEnv("SESSION_SECRET", "");
    expect((await middleware(req)).status).toBe(503);
    vi.stubEnv("SESSION_SECRET", "x".repeat(32));
    expect((await middleware(req)).status).toBe(401);
  });

  it("solo redirige a páginas internas y conserva la reserva", () => {
    for (const url of ["//example.invalid", "/\\example.invalid", "/\n/example.invalid", "/a/..//x", "/a/../api/files", "/ingresar"]) {
      expect(safeNextPath(url)).toBeNull();
    }
    expect(safeNextPath("/agendar?hora=17%3A00")).toBe("/agendar?hora=17%3A00");
  });

  it("rechaza referencias que Storage podría reinterpretar después de autorizar", () => {
    for (const path of ["%2e%2e", "a%2fb", "a?b", "a#b", ".", "", "a\\b"]) {
      expect(parseStorageReference("insurance-templates/" + path + "/template.pdf")).toBeNull();
    }
    expect(parseStorageReference("CVS/user-1/cv.pdf")).toEqual({ bucket: "CVS", path: "user-1/cv.pdf" });
  });
});

describe("enlaces de cuenta de un solo uso", () => {
  const token = "a".repeat(64);
  it("dos restablecimientos simultáneos compiten por la misma escritura condicionada", async () => {
    prisma.user.findFirst.mockResolvedValue({ id: "u" });
    prisma.user.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    const body = { token, password: "clave-prueba", confirmPassword: "clave-prueba" };
    const responses = await Promise.all([reset(request(body)), reset(request(body))]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 400]);
    const hash = prisma.user.findFirst.mock.calls[0][0].where.resetTokenHash;
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: "u", isActive: true, resetTokenHash: hash, resetTokenExp: { gt: expect.any(Date) } },
      data: { passwordHash: "nuevo", resetTokenHash: null, resetTokenExp: null, sessionVersion: { increment: 1 } },
    });
  });

  it("un cambio autenticado invalida también los enlaces pendientes", async () => {
    getSession.mockResolvedValue({ sub: "u", sessionVersion: 2 });
    prisma.user.findUnique.mockResolvedValue({ id: "u", passwordHash: "anterior", isActive: true });
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    expect((await change(request({ current: "anterior", password: "clave-nueva" }))).status).toBe(200);
    expect(prisma.user.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: "u", sessionVersion: 2, passwordHash: "anterior" },
      data: { resetTokenHash: null, resetTokenExp: null, sessionVersion: { increment: 1 } },
    });
  });

  it("verificar una postulación pendiente no crea sesión y comprueba el consumo", async () => {
    prisma.user.findFirst.mockResolvedValue({ id: "u", role: "PROFESSIONAL", professionalProfile: { isApproved: false } });
    prisma.user.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    const res = await verify(request({ token }));
    expect(res.headers.has("set-cookie")).toBe(false);
    expect(await res.json()).toMatchObject({ ok: true, isApproved: false });
    expect((await verify(request({ token }))).status).toBe(400);
    expect(prisma.user.updateMany.mock.calls[0][0].where).toMatchObject({
      id: "u", emailVerified: false, isActive: true, verifyTokenHash: expect.any(String), verifyTokenExp: { gt: expect.any(Date) },
    });
  });
});
