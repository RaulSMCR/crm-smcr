"use client";

// Pagos ya facturados que no tienen formulario PALIG (el paciente entregó el
// suyo después de pagar). Se genera sobre la misma factura, con su fecha de
// pago, sin emitir otra ni pedir el comprobante; después aparece en «Firmar y
// enviar». Lo usan el piloto de Raúl (/panel/palig y su versión de celular) y
// los profesionales (/pro/seguros), cada uno con su endpoint.

import { useState } from "react";
import { useRouter } from "next/navigation";

const money = (n) => `₡${Number(n).toLocaleString("es-CR")}`;
const date = (value) => new Date(value).toLocaleDateString("es-CR", { timeZone: "America/Costa_Rica" });

function enviar(endpoint, factura) {
  // /api/palig recibe un formulario; la ruta de profesionales, JSON.
  if (endpoint === "/api/palig") {
    const fd = new FormData();
    fd.set("invoiceId", factura.id);
    return fetch(endpoint, { method: "POST", body: fd });
  }
  return fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoiceId: factura.id }) });
}

export default function PagosSinFormulario({ facturas, endpoint, faltaPlantilla = "Falta la plantilla del paciente." }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState("");
  const [aviso, setAviso] = useState(null);
  if (!facturas.length && !aviso?.ok) return null;

  async function generar(factura) {
    if (busyId) return;
    setBusyId(factura.id); setAviso(null);
    try {
      const response = await enviar(endpoint, factura);
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.message || "No se pudo generar el formulario.");
      setAviso({ ok: true, text: `Formulario de ${factura.patientName} generado: fírmelo y envíelo en «Firmar y enviar».` });
      router.refresh();
    } catch (e) {
      setAviso({ ok: false, id: factura.id, text: e.message || "Se perdió la conexión. Actualice para comprobar si el formulario ya se generó." });
    } finally { setBusyId(""); }
  }

  return <section className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
    <h3 className="font-semibold text-amber-900">Pagos sin formulario</h3>
    {facturas.length > 0 && <>
      <p className="text-sm text-amber-900">Ya están facturados, pero todavía no tienen formulario PALIG (por ejemplo, el paciente entregó el suyo después de pagar). Se genera sobre la misma factura, con su fecha de pago: no se emite otra ni hace falta el comprobante.</p>
      <ul className="space-y-2">
        {facturas.map((f) => <li key={f.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white p-3 text-sm">
          <span><strong>{f.patientName}</strong> · Factura {f.invoiceNumber} · {money(f.total)} · pagada el {date(f.paymentDate)}</span>
          {f.templateReady
            ? <button type="button" className="rounded-xl bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={Boolean(busyId)} onClick={() => generar(f)}>
                {busyId === f.id ? "Generando…" : "Generar formulario"}
              </button>
            : <span className="text-amber-800">{faltaPlantilla}</span>}
          {aviso && !aviso.ok && aviso.id === f.id && <p role="alert" className="w-full text-red-700">{aviso.text}</p>}
        </li>)}
      </ul>
    </>}
    {aviso?.ok && <p role="status" className="text-sm text-green-700">{aviso.text}</p>}
  </section>;
}
