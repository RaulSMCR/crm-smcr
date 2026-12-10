import { describe, expect, it } from "vitest";
import { filtroSiguientesDeLaSerie, mensajeDeCancelacion } from "@/lib/cancelar-serie";

describe("filtroSiguientesDeLaSerie", () => {
  const cita = { id: "a1", patientId: "p1", professionalId: "pro1", date: "2026-12-08T13:00:00.000Z" };

  it("toma las citas vigentes posteriores del mismo paciente con el mismo profesional", () => {
    expect(filtroSiguientesDeLaSerie(cita)).toEqual({
      id: { not: "a1" },
      patientId: "p1",
      professionalId: "pro1",
      status: { in: ["PENDING", "CONFIRMED"] },
      acuerdoId: null,
      date: { gt: new Date("2026-12-08T13:00:00.000Z") },
    });
  });

  it("deja afuera las citas de un acuerdo de atención", () => {
    expect(filtroSiguientesDeLaSerie(cita).acuerdoId).toBeNull();
  });
});

describe("mensajeDeCancelacion", () => {
  it("una cita con correo", () => {
    expect(mensajeDeCancelacion({ canceladas: 1, avisado: true })).toBe("Cita cancelada. El paciente recibe el aviso.");
  });
  it("varias con un solo correo", () => {
    expect(mensajeDeCancelacion({ canceladas: 9, avisado: true })).toBe(
      "Se cancelaron 9 citas. El paciente recibe un solo aviso, por la primera."
    );
  });
  it("varias sin correo", () => {
    expect(mensajeDeCancelacion({ canceladas: 9, avisado: false })).toBe(
      "Se cancelaron 9 citas. No se le envió correo al paciente."
    );
  });
});
