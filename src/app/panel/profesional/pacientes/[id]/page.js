// src/app/panel/profesional/pacientes/[id]/page.js — ficha del paciente (profesional).
//
// Solo abre si el paciente es del profesional (cita o caso con él). Si no, 404:
// no se confirma siquiera que la persona exista.
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { requireProfessionalProfileId } from "@/lib/auth-guards";
import { leerFichaPaciente } from "@/lib/ficha-paciente";
import FichaPaciente from "@/components/pacientes/FichaPaciente";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ficha del paciente", robots: { index: false } };

export default async function ProfesionalFichaPacientePage({ params }) {
  const session = await getSession();
  if (!session) redirect("/ingresar");
  if (session.role !== "PROFESSIONAL") redirect("/");

  const professionalId = await requireProfessionalProfileId();
  // Next 16: params es una promesa.
  const { id } = await params;
  const ficha = await leerFichaPaciente(id, { professionalId });
  if (!ficha) notFound();

  return <FichaPaciente ficha={ficha} volverHref="/panel/profesional/casos" volverTexto="← Casos" />;
}
