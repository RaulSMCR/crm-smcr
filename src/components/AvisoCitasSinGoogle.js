// src/components/AvisoCitasSinGoogle.js
//
// Franja roja mientras haya citas por venir que no llegaron a Google Calendar.
// Sin esta franja, el panel decía «Conectado» aunque Google ya hubiera retirado
// el permiso (ver src/lib/google-sync-alert.js).

import Link from "next/link";
import { contarCitasSinGoogle } from "@/lib/google-sync-alert";

export default async function AvisoCitasSinGoogle({ professionalId, conBoton = true }) {
  const cantidad = await contarCitasSinGoogle(professionalId);
  if (cantidad === 0) return null;

  const texto = cantidad === 1
    ? "Hay 1 cita agendada que no está en Google Calendar y no tiene enlace de Meet."
    : `Hay ${cantidad} citas agendadas que no están en Google Calendar y no tienen enlace de Meet.`;

  return (
    <div role="alert" className="mb-6 rounded-2xl border border-red-300 bg-red-50 p-5 text-red-900">
      <h2 className="text-lg font-semibold">Google Calendar no está recibiendo las citas</h2>
      <p className="mt-1 text-sm">
        {texto} Lo más probable es que Google haya retirado el permiso. Al reconectarlo, las citas
        que faltan se publican solas y el paciente recibe la invitación con el enlace.
      </p>
      {conBoton ? (
        <Link
          href="/panel/profesional/integraciones"
          className="mt-3 inline-flex items-center rounded-xl bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800"
        >
          Reconectar Google Calendar
        </Link>
      ) : null}
    </div>
  );
}
