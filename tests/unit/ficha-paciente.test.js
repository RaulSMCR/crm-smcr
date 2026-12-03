import { beforeEach, describe, expect, it, vi } from "vitest";

const findFirst = vi.hoisted(() => vi.fn());
const esSuyo = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: { user: { findFirst } } }));
vi.mock("@/lib/casos", () => ({ esPacienteDelProfesional: esSuyo }));

import { edadDe, leerFichaPaciente } from "@/lib/ficha-paciente";

const fila = {
  id: "u1", name: "Paciente", email: "p@example.invalid", phone: "88880000",
  appointments: [{ id: "a1", date: new Date(), pricePaid: { toString: () => "30000" }, service: { title: "Sesión" }, professional: { user: { name: "Pro" } } }],
  casosComoPaciente: [{ id: "c1", estado: "ABIERTO", professional: { user: { name: "Pro" } } }],
};

beforeEach(() => {
  findFirst.mockReset().mockResolvedValue(fila);
  esSuyo.mockReset();
});

describe("ficha del paciente: quién ve qué", () => {
  it("el profesional no ve a un paciente que no es suyo, y ni se consulta la base", async () => {
    esSuyo.mockResolvedValue(false);
    expect(await leerFichaPaciente("u1", { professionalId: "pro-2" })).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("el profesional ve solo sus citas y su caso, sin atribución ni facturación", async () => {
    esSuyo.mockResolvedValue(true);
    const ficha = await leerFichaPaciente("u1", { professionalId: "pro-1" });
    expect(ficha.vista).toBe("profesional");
    const { select } = findFirst.mock.calls[0][0];
    expect(select.appointments.where).toEqual({ professionalId: "pro-1" });
    expect(select.casosComoPaciente.where).toEqual({ professionalId: "pro-1" });
    for (const campo of ["email", "phone", "utmSource", "landingPath", "billingName", "billingIdNumber", "lastLogin"]) {
      expect(select[campo]).toBeUndefined();
    }
    expect(select.interests).toBe(true);
  });

  it("admin ve todas las citas y los datos de la cuenta", async () => {
    const ficha = await leerFichaPaciente("u1");
    expect(ficha.vista).toBe("admin");
    expect(esSuyo).not.toHaveBeenCalled();
    const { select, where } = findFirst.mock.calls[0][0];
    expect(where).toEqual({ id: "u1", role: "USER" });
    expect(select.appointments.where).toEqual({});
    expect(select.utmSource).toBe(true);
    expect(select.email).toBe(true);
    expect(select.phone).toBe(true);
    expect(select.billingName).toBe(true);
  });

  it("convierte el precio a número para poder pintarlo", async () => {
    const ficha = await leerFichaPaciente("u1");
    expect(ficha.citas[0].pricePaid).toBe(30000);
    expect(ficha.citas[0].profesional).toBe("Pro");
  });

  it("sin id no consulta nada", async () => {
    expect(await leerFichaPaciente("")).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });
});

describe("edad", () => {
  const hoy = new Date("2026-12-03T12:00:00Z");
  it("cuenta años cumplidos", () => expect(edadDe(new Date("1992-06-05T00:00:00Z"), hoy)).toBe(34));
  it("todavía no cumplió este año", () => expect(edadDe(new Date("1992-12-05T00:00:00Z"), hoy)).toBe(33));
  it("sin fecha, null", () => expect(edadDe(null, hoy)).toBeNull());
});
