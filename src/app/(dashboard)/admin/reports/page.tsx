import { ReportsBoard } from "@/components/dashboard/admin/ReportsBoard";
import { ReportsLive } from "@/components/dashboard/reports/ReportsLive";
import { Card, DemoBanner, EmptyState, PageHeader } from "@/components/dashboard/ui";
import { REPORT_KINDS, shapeReport, type ReportKind } from "@/features/admin/report-shape";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { can } from "@/features/dashboard/permissions";
import { DEMO, listAppointments, listAttendance, listCommissionRules, listEmployees } from "@/features/dashboard/repository";
import { salonToday } from "@/features/staff/time";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const HEADER = { eyebrow: "Auswertung", title: "Berichte & Statistiken", description: "Termine, Leistungen, Kunden, Arbeitszeit, Abwesenheiten, Bewerbungen und Lohnvorbereitung – aus den echten Daten, mit Export als CSV, Excel oder PDF." };

/** Connected reports: generated on demand from the database (no mock values, nothing stored). */
async function LiveReports() {
  const ctx = await getAuthContext();
  const perms = (ctx.enabled ? ctx.access?.permissions : null) ?? [];
  if (!perms.includes("reports.view")) {
    return (<><PageHeader {...HEADER} /><Card><EmptyState title="Kein Zugriff" text="Berichte sind mit der Berechtigung „Berichte und Statistiken sehen“ verfügbar." /></Card></>);
  }
  const kinds = REPORT_KINDS.filter((k) => (perms as string[]).includes(k.perm)).map((k) => k.id) as ReportKind[];
  const today = salonToday();
  const initial = { kind: kinds[0], from: `${today.slice(0, 7)}-01`, to: today, location: "", employee: "" };
  const sb = await createSupabaseServerClient();
  const [rep, loc, emp] = await Promise.all([
    sb.rpc("admin_report", { p_kind: initial.kind, p_from: initial.from, p_to: initial.to }),
    sb.from("locations").select("id, name").eq("is_active", true).order("is_default", { ascending: false }),
    sb.from("employees").select("id, first_name, last_name").is("archived_at", null).order("last_name"),
  ]);
  if (rep.error) throw new Error("Der Bericht konnte nicht geladen werden.");
  return (
    <>
      <PageHeader {...HEADER} />
      <ReportsLive kinds={kinds} initial={initial} initialReport={shapeReport(initial.kind, rep.data as Record<string, unknown>)} today={today}
        locations={((loc.data ?? []) as { id: string; name: string }[])}
        employees={((emp.data ?? []) as { id: string; first_name: string; last_name: string }[]).map((e) => ({ id: e.id, name: `${e.first_name} ${e.last_name}` }))} />
    </>
  );
}

export default async function ReportsPage() {
  if (authEnabled()) return <LiveReports />;
  const [appointments, attendance, employees, rules] = await Promise.all([listAppointments(), listAttendance(), listEmployees(), listCommissionRules()]);
  return (
    <>
      <PageHeader {...HEADER} />
      <DemoBanner>Alle Zahlen beruhen auf fiktiven Demo-Daten. Geschätzte Terminwerte sind kein Umsatz.</DemoBanner>
      <ReportsBoard appointments={appointments} attendance={attendance} employees={employees} rules={rules} today={DEMO.today} canCommission={can("super_admin", "commission.manage")} />
    </>
  );
}
