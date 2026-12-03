// src/components/pacientes/FichaPaciente.js
//
// Ficha del paciente: la misma pantalla para admin y para el profesional
// asignado. Lo que cambia es qué datos trae `ficha` (ver src/lib/ficha-paciente.js):
// esta vista solo pinta lo que recibe.

import Link from "next/link";
import { getStatusLabel } from "@/lib/appointments";
import { edadDe } from "@/lib/ficha-paciente";
import { numeroWhatsApp } from "@/lib/whatsapp";
import { etiquetaBloqueo } from "@/lib/scheduling-block";
import { ESTADOS } from "@/lib/casos-policy";

const TZ = "America/Costa_Rica";

const GENERO = {
  femenino: "Femenino",
  masculino: "Masculino",
  no_binario: "No binario",
  otro: "Otro",
};

const PAGO = {
  UNPAID: "Sin pagar",
  PARTIALLY_PAID: "Adelanto pagado",
  PAID: "Pagada",
  REFUNDED: "Reembolsada",
};

const MODALIDAD = { VIRTUAL: "Virtual", OFFICE: "Presencial", HOME: "A domicilio" };

const ESTADO_CASO = {
  [ESTADOS.ABIERTO]: "En curso",
  [ESTADOS.PENDIENTE_VISADO]: "Esperando visado",
  [ESTADOS.CERRADO]: "Cerrado",
};

function fecha(valor, opciones = { day: "numeric", month: "short", year: "numeric" }) {
  if (!valor) return "—";
  return new Date(valor).toLocaleDateString("es-CR", { timeZone: TZ, ...opciones });
}

function fechaHora(valor) {
  if (!valor) return "—";
  return new Date(valor).toLocaleString("es-CR", {
    timeZone: TZ, weekday: "short", day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

const colones = (n) => (n == null ? "—" : `₡${Number(n).toLocaleString("es-CR")}`);

function Dato({ etiqueta, children }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{etiqueta}</dt>
      <dd className="mt-0.5 text-sm text-slate-900">{children || "—"}</dd>
    </div>
  );
}

function Tarjeta({ titulo, children }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="text-lg font-semibold text-slate-900">{titulo}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export default function FichaPaciente({ ficha, volverHref, volverTexto = "← Volver" }) {
  const { paciente: p, citas, casos, vista } = ficha;
  const esAdmin = vista === "admin";
  const edad = edadDe(p.birthDate);
  const wa = esAdmin ? numeroWhatsApp(p.phone) : null;
  const ahora = new Date();
  const proximas = citas.filter((c) => new Date(c.date) >= ahora).reverse();
  const pasadas = citas.filter((c) => new Date(c.date) < ahora);

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6 md:p-10">
      {volverHref ? (
        <Link href={volverHref} className="text-sm text-brand-700 hover:underline">
          {volverTexto}
        </Link>
      ) : null}

      <div>
        <h1 className="text-3xl font-bold text-slate-900">{p.name}</h1>
        <p className="mt-1 text-slate-600">
          Registrado el {fecha(p.createdAt, { day: "numeric", month: "long", year: "numeric" })}
        </p>
      </div>

      {esAdmin && p.schedulingBlockedAt ? (
        <p className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <strong>Agenda en pausa</strong> desde el {fecha(p.schedulingBlockedAt)}:{" "}
          {etiquetaBloqueo(p.schedulingBlockedReason)}.
        </p>
      ) : null}

      {/* Correo y teléfono solo para admin: el profesional no los recibe. */}
      {esAdmin ? (
      <Tarjeta titulo="Contacto">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Dato etiqueta="Correo">
            <a href={`mailto:${p.email}`} className="text-brand-700 hover:underline">{p.email}</a>
          </Dato>
          <Dato etiqueta="Teléfono">
            {p.phone ? (
              <span className="flex flex-wrap items-center gap-3">
                <a href={`tel:${p.phone}`} className="text-brand-700 hover:underline">{p.phone}</a>
                {wa ? (
                  <a
                    href={`https://wa.me/${wa}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-lg bg-green-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-green-700"
                  >
                    WhatsApp
                  </a>
                ) : null}
              </span>
            ) : null}
          </Dato>
        </dl>
      </Tarjeta>
      ) : null}

      <Tarjeta titulo="Lo que anotó al registrarse">
        <dl className="grid gap-4 sm:grid-cols-3">
          <Dato etiqueta="Género">{GENERO[p.gender] || p.gender}</Dato>
          <Dato etiqueta="Fecha de nacimiento">
            {p.birthDate
              ? `${fecha(p.birthDate, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}${
                  edad != null ? ` (${edad} años)` : ""
                }`
              : null}
          </Dato>
          <Dato etiqueta="Cédula">{p.identification}</Dato>
        </dl>
        <div className="mt-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Intereses terapéuticos</p>
          {p.interests ? (
            <p className="mt-1 whitespace-pre-line rounded-xl bg-slate-50 p-3 text-sm text-slate-900">{p.interests}</p>
          ) : (
            <p className="mt-1 text-sm text-slate-500">No escribió nada en este campo.</p>
          )}
        </div>
      </Tarjeta>

      <Tarjeta titulo="Seguro médico">
        {p.hasInsurance ? (
          <dl className="grid gap-4 sm:grid-cols-2">
            <Dato etiqueta="Aseguradora">{p.insuranceName}</Dato>
            <Dato etiqueta="¿Lo usa para pagar?">{p.useInsuranceForPayment ? "Sí" : "No"}</Dato>
          </dl>
        ) : (
          <p className="text-sm text-slate-600">No indicó seguro médico.</p>
        )}
      </Tarjeta>

      <Tarjeta titulo={esAdmin ? "Casos" : "Su caso"}>
        {casos.length === 0 ? (
          <p className="text-sm text-slate-600">Sin caso abierto.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {casos.map((caso) => (
              <li key={caso.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span>
                  {esAdmin ? <strong>{caso.profesional}</strong> : null}
                  {esAdmin ? " · " : ""}desde el {fecha(caso.abiertoAt)}
                  {caso.cerradoAt ? ` · cerrado el ${fecha(caso.cerradoAt)}` : ""}
                </span>
                <span className="flex items-center gap-3">
                  <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-0.5 text-xs font-semibold text-slate-700">
                    {caso.resultado || ESTADO_CASO[caso.estado] || caso.estado}
                  </span>
                  {!esAdmin ? (
                    <Link href={`/panel/profesional/casos/${caso.id}`} className="text-brand-700 hover:underline">
                      Abrir caso
                    </Link>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Tarjeta>

      <Tarjeta titulo={esAdmin ? "Citas" : "Citas con vos"}>
        {citas.length === 0 ? (
          <p className="text-sm text-slate-600">
            Todavía no tiene citas{esAdmin ? "" : " con vos"}. Se registró pero no llegó a agendar.
          </p>
        ) : (
          <div className="space-y-4">
            {[["Próximas", proximas], ["Anteriores", pasadas]].map(([titulo, lista]) =>
              lista.length === 0 ? null : (
                <div key={titulo}>
                  <h3 className="text-sm font-semibold text-slate-700">{titulo}</h3>
                  <ul className="mt-1 divide-y divide-slate-100">
                    {lista.map((cita) => (
                      <li key={cita.id} className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm">
                        <div>
                          <p className="font-medium text-slate-900">{fechaHora(cita.date)}</p>
                          <p className="text-slate-500">
                            {cita.servicio}
                            {cita.modality ? ` · ${MODALIDAD[cita.modality] || cita.modality}` : ""}
                            {esAdmin ? ` · ${cita.profesional}` : ""}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-semibold text-slate-800">{getStatusLabel(cita.status)}</p>
                          <p className="text-slate-500">
                            {PAGO[cita.paymentStatus] || cita.paymentStatus} · {colones(cita.pricePaid)}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )
            )}
          </div>
        )}
      </Tarjeta>

      {esAdmin ? (
        <>
          <Tarjeta titulo="Cuenta">
            <dl className="grid gap-4 sm:grid-cols-3">
              <Dato etiqueta="Correo verificado">{p.emailVerified ? "Sí" : "No"}</Dato>
              <Dato etiqueta="Último ingreso">{p.lastLogin ? fechaHora(p.lastLogin) : "Nunca"}</Dato>
              <Dato etiqueta="Acuerdo de atención">
                {p.acuerdoAceptadoAt ? `Aceptado el ${fecha(p.acuerdoAceptadoAt)}` : "Sin aceptar"}
                {p.acuerdoPendienteDesde ? " · pendiente de releer" : ""}
              </Dato>
            </dl>
          </Tarjeta>

          <Tarjeta titulo="De dónde llegó">
            <dl className="grid gap-4 sm:grid-cols-2">
              <Dato etiqueta="Canal">{p.acquisitionChannel || p.utmSource}</Dato>
              <Dato etiqueta="Campaña">{[p.utmCampaign, p.utmMedium, p.utmTerm].filter(Boolean).join(" · ")}</Dato>
              <Dato etiqueta="Página de entrada">
                {p.landingPath ? <span className="break-all">{p.landingPath}</span> : null}
              </Dato>
              <Dato etiqueta="Sitio anterior">{p.referrer ? <span className="break-all">{p.referrer}</span> : null}</Dato>
            </dl>
          </Tarjeta>

          <Tarjeta titulo="Facturación">
            {p.billingName ? (
              <dl className="grid gap-4 sm:grid-cols-3">
                <Dato etiqueta="A nombre de">{p.billingName}</Dato>
                <Dato etiqueta="Identificación">{p.billingIdNumber}</Dato>
                <Dato etiqueta="Correo de facturas">{p.billingEmail}</Dato>
              </dl>
            ) : (
              <p className="text-sm text-slate-600">Factura a su propio nombre.</p>
            )}
          </Tarjeta>
        </>
      ) : null}
    </div>
  );
}
