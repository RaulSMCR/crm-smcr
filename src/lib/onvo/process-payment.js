import { matchTransaction } from "@/lib/onvo/match-payment";
import { normalizeOnvoEvent, paymentIntentDelEvento } from "@/lib/onvo/event";
import { createPaymentInvoice } from "@/lib/onvo/payment-invoice";
import { estimateOnvoFee } from "@/lib/commission-plan";
import { enqueueDelivery } from "@/lib/delivery-jobs";
import { ocuparCupoEnTransaccion } from "@/lib/price-ladder-server";
import { revalidarPreciosPublicos } from "@/lib/revalidar-precios";

const PAYMENT_CONTEXT = {
  appointment: { select: {
    id: true, status: true, paymentStatus: true, isFirstWithProfessional: true,
    date: true, locationName: true, locationAddress: true, locationNotes: true,
    modality: true, pricePaid: true, priceTierId: true,
    service: { select: { id: true, title: true, cabysCode: true, taxId: true, tax: { select: { id: true, rate: true } } } },
  } },
  patient: { select: {
    name: true, email: true, identification: true,
    billingName: true, billingIdType: true, billingIdNumber: true, billingEmail: true,
    hasInsurance: true, useInsuranceForPayment: true, insuranceName: true, insuranceTemplateUrl: true, insuranceTemplateProId: true,
  } },
  professional: { select: { academicDegree: true, user: { select: { name: true, email: true } } } },
};

/** Reintentar solo transacciones abortadas, sin emails ni llamadas externas. */
async function serializable(prisma, operation) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(operation, { isolationLevel: "Serializable", maxWait: 5000, timeout: 10000 });
    } catch (error) {
      if (attempt >= 3 || !["P2034", "P2002"].includes(error?.code)) throw error;
    }
  }
}

/**
 * Si el pago llenó un escalón de la escalera de precios, el precio público
 * cambió. Se revalida después de confirmar, nunca dentro de la transacción, y un
 * fallo acá no puede convertir en error un pago ya registrado.
 */
function revalidarSiCambioElPrecio(result) {
  if (!result?.cambiaPrecio) return result;
  try {
    revalidarPreciosPublicos();
  } catch (error) {
    console.error("No se pudieron revalidar los precios públicos:", error?.message);
  }
  return result;
}

/** Cómo se cerró un pendiente de conciliación (columna `resolution`). */
export const CIERRE = {
  CHECKOUT_POSTERIOR: "CHECKOUT_POSTERIOR",
  VERIFICACION_DIFERIDA: "VERIFICACION_DIFERIDA",
  CONCILIACION_MANUAL: "CONCILIACION_MANUAL",
  /** Corrección de datos hecha fuera de la app (SQL revisado y aprobado). */
  AJUSTE_MANUAL: "AJUSTE_MANUAL",
};

/** El cobro APROBADO que acreditó este payment intent, si existe. */
function acreditadoPorIntent(tx, intentId) {
  return tx.paymentTransaction.findFirst({
    where: { status: "APPROVED", webhookPayload: { path: ["data", "paymentIntentId"], equals: intentId } },
    select: { id: true },
  });
}

function matching(transaction, event) {
  return matchTransaction([{ ...transaction, patientEmail: transaction.patient?.email }], event);
}

async function applyPayment(tx, transaction, event, payload, usdCrcRate, manual = false) {
  const status = event.resultado === "aprobado" ? "APPROVED" : event.resultado === "rechazado" ? "REJECTED" : "LINK_SENT";
  let fees = {};
  if (status === "APPROVED") {
    const fee = estimateOnvoFee(Math.round(Number(transaction.amount) * 100), event.paymentMethod, { usdCrcRate });
    fees = { processingFee: fee.totalCents / 100, processingFeeUsd: fee.fixedUsd, usdCrcRate: fee.usdCrcRate };
  }
  const updated = await tx.paymentTransaction.update({
    where: { id: transaction.id },
    data: {
      status, onvoEventId: event.eventId,
      statusMessage: manual ? "Conciliado manualmente por ADMIN" : `ONVO: ${event.tipo || event.resultado}`,
      paidAt: status === "APPROVED" ? event.paidAt : null,
      webhookPayload: payload,
      ...(status === "APPROVED" ? { taxRate: Number(transaction.appointment?.service?.tax?.rate ?? 4), ...fees } : {}),
    },
  });
  const processed = { ...transaction, ...updated };
  if (status !== "APPROVED") return { kind: "processed", transaction: processed };

  // Un adelanto tardío no puede degradar un saldo ya pagado. Tampoco borra
  // un estado de reembolso de la cita; ese caso necesita revisión operativa.
  // La multa no es pago de la sesión (ver pagadoDeCita): si la marcara PAID, una
  // cita que después se atiende quedaría saldada con la mitad del precio.
  const previous = transaction.appointment.paymentStatus;
  const nextPaymentStatus = ["PAID", "REFUNDED"].includes(previous) || transaction.type === "PENALTY_50"
    ? previous : transaction.type === "DEPOSIT_50" ? "PARTIALLY_PAID" : "PAID";
  await tx.appointment.update({ where: { id: transaction.appointmentId }, data: { paymentStatus: nextPaymentStatus } });
  processed.appointment = { ...transaction.appointment, paymentStatus: nextPaymentStatus };
  const invoice = await createPaymentInvoice(tx, processed);
  await enqueueDelivery(tx, { kind: "PAYMENT_CONFIRMATION", invoiceId: invoice.invoiceId, paymentTransactionId: transaction.id });
  await enqueueDelivery(tx, { kind: "FE_SUBMISSION", invoiceId: invoice.invoiceId });

  // Primera cita de un paciente nuevo reservada en un escalón de la escalera de
  // precios: el pago ocupa su cupo y lo inscribe con ese precio en esta misma
  // transacción. Un reintento de ONVO llega como duplicado, así que fuera de
  // acá la inscripción se perdería.
  const escalera = await ocuparCupoEnTransaccion(tx, {
    id: transaction.appointmentId,
    patientId: transaction.patientId,
    professionalId: transaction.professionalId,
    serviceId: transaction.appointment?.service?.id ?? null,
    pricePaid: transaction.appointment?.pricePaid,
    priceTierId: transaction.appointment?.priceTierId ?? null,
  });

  return { kind: "processed", transaction: processed, nextPaymentStatus, cambiaPrecio: escalera.cambiaPrecio, ...invoice };
}

export async function processOnvoPayment(prisma, event, payload, { usdCrcRate } = {}) {
  const result = await serializable(prisma, async (tx) => {
    const [processed, unmatched] = await Promise.all([
      tx.paymentTransaction.findFirst({ where: { onvoEventId: event.eventId } }),
      tx.unmatchedPayment.findUnique({ where: { onvoEventId: event.eventId } }),
    ]);
    if (processed || unmatched) return { kind: "duplicate" };

    // ONVO avisa cada cobro dos veces: checkout-session.succeeded, que trae el
    // enlace y acredita, y payment-intent.succeeded, que no lo trae. El segundo
    // no se puede emparejar por enlace, pero sí reconocer como el mismo cobro.
    const intentId = paymentIntentDelEvento(payload);
    if (!event.onvoLinkId && intentId) {
      if (await acreditadoPorIntent(tx, intentId)) return { kind: "duplicate" };
    }

    const candidates = event.onvoLinkId ? await tx.paymentTransaction.findMany({
      where: {
        onvoPaymentLinkId: event.onvoLinkId,
        status: { in: event.resultado === "aprobado" ? ["PENDING", "LINK_SENT", "REJECTED"] : ["PENDING", "LINK_SENT"] },
      },
      orderBy: { createdAt: "desc" },
      include: PAYMENT_CONTEXT,
    }) : [];
    const result = matchTransaction(candidates.map((row) => ({ ...row, patientEmail: row.patient?.email })), event);
    if (result.unmatchedReason) {
      const reason = result.unmatchedDetail || result.unmatchedReason;
      const pendiente = await tx.unmatchedPayment.create({ data: {
        onvoEventId: event.eventId,
        onvoLinkId: event.onvoLinkId || null,
        amount: event.amount != null ? Number(event.amount) : null,
        currency: event.currency || null,
        customerEmail: event.customerEmail || null,
        reason, payload,
      } });
      // El aviso sin enlace de un cobro aprobado casi siempre se adelantó al
      // checkout-session que lo acredita. No se alerta todavía: lo decide la
      // verificación diferida (verificarPendienteDiferido).
      const diferido = result.unmatchedReason === "NO_TRANSACTION" && !event.onvoLinkId && Boolean(intentId) &&
        event.resultado === "aprobado" && Boolean(event.tipo?.startsWith("payment-intent."));
      return { kind: "unmatched", reason, reasonCode: result.unmatchedReason, unmatchedId: pendiente?.id ?? null, diferido };
    }
    const applied = await applyPayment(tx, result.match, event, payload, usdCrcRate);
    // Si el aviso sin enlace llegó primero, quedó como pendiente de conciliar:
    // este cobro es el mismo, así que se cierra apuntando a esta transacción.
    if (applied.transaction?.status === "APPROVED" && intentId) {
      await tx.unmatchedPayment.updateMany({
        where: { onvoEventId: `payment-intent.succeeded:${intentId}`, resolvedAt: null },
        data: { resolvedAt: new Date(), resolvedTxId: applied.transaction.id, resolution: CIERRE.CHECKOUT_POSTERIOR },
      });
    }
    return applied;
  });
  return revalidarSiCambioElPrecio(result);
}

/** La selección del administrador no permite reutilizar un cobro o resucitar un reembolso. */
export async function reconcileOnvoPayment(prisma, { unmatchedId, transactionId, usdCrcRate }) {
  const result = await serializable(prisma, async (tx) => {
    const unmatched = await tx.unmatchedPayment.findUnique({ where: { id: unmatchedId } });
    if (!unmatched) return { kind: "not_found" };
    if (unmatched.resolvedAt) {
      return unmatched.resolvedTxId === transactionId ? { kind: "duplicate" } : { kind: "conflict" };
    }
    const transaction = await tx.paymentTransaction.findUnique({ where: { id: transactionId }, include: PAYMENT_CONTEXT });
    if (!transaction) return { kind: "not_found" };
    if (!["PENDING", "LINK_SENT", "REJECTED"].includes(transaction.status)) return { kind: "conflict" };
    const event = normalizeOnvoEvent(unmatched.payload);
    if (event.resultado !== "aprobado" || event.eventId !== unmatched.onvoEventId || event.onvoLinkId !== transaction.onvoPaymentLinkId || matching(transaction, event).unmatchedReason) {
      return { kind: "conflict" };
    }
    const alreadyApplied = await tx.paymentTransaction.findFirst({ where: { onvoEventId: event.eventId } });
    if (alreadyApplied) return { kind: "conflict" };
    const result = await applyPayment(tx, transaction, event, unmatched.payload, usdCrcRate, true);
    await tx.unmatchedPayment.update({
      where: { id: unmatchedId },
      data: { resolvedAt: new Date(), resolvedTxId: transactionId, resolution: CIERRE.CONCILIACION_MANUAL },
    });
    return result;
  });
  return revalidarSiCambioElPrecio(result);
}

/**
 * Verificación diferida de un pendiente sin enlace (la dispara QStash ~5 min
 * después del aviso). Decide en una transacción serializable, así que es segura
 * frente al checkout que llega en el mismo instante y frente a reintentos:
 *
 *   - ya cerrado, o ya alertado → nada que hacer;
 *   - su payment intent quedó acreditado → se cierra en silencio;
 *   - si no → se reclama la alerta (alertedAt). Solo quien la reclama la envía.
 *
 * @returns {Promise<{ kind: "not_found"|"resolved"|"already_alerted"|"closed"|"alert", unmatched?: object, alertedAt?: Date }>}
 */
export async function verificarPendienteDiferido(prisma, unmatchedId) {
  return serializable(prisma, async (tx) => {
    const pendiente = await tx.unmatchedPayment.findUnique({ where: { id: String(unmatchedId || "") } });
    if (!pendiente) return { kind: "not_found" };
    if (pendiente.resolvedAt) return { kind: "resolved" };
    if (pendiente.alertedAt) return { kind: "already_alerted" };

    const intentId = paymentIntentDelEvento(pendiente.payload);
    const acreditado = intentId ? await acreditadoPorIntent(tx, intentId) : null;
    if (acreditado) {
      await tx.unmatchedPayment.update({
        where: { id: pendiente.id },
        data: { resolvedAt: new Date(), resolvedTxId: acreditado.id, resolution: CIERRE.VERIFICACION_DIFERIDA },
      });
      return { kind: "closed" };
    }

    const alertedAt = new Date();
    const { count } = await tx.unmatchedPayment.updateMany({
      where: { id: pendiente.id, alertedAt: null, resolvedAt: null },
      data: { alertedAt },
    });
    return count === 1 ? { kind: "alert", unmatched: pendiente, alertedAt } : { kind: "already_alerted" };
  });
}

/**
 * Reclama la alerta de un pendiente para enviarla en el acto. Devuelve la marca
 * si este llamador la ganó, o null si otro ya avisó o el pendiente se cerró.
 */
export async function reclamarAlerta(prisma, unmatchedId) {
  if (!unmatchedId) return null;
  const alertedAt = new Date();
  const { count } = await prisma.unmatchedPayment.updateMany({
    where: { id: unmatchedId, alertedAt: null, resolvedAt: null },
    data: { alertedAt },
  });
  return count === 1 ? alertedAt : null;
}

/** Si el envío de la alerta falló, se suelta el candado para que un reintento la mande. */
export async function liberarAlerta(prisma, unmatchedId, alertedAt) {
  if (!unmatchedId || !alertedAt) return;
  await prisma.unmatchedPayment.updateMany({ where: { id: unmatchedId, alertedAt }, data: { alertedAt: null } });
}
