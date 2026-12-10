"use client";
import { useEffect, useState } from "react";
import { contarSiguientesDeLaSerie } from "@/actions/agenda-actions";
import { formatDayTab } from "@/lib/appointment-slots";

export default function CancelAppointmentModal({ appointment, onCancel, onClose, role = "patient" }) {
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Solo el profesional: cancelar también las siguientes del paciente (sin
  // correo) y decidir si la cita elegida avisa.
  const [serie, setSerie] = useState(null);
  const [incluirSiguientes, setIncluirSiguientes] = useState(false);
  const [avisarPaciente, setAvisarPaciente] = useState(true);

  const hoursUntil = (new Date(appointment.date) - new Date()) / (1000 * 60 * 60);
  // La penalización por aviso tardío es del paciente. Cuando cancela el
  // profesional no se le cobra nada a nadie, y el aviso lo asustaba de gusto.
  const esProfesional = role === "professional";
  const isLateCancel = !esProfesional && hoursUntil < 24;

  useEffect(() => {
    if (!esProfesional) return;
    let vigente = true;
    contarSiguientesDeLaSerie(appointment.id)
      .then((resultado) => vigente && setSerie(resultado))
      .catch(() => vigente && setSerie({ siguientes: 0 }));
    return () => {
      vigente = false;
    };
  }, [esProfesional, appointment.id]);

  async function handleSubmit() {
    if (!reason.trim()) {
      setError("Por favor, indique el motivo de cancelacion.");
      return;
    }
    setLoading(true);
    setError("");
    const result = await onCancel(
      appointment.id,
      reason,
      esProfesional ? { incluirSiguientes, avisarPaciente } : undefined
    );
    if (result?.error) {
      setError(result.error);
      setLoading(false);
      return;
    }
    onClose();
  }

  const siguientes = Number(serie?.siguientes || 0);
  const total = 1 + (incluirSiguientes ? siguientes : 0);

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl p-6 max-w-md w-full space-y-4">
        <h2 className="text-lg font-bold text-slate-800">Cancelar cita</h2>

        {isLateCancel && (
          <div className="rounded-xl border-l-4 border-amber-500 bg-slate-50 p-4 text-sm text-slate-800">
            <p><strong>⚠️ Cancelación con menos de 24 horas de antelación</strong></p>
            <p className="mt-1">Según nuestra política, las cancelaciones con menos de 24 horas
            de anticipación pueden estar sujetas a penalización.</p>
          </div>
        )}

        <div>
          <label className="text-sm font-semibold text-slate-700">
            Motivo de cancelación <span className="text-red-500">*</span>
          </label>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={4}
            placeholder="Describa brevemente el motivo..."
            className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        {esProfesional && (
          <div className="space-y-3 rounded-xl bg-slate-50 p-4 text-sm text-slate-700">
            {siguientes > 0 ? (
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={incluirSiguientes}
                  onChange={(e) => setIncluirSiguientes(e.target.checked)}
                  className="mt-1"
                />
                <span>
                  <strong>Cancelar también las {siguientes} citas siguientes</strong> de este paciente
                  {serie?.ultima ? ` (hasta el ${formatDayTab(new Date(serie.ultima))})` : ""}, con el mismo motivo
                  y sin enviarle correo por cada una.
                </span>
              </label>
            ) : null}
            {serie?.esDeAcuerdo ? (
              <p className="text-xs text-slate-500">
                Esta cita es de un acuerdo de atención: para cortar la serie, terminá el acuerdo.
              </p>
            ) : null}
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={avisarPaciente}
                onChange={(e) => setAvisarPaciente(e.target.checked)}
                className="mt-1"
              />
              <span>Enviar al paciente un correo con el motivo</span>
            </label>
            <p className="text-xs text-slate-500">
              {total > 1 ? `Se cancelan ${total} citas y se quitan de Google Calendar.` : "La cita se quita de Google Calendar."}{" "}
              {avisarPaciente
                ? total > 1
                  ? "El paciente recibe un solo correo, por esta cita."
                  : "El paciente recibe el correo."
                : "El paciente no recibe ningún correo."}
            </p>
          </div>
        )}

        {error && <p className="text-sm text-red-600">{error}</p>}

        <div className="flex gap-3 justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-300 text-sm font-semibold text-slate-800 hover:bg-slate-100"
          >
            Volver
          </button>
          <button
            onClick={handleSubmit}
            disabled={loading}
            className="px-4 py-2 rounded-xl bg-red-600 text-white text-sm font-semibold hover:bg-red-700 disabled:opacity-60"
          >
            {loading ? "Cancelando..." : total > 1 ? `Cancelar ${total} citas` : "Confirmar cancelación"}
          </button>
        </div>
      </div>
    </div>
  );
}
