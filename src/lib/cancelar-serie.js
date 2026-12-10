// src/lib/cancelar-serie.js
//
// Qué citas caen cuando el profesional cancela «esta y las siguientes».
//
// Las series que arma el modal de agenda no quedan enlazadas entre sí (solo la
// primera lleva `parentAppointmentId`), así que «la serie» se define por lo que
// el profesional ve: las citas futuras y todavía vigentes del mismo paciente
// con él. Cuando un paciente avisa que se toma un tiempo y vuelve después, eso
// es exactamente lo que hay que liberar.
//
// Las citas de un acuerdo de atención quedan afuera: la tarea diaria del
// acuerdo las volvería a generar. Un acuerdo se corta terminándolo.

export const ESTADOS_CANCELABLES = ["PENDING", "CONFIRMED"];

/** Lo que dice el aviso después de cancelar: cuántas cayeron y si hubo correo. */
export function mensajeDeCancelacion({ canceladas = 1, avisado = true } = {}) {
  const cuantas = Number(canceladas) > 1 ? `Se cancelaron ${canceladas} citas.` : "Cita cancelada.";
  const correo = avisado
    ? Number(canceladas) > 1
      ? "El paciente recibe un solo aviso, por la primera."
      : "El paciente recibe el aviso."
    : "No se le envió correo al paciente.";
  return `${cuantas} ${correo}`;
}

/**
 * `where` de Prisma para las citas posteriores a `cita` que caen con ella.
 * @param {{ id: string, patientId: string, professionalId: string, date: Date|string }} cita
 */
export function filtroSiguientesDeLaSerie(cita) {
  return {
    id: { not: cita.id },
    patientId: cita.patientId,
    professionalId: cita.professionalId,
    status: { in: ESTADOS_CANCELABLES },
    acuerdoId: null,
    date: { gt: new Date(cita.date) },
  };
}
