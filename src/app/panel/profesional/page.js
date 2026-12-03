import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSession, professionalProfileWhere } from "@/lib/auth";
import AvisoCitasSinGoogle from "@/components/AvisoCitasSinGoogle";

export const dynamic = "force-dynamic";

function formatDateTime(d) {
  try {
    return new Intl.DateTimeFormat("es-CR", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(d);
  } catch {
    return String(d);
  }
}

function getDayRange(baseDate) {
  const start = new Date(baseDate);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
}

export default async function ProfesionalDashboardPage() {
  const session = await getSession();

  if (!session?.sub) redirect("/ingresar");
  if (session.role !== "PROFESSIONAL") redirect("/");

  const profile = await prisma.professionalProfile.findUnique({
    where: professionalProfileWhere(session),
    include: {
      user: true,
      serviceAssignments: {
        include: { service: true },
      },
      _count: {
        select: { posts: true, appointments: true },
      },
      appointments: {
        where: {
          status: { in: ["PENDING", "CONFIRMED"] },
        },
        orderBy: { date: "asc" },
        include: {
          patient: { select: { name: true } },
          service: { select: { title: true } },
        },
        take: 20,
      },
      posts: {
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, title: true, status: true, createdAt: true },
      },
    },
  });

  if (!profile) redirect("/espera-aprobacion");

  // Lugares presenciales sin dirección. Guardar uno así ya no se puede, pero los
  // que se crearon antes de esa validación siguen ahí, y el paciente los recibe
  // al agendar como un rótulo sin destino: "Consultorio Moravia" y nada más.
  const presencialesSinDireccion = await prisma.practiceLocation.count({
    where: { professionalId: profile.id, isActive: true, modality: "OFFICE", address: null },
  });

  const assignedServices = (profile.serviceAssignments || [])
    .map((sa) => sa.service)
    .filter(Boolean);
  const activeAssignedServices = assignedServices.filter((s) => s.isActive);

  const now = new Date();
  const todayRange = getDayRange(now);
  const todayAppointments = (profile.appointments || []).filter(
    (a) => a.date >= todayRange.start && a.date < todayRange.end
  );

  const nextAppointments = (profile.appointments || []).filter((a) => a.date >= todayRange.end);
  const nextDayReference = nextAppointments[0]?.date || null;
  const nextDayRange = nextDayReference ? getDayRange(nextDayReference) : null;
  const nextDayAppointments = nextDayRange
    ? nextAppointments.filter((a) => a.date >= nextDayRange.start && a.date < nextDayRange.end)
    : [];

  const agendaTitle = todayAppointments.length > 0 ? "Citas de hoy" : "Próxima jornada";
  const agendaItems = todayAppointments.length > 0 ? todayAppointments : nextDayAppointments;

  // Datos sin los que el perfil no opera del todo. Aparecen como aviso en la
  // portada del panel porque esperar a que alguien los busque no funcionó: el
  // campo puede existir en el formulario y aun así nadie lo encuentra.
  const datosFaltantes = [
    !profile.user?.identification && {
      etiqueta: "su cédula o identificación",
      porque: "es con lo que se redacta su contrato de prestación de servicios",
    },
    !profile.academicDegree && {
      etiqueta: "su título profesional",
      porque: "con él aparece su nombre ante los pacientes y en el detalle de cada factura",
    },
    !profile.iban && {
      etiqueta: "su cuenta IBAN",
      porque: "es la cuenta a la que se le transfieren sus honorarios",
    },
    !profile.domicilio && {
      etiqueta: "su domicilio",
      porque: "el contrato lo necesita para individualizarlo como Parte",
    },
    presencialesSinDireccion > 0 && {
      etiqueta:
        presencialesSinDireccion === 1
          ? "la dirección de un lugar de atención presencial"
          : `la dirección de ${presencialesSinDireccion} lugares de atención presencial`,
      porque: "el paciente la recibe al agendar y en cada recordatorio",
    },
    !profile.licenseNumber && {
      etiqueta: "su número de colegiatura",
      porque: "es lo que respalda su credencial en su ficha pública",
    },
    !profile.user?.image && {
      etiqueta: "una foto de perfil",
      porque: "su ficha pública se ve incompleta sin ella",
    },
  ].filter(Boolean);

  return (
    <div className="p-8 max-w-6xl mx-auto space-y-8">
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl font-bold text-slate-800">Panel Profesional</h1>
        <p className="text-slate-500">
          Bienvenida, <span className="font-medium text-slate-700">{profile.user?.name || "Profesional"}</span>. Seguimos avanzando en el cuidado de los pacientes.
        </p>
      </div>

      <AvisoCitasSinGoogle professionalId={profile.id} />

      {datosFaltantes.length > 0 ? (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5">
          <h2 className="text-lg font-semibold text-amber-900">Falta completar su perfil</h2>
          <ul className="mt-2 space-y-1 text-sm text-amber-900">
            {datosFaltantes.map((dato) => (
              <li key={dato.etiqueta}>
                <b>{dato.etiqueta}</b> — {dato.porque}.
              </li>
            ))}
          </ul>
          <Link
            href="/panel/profesional/perfil"
            className="mt-3 inline-flex items-center rounded-xl bg-amber-900 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-800"
          >
            Completar ahora
          </Link>
        </div>
      ) : null}

      {profile.slug === "raul-olmedo" && <Link href="/panel/palig" className="block rounded-2xl border border-blue-200 bg-blue-50 p-5 font-semibold text-blue-800">Registrar SINPE y generar factura + PALIG</Link>}

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-800">{agendaTitle}</h2>
            <p className="text-sm text-slate-500">
              {todayAppointments.length > 0
                ? "Citas pendientes o confirmadas para hoy."
                : "No hay más citas para hoy; aquí se presenta la siguiente jornada para continuar la atención."}
            </p>
          </div>
          <Link
            href="/panel/profesional/citas"
            className="text-sm inline-flex items-center rounded-xl border border-slate-200 px-4 py-2 hover:bg-slate-50"
          >
            Ver agenda completa
          </Link>
        </div>

        <div className="divide-y divide-slate-100">
          {agendaItems.length === 0 ? (
            <div className="px-6 py-5 text-slate-500">No hay citas programadas.</div>
          ) : (
            agendaItems.map((a) => (
              <div key={a.id} className="px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <div className="font-medium text-slate-800">
                    {a.service?.title || "Servicio"} · {a.patient?.name || "Paciente"}
                  </div>
                  <div className="text-sm text-slate-500">{formatDateTime(a.date)}</div>
                </div>
                <span className="inline-flex items-center rounded-full bg-slate-50 px-3 py-1 text-slate-700 text-xs font-semibold border border-slate-200">
                  {a.status}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <div className="text-sm text-slate-500">Servicios asignados</div>
          <div className="mt-1 text-3xl font-bold text-slate-800">{assignedServices.length}</div>
          <div className="mt-2 text-xs text-slate-500">Activos: {activeAssignedServices.length}</div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <div className="text-sm text-slate-500">Citas (total)</div>
          <div className="mt-1 text-3xl font-bold text-slate-800">{profile._count?.appointments ?? 0}</div>
          <div className="mt-2 text-xs text-slate-500">Próximas: {profile.appointments?.length ?? 0}</div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <div className="text-sm text-slate-500">Publicaciones</div>
          <div className="mt-1 text-3xl font-bold text-slate-800">{profile._count?.posts ?? 0}</div>
          <div className="mt-2">
            <Link
              href="/panel/profesional/editar-articulo/new"
              className="text-sm inline-flex items-center rounded-xl border border-slate-200 px-3 py-1 hover:bg-slate-50"
            >
              Crear artículo
            </Link>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-800">Perfil y servicios</h2>
            <p className="text-sm text-slate-500">Actualice sus datos, solicite vinculación y mantenga precios propuestos para sostener una atención segura.</p>
          </div>
          <Link href="/panel/profesional/perfil" className="text-sm inline-flex items-center rounded-xl bg-slate-900 px-4 py-2 text-white hover:bg-slate-800">
            Actualizar perfil
          </Link>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-slate-800">Mis artículos</h2>
          <Link href="/panel/profesional/editar-articulo/new" className="text-sm inline-flex items-center rounded-xl border border-slate-200 px-4 py-2 hover:bg-slate-50">
            Nuevo artículo
          </Link>
        </div>
        <div className="divide-y divide-slate-100">
          {(profile.posts || []).length === 0 ? (
            <div className="px-6 py-5 text-slate-500">Aún no se registran artículos publicados.</div>
          ) : (
            profile.posts.map((post) => (
              <div key={post.id} className="px-6 py-4 flex items-center justify-between gap-3">
                <div>
                  <div className="font-medium text-slate-800">{post.title}</div>
                  <div className="text-xs text-slate-500">{new Date(post.createdAt).toLocaleDateString("es-CR")} · {post.status === "PUBLISHED" ? "Publicado" : "Pendiente de aprobación"}</div>
                </div>
                <Link href={`/panel/profesional/editar-articulo/${post.id}`} className="text-sm text-blue-700 hover:underline">
                  Editar
                </Link>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Link href="/panel/profesional/casos" className="text-sm inline-flex items-center rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 font-medium text-blue-700 hover:bg-blue-100">
          Casos
        </Link>
        <Link href="/panel/profesional/carruseles" className="text-sm inline-flex items-center rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 font-medium text-blue-700 hover:bg-blue-100">
          Carruseles
        </Link>
        <Link href="/panel/profesional/horarios" className="text-sm inline-flex items-center rounded-xl border border-slate-200 px-4 py-2 hover:bg-slate-50">
          Gestionar horarios
        </Link>
        <Link href="/panel/profesional/tarifas" className="text-sm inline-flex items-center rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 font-medium text-blue-700 hover:bg-blue-100">
          Lugares y tarifas
        </Link>
        <Link href="/panel/profesional/integraciones" className="text-sm inline-flex items-center rounded-xl border border-slate-200 px-4 py-2 hover:bg-slate-50">
          Calendario e integraciones
        </Link>
        <Link href="/panel/profesional/firmas" className="text-sm inline-flex items-center rounded-xl border border-slate-200 px-4 py-2 hover:bg-slate-50">
          Mis firmas
        </Link>
        <Link href="/pro/seguros" className="text-sm inline-flex items-center rounded-xl border border-slate-200 px-4 py-2 hover:bg-slate-50">
          Seguros PALIG
        </Link>
        <Link href="/pro/ayuda" className="text-sm inline-flex items-center rounded-xl border border-slate-200 px-4 py-2 hover:bg-slate-50">
          Guía de la app
        </Link>
        <Link href="/panel/profesional/contabilidad" className="text-sm inline-flex items-center rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 font-medium text-blue-700 hover:bg-blue-100">
          Contabilidad
        </Link>
      </div>
    </div>
  );
}


