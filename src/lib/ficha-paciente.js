// src/lib/ficha-paciente.js
//
// La ficha del paciente: lo que dejó anotado al registrarse y su recorrido de
// citas. La ven dos personas con alcances distintos:
//
//   • Admin: todo. Datos de la cuenta, facturación, de dónde llegó, todas sus
//     citas y todos sus profesionales.
//   • Profesional: solo si el paciente es suyo (cita o caso con él, ver
//     wherePacientesDelProfesional). Ve lo que el paciente escribió, pero solo
//     sus propias citas y su propio caso. Correo, teléfono, atribución
//     publicitaria y facturación quedan del lado de la administración.
//
// No trae notas clínicas: esas viven en el caso y tienen su propio candado.

import { prisma } from "@/lib/prisma";
import { esPacienteDelProfesional } from "@/lib/casos";

const MAX_CITAS = 60;

const DATOS_BASE = {
  id: true,
  name: true,
  identification: true,
  birthDate: true,
  gender: true,
  interests: true,
  hasInsurance: true,
  insuranceName: true,
  useInsuranceForPayment: true,
  createdAt: true,
};

// Correo y teléfono son solo de la administración (Raúl, 2026-12-03): el
// profesional no contacta al paciente por fuera de la plataforma.
const DATOS_ADMIN = {
  email: true,
  phone: true,
  emailVerified: true,
  isActive: true,
  lastLogin: true,
  acquisitionChannel: true,
  utmSource: true,
  utmMedium: true,
  utmCampaign: true,
  utmTerm: true,
  referrer: true,
  landingPath: true,
  billingName: true,
  billingIdType: true,
  billingIdNumber: true,
  billingEmail: true,
  schedulingBlockedAt: true,
  schedulingBlockedReason: true,
  acuerdoAceptadoAt: true,
  acuerdoPendienteDesde: true,
};

/**
 * @param {string} patientId
 * @param {{ professionalId?: string|null }} alcance Sin professionalId, vista de admin.
 * @returns {Promise<null | object>} null si no existe o el profesional no puede verlo.
 */
export async function leerFichaPaciente(patientId, { professionalId = null } = {}) {
  const pid = String(patientId || "");
  if (!pid) return null;

  const esAdmin = !professionalId;
  if (!esAdmin && !(await esPacienteDelProfesional(pid, professionalId))) return null;

  const soloSuyas = esAdmin ? {} : { professionalId: String(professionalId) };

  const paciente = await prisma.user.findFirst({
    where: { id: pid, role: "USER" },
    select: {
      ...DATOS_BASE,
      ...(esAdmin ? DATOS_ADMIN : {}),
      appointments: {
        where: soloSuyas,
        orderBy: { date: "desc" },
        take: MAX_CITAS,
        select: {
          id: true,
          date: true,
          status: true,
          paymentStatus: true,
          pricePaid: true,
          modality: true,
          locationName: true,
          service: { select: { title: true } },
          professional: { select: { user: { select: { name: true } } } },
        },
      },
      casosComoPaciente: {
        where: soloSuyas,
        orderBy: { abiertoAt: "desc" },
        select: {
          id: true,
          estado: true,
          resultado: true,
          abiertoAt: true,
          cerradoAt: true,
          professional: { select: { user: { select: { name: true } } } },
        },
      },
    },
  });
  if (!paciente) return null;

  const { appointments, casosComoPaciente, ...datos } = paciente;
  return {
    vista: esAdmin ? "admin" : "profesional",
    paciente: datos,
    citas: appointments.map((cita) => ({
      ...cita,
      pricePaid: cita.pricePaid == null ? null : Number(cita.pricePaid),
      profesional: cita.professional?.user?.name || "—",
      servicio: cita.service?.title || "—",
    })),
    casos: casosComoPaciente.map((caso) => ({
      ...caso,
      profesional: caso.professional?.user?.name || "—",
    })),
  };
}

/** Edad en años cumplidos a la fecha, o null. La fecha de nacimiento se guarda a medianoche UTC. */
export function edadDe(birthDate, hoy = new Date()) {
  if (!birthDate) return null;
  const nac = new Date(birthDate);
  if (Number.isNaN(nac.getTime())) return null;
  let edad = hoy.getUTCFullYear() - nac.getUTCFullYear();
  const antesDelCumple =
    hoy.getUTCMonth() < nac.getUTCMonth() ||
    (hoy.getUTCMonth() === nac.getUTCMonth() && hoy.getUTCDate() < nac.getUTCDate());
  if (antesDelCumple) edad -= 1;
  return edad >= 0 ? edad : null;
}
