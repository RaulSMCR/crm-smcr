// src/app/panel/admin/pacientes/[id]/page.js — ficha completa del paciente (admin).
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/actions/auth-actions";
import { leerFichaPaciente } from "@/lib/ficha-paciente";
import FichaPaciente from "@/components/pacientes/FichaPaciente";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ficha del paciente", robots: { index: false } };

export default async function AdminFichaPacientePage({ params }) {
  const session = await getSession();
  if (!session) redirect("/ingresar");
  if (session.role !== "ADMIN") redirect("/panel");

  // Next 16: params es una promesa.
  const { id } = await params;
  const ficha = await leerFichaPaciente(id);
  if (!ficha) notFound();

  return (
    <div className="min-h-screen bg-appbg">
      <FichaPaciente ficha={ficha} volverHref="/panel/admin/pacientes" volverTexto="← Todos los pacientes" />
    </div>
  );
}
