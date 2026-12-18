import { expect, it, vi } from "vitest";
import { POST } from "@/app/api/upload/insurance-template/route";
import { GET } from "@/app/api/files/route";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendInsuranceProSignAlert } from "@/lib/insurance-mail";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

vi.mock("@/lib/auth", () => ({ getSession: vi.fn(), isPreviewSession: () => false }));
vi.mock("@/lib/insurance-mail", () => ({ sendInsuranceProSignAlert: vi.fn() }));
vi.mock("@/lib/supabase-admin", () => ({ getSupabaseAdmin: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    professionalProfile: { findUnique: async () => ({ isApproved: true, user: {} }) },
    appointment: { findFirst: async () => ({ id: "cita" }) },
    user: { update: async () => ({ name: "Paciente" }) },
    insuranceClaim: { findMany: vi.fn(), updateMany: vi.fn() },
  },
}));

it("no firma referencias de terceros, firmas profesionales ni copias del trámite PALIG", async () => {
  getSession.mockResolvedValue({ role: "USER", sub: "paciente" });
  async function file(path) {
    return GET(new Request("https://crm.invalid/api/files?path=" + encodeURIComponent(path)));
  }
  expect((await file("insurance-patient-forms/otro/patient-form.pdf")).status).toBe(403);
  getSession.mockResolvedValue({ role: "ADMIN" });
  expect((await file("insurance-templates/firmas/pro/firma-1.png")).status).toBe(403);
  expect((await file("insurance-signed-forms/caso/palig/firma.pdf")).status).toBe(403);
  expect(getSupabaseAdmin).not.toHaveBeenCalled();
});

it("solo avanza trámites propios que siguen pendientes al guardar la plantilla", async () => {
  getSession.mockResolvedValue({ role: "PROFESSIONAL", professionalProfileId: "pro" });
  getSupabaseAdmin.mockReturnValue({ storage: { from: () => ({ upload: async () => ({}) }) } });
  prisma.insuranceClaim.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }]);
  prisma.insuranceClaim.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
  sendInsuranceProSignAlert.mockResolvedValue(undefined);
  const form = new FormData();
  form.set("patientId", "paciente");
  form.set("file", new File(["%PDF-1.7"], "file.pdf", { type: "application/pdf" }));
  const response = await POST({ formData: async () => form });
  expect(response.status).toBe(200);
  const where = { patientId: "paciente", professionalId: "pro", status: "AWAITING_TEMPLATE" };
  expect(prisma.insuranceClaim.findMany).toHaveBeenCalledWith({ where });
  for (const [args] of prisma.insuranceClaim.updateMany.mock.calls) expect(args.where).toMatchObject(where);
  expect(sendInsuranceProSignAlert).toHaveBeenCalledTimes(1);
});
