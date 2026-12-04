// Qué pasó con la plata y la factura al completar una sesión, en palabras.
//
// Completar dispara cosas que el profesional no ve: el enlace de ONVO del saldo
// al paciente y, cuando el paciente paga, la factura electrónica (sale en la
// misma transacción que acredita el pago, ver lib/onvo/process-payment). Sin
// este resumen la pantalla decía «Sesión completada» y nada más, y no había
// forma de saber si el cobro había salido ni si la factura existía.

const ESTADO_FE = {
  ACCEPTED: "aceptada por Hacienda",
  REJECTED: "rechazada por Hacienda",
};

function colones(monto) {
  const numero = Number(monto);
  if (!Number.isFinite(numero) || numero <= 0) return "";
  return `₡${numero.toLocaleString("es-CR")}`;
}

/** «Factura 0230 (aceptada por Hacienda)», o «en trámite» si no tiene veredicto. */
export function describirFactura(factura) {
  const estado = ESTADO_FE[factura?.feStatus] || "en trámite ante Hacienda";
  return `Factura ${factura?.invoiceNumber} (${estado})`;
}

/**
 * @param {{ envio?: {estado?: string, amount?: number}|null, paymentStatus?: string, facturas?: Array<{invoiceNumber: string, feStatus?: string}> }} datos
 * @returns {{ texto: string, tipo: "success"|"info"|"error" }} tipo = el de useToast().
 */
export function resumenDeCierre({ envio = null, paymentStatus = "", facturas = [] } = {}) {
  const lista = (facturas || []).filter((factura) => factura?.invoiceNumber);
  const conFacturas = lista.length ? ` ${lista.map(describirFactura).join(" · ")}.` : "";

  if (paymentStatus === "PAID" || envio?.estado === "PAGADA") {
    if (!lista.length) {
      return {
        texto: "Sesión completada y pagada, pero no aparece su factura. Avisá a la administración.",
        tipo: "error",
      };
    }
    return { texto: `Sesión completada y pagada.${conFacturas}`, tipo: "success" };
  }

  if (envio?.estado === "ENLACE_ENVIADO") {
    const monto = colones(envio.amount);
    return {
      texto:
        `Sesión completada. Se envió al paciente el enlace de ONVO por el saldo${monto ? ` (${monto})` : ""}; ` +
        `la factura se emite sola en cuanto pague.${conFacturas}`,
      tipo: "success",
    };
  }

  if (envio?.estado === "FUERA_DE_ONVO") {
    return {
      texto: `Sesión completada. Se cobra fuera de ONVO: registrá el pago para que salga la factura.${conFacturas}`,
      tipo: "info",
    };
  }

  if (envio?.estado === "NADA_POR_COBRAR") {
    return { texto: `Sesión completada. No queda saldo por cobrar.${conFacturas}`, tipo: "success" };
  }

  return {
    texto:
      "Sesión completada, pero no se pudo enviar el cobro del saldo. Usá «Cobrar» para reenviarlo; " +
      "la administración ya recibió el aviso.",
    tipo: "error",
  };
}

/**
 * Marca persistente de la tarjeta de una cita completada: qué falta o qué
 * factura la respalda. null si la cita no está completada.
 */
export function marcaDeCobro(cita) {
  if (cita?.status !== "COMPLETED") return null;
  const facturas = (cita.invoices || []).filter((factura) => factura?.invoiceNumber);
  if (cita.paymentStatus === "PAID") {
    if (!facturas.length) return { texto: "Pagada sin factura", tipo: "error" };
    return { texto: facturas.map(describirFactura).join(" · "), tipo: "success" };
  }
  return { texto: "Esperando el pago del saldo", tipo: "warning" };
}
