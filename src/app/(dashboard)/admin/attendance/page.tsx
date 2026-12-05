import { AttendanceManager } from "@/components/dashboard/admin/AttendanceManager";
import { DemoBanner, PageHeader } from "@/components/dashboard/ui";
import { DEMO, listAttendance, listEmployees } from "@/features/dashboard/repository";

import { AttendanceAdminLive } from "@/components/dashboard/attendance/AttendanceAdminLive";
import { Card, EmptyState } from "@/components/dashboard/ui";
import { getAdminAttendance } from "@/features/attendance/repository";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { salonToday } from "@/features/staff/time";

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const HEADER = { eyebrow: "Betrieb", title: "Zeiterfassung", description: "Mitarbeiter stempeln selbst (Serverzeit). Hier prüfen Sie Anwesenheit, Korrekturen, Zeitkonten und Hinweise zum Arbeitszeitgesetz – jede Änderung mit Begründung, Originale bleiben erhalten." };

/** Real attendance (Supabase Auth): ?bereich=heute|mitarbeiter|korrekturen|regeln, ?mitarbeiter=, ?monat=YYYY-MM, ?standort=. */
async function LiveAttendance({ searchParams }: { searchParams: SP }) {
  const ctx = await getAuthContext();
  const access = ctx.enabled ? ctx.access : null;
  const perms = access?.permissions ?? [];
  if (!perms.includes("attendance.view_all")) {
    return (<><PageHeader {...HEADER} /><Card><EmptyState title="Kein Zugriff" text="Die Zeiterfassung aller Mitarbeiter ist nur mit der Berechtigung „Alle Zeiterfassungen sehen“ sichtbar." /></Card></>);
  }
  const sp = await searchParams;
  const today = salonToday();
  const t = one(sp.bereich);
  const tab = t === "mitarbeiter" || t === "korrekturen" || t === "regeln" ? t : "heute";
  const m = one(sp.monat);
  const month = /^\d{4}-\d{2}$/.test(m) && m <= today.slice(0, 7) ? `${m}-01` : `${today.slice(0, 7)}-01`;
  const emp = one(sp.mitarbeiter);
  const employeeId = /^[0-9a-f-]{36}$/.test(emp) ? emp : null;
  const loc = one(sp.standort);
  const data = await getAdminAttendance(today, employeeId, month);
  return (
    <>
      <PageHeader {...HEADER} />
      <AttendanceAdminLive tab={tab} day={today} today={today} month={month} location={/^[0-9a-f-]{36}$/.test(loc) ? loc : ""} board={data.board}
        corrections={data.corrections} employees={data.employees} locations={data.locations} profiles={data.profiles} settings={data.settings}
        detail={data.detail} selectedEmployee={employeeId} canProfiles={perms.includes("employees.manage")} ownEmployeeId={access?.employeeId ?? null} />
    </>
  );
}

export default async function AdminAttendancePage({ searchParams }: { searchParams: SP }) {
  if (authEnabled()) return <LiveAttendance searchParams={searchParams} />;
  const [records, employees] = await Promise.all([listAttendance(), listEmployees()]);
  return (
    <>
      <PageHeader
        eyebrow="Betrieb"
        title="Zeiterfassung"
        description="Mitarbeiter stempeln selbst ein und aus. Hier prüfen und korrigieren Sie Einträge – jede Korrektur braucht eine Begründung und bleibt mit Original im Verlauf erhalten."
      />
      <DemoBanner />
      <AttendanceManager initial={records} employees={employees} today={DEMO.today} actor={DEMO.admin} />
    </>
  );
}
