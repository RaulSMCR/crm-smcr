import { beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.hoisted(() => vi.fn(async () => ({ data: { id: "mail" } })));
const limite = vi.hoisted(() => ({ limited: false }));
const insert = vi.hoisted(() => vi.fn());

vi.mock("@/lib/resend", () => ({ resend: { emails: { send } } }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: vi.fn(async () => ({ ...limite })) }));
vi.mock("@/lib/google", () => ({ getCalendarClient: vi.fn(() => ({ events: { insert } })) }));
vi.mock("@/lib/prisma", () => ({
  prisma: { professionalProfile: { findUnique: vi.fn(async () => ({ googleCalendarId: null })) } },
}));

import { alertarCitaSinGoogle, esPermisoVencido, fechaCortaCR, filtroCitasSinGoogle } from "@/lib/google-sync-alert";
import { asuntoProfesional, sendAppointmentNotifications, syncGoogleCalendarEvent } from "@/lib/appointments";

const VENCIDO = Object.assign(new Error("invalid_grant"), {
  response: { data: { error: "invalid_grant", error_description: "Token has been expired or revoked." } },
});

// Viernes 4 dic 2026, 12:00 en Costa Rica (UTC-6).
const cita = {
  id: "apt-1", professionalId: "pro-1",
  date: new Date("2026-12-04T18:00:00Z"), endDate: new Date("2026-12-04T18:50:00Z"),
  status: "CONFIRMED", gcalEventId: null, modality: "VIRTUAL",
  patient: { name: "Paciente Nuevo", email: "p@example.invalid" },
  professional: { googleRefreshToken: "tok", user: { name: "Pro", email: "Pro@Example.invalid" } },
  service: { title: "Sesión" },
};

beforeEach(() => {
  send.mockClear();
  insert.mockReset();
  limite.limited = false;
  vi.stubEnv("RESEND_API_KEY", "re_test_local");
  vi.stubEnv("ADMIN_ALERT_EMAIL", "pro@example.invalid");
});

describe("fecha corta para asuntos", () => {
  it("usa la hora de Costa Rica, no la UTC", () => {
    const texto = fechaCortaCR(cita.date);
    expect(texto).toMatch(/4/);
    expect(texto).toMatch(/dic/i);
    expect(texto).toContain("12:00");
  });
});

describe("¿Google retiró el permiso?", () => {
  it("reconoce invalid_grant", () => expect(esPermisoVencido(VENCIDO)).toBe(true));
  it("no confunde otros errores", () => expect(esPermisoVencido(new Error("Rate limit exceeded"))).toBe(false));
});

describe("filtro de citas sin evento", () => {
  it("solo futuras, vigentes, sin evento y fuera de acuerdos", () => {
    const ahora = new Date("2026-12-03T12:00:00Z");
    expect(filtroCitasSinGoogle("pro-1", ahora)).toEqual({
      professionalId: "pro-1",
      status: { in: ["PENDING", "CONFIRMED"] },
      date: { gte: ahora },
      gcalEventId: null,
      acuerdoId: null,
    });
  });
});

describe("aviso de cita sin Google", () => {
  it("nombra al paciente y la fecha en el asunto y manda una sola vez a cada correo", async () => {
    await alertarCitaSinGoogle(cita, VENCIDO);
    expect(send).toHaveBeenCalledTimes(1);
    const [mail] = send.mock.calls[0];
    expect(mail.subject).toContain("Paciente Nuevo");
    expect(mail.subject).toContain("12:00");
    expect(mail.to).toEqual(["pro@example.invalid"]);
    expect(mail.html).toContain("retiró el permiso");
    expect(mail.html).toContain("/panel/profesional/integraciones");
  });

  it("no repite el aviso de la misma cita dentro de la ventana", async () => {
    limite.limited = true;
    await alertarCitaSinGoogle(cita, VENCIDO);
    expect(send).not.toHaveBeenCalled();
  });

  it("no filtra HTML del error al correo", async () => {
    await alertarCitaSinGoogle(cita, new Error("<script>x</script>"));
    expect(send.mock.calls[0][0].html).not.toContain("<script>");
  });

  it("syncGoogleCalendarEvent avisa cuando Google rechaza la cita nueva", async () => {
    insert.mockRejectedValue(VENCIDO);
    await syncGoogleCalendarEvent(cita);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].subject).toMatch(/^⚠ No está en Google Calendar/);
  });

  it("el evento no lleva el correo del paciente en la descripción, pero lo invita", async () => {
    insert.mockResolvedValue({ data: { id: "evt" } });
    await syncGoogleCalendarEvent(cita);
    const { requestBody } = insert.mock.calls[0][0];
    expect(requestBody.description).not.toContain("p@example.invalid");
    expect(requestBody.attendees.map((a) => a.email)).toContain("p@example.invalid");
  });

  it("no avisa por una cita cancelada", async () => {
    await syncGoogleCalendarEvent({ ...cita, status: "CANCELLED_BY_USER" });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("asunto del correo al profesional", () => {
  it("dice qué pasó, con quién y cuándo", () => {
    expect(asuntoProfesional("Cita agendada", cita)).toMatch(/^Cita agendada: Paciente Nuevo — .*12:00$/);
  });

  it("sin datos queda el título solo", () => {
    expect(asuntoProfesional("Actualización de agenda", {})).toBe("Actualización de agenda");
  });

  it("el correo al profesional lleva el asunto nuevo; el del paciente, no", async () => {
    await sendAppointmentNotifications(cita, "Se creó una nueva cita.", null, { titulo: "Cita agendada" });
    const asuntos = Object.fromEntries(send.mock.calls.map(([m]) => [m.to, m.subject]));
    expect(asuntos["Pro@Example.invalid"]).toContain("Paciente Nuevo");
    expect(asuntos["p@example.invalid"]).toBe("Cita agendada");
  });
});
