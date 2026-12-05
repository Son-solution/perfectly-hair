import { PayrollBoard } from "@/components/dashboard/admin/PayrollBoard";
import { DemoBanner, PageHeader } from "@/components/dashboard/ui";
import { DEMO, listAttendance, listEmployees, listPayrollAdjustments, listPayrollProfiles } from "@/features/dashboard/repository";

import { PayrollAdminLive } from "@/components/dashboard/payroll/PayrollAdminLive";
import { Card, EmptyState } from "@/components/dashboard/ui";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { getPayrollDetail, getPayrollMonth } from "@/features/payroll/repository";
import { salonToday } from "@/features/staff/time";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const HEADER = { eyebrow: "Betrieb · vertraulich", title: "Lohnvorbereitung", description: "Vorläufiges Bruttoentgelt aus abgeschlossenen Arbeitszeitkonten – Abrechnungsvorbereitung zur Prüfung durch die Lohnbuchhaltung. Keine Lohnabrechnung." };
const UUID = /^[0-9a-f-]{36}$/;

/** Real payroll preparation (Supabase Auth): ?monat=YYYY-MM, ?mitarbeiter=, ?standort=, ?bereich=einstellungen. */
async function LivePayroll({ searchParams }: { searchParams: SP }) {
  const ctx = await getAuthContext();
  const access = ctx.enabled ? ctx.access : null;
  const perms = access?.permissions ?? [];
  if (!perms.includes("payroll.view")) {
    return (<><PageHeader {...HEADER} /><Card><EmptyState title="Kein Zugriff" text="Die Lohnvorbereitung ist vertraulich und nur mit der Berechtigung „Lohnvorbereitung sehen“ sichtbar." /></Card></>);
  }
  const sp = await searchParams;
  const today = salonToday();
  const m = one(sp.monat);
  const prev = new Date(`${today.slice(0, 7)}-01T12:00:00Z`); prev.setUTCMonth(prev.getUTCMonth() - 1);
  const month = /^\d{4}-\d{2}$/.test(m) && m <= today.slice(0, 7) ? `${m}-01` : prev.toISOString().slice(0, 10);
  const emp = one(sp.mitarbeiter), loc = one(sp.standort);
  const selected = UUID.test(emp) ? emp : null;
  const [data, detail, mw] = await Promise.all([
    getPayrollMonth(month), selected ? getPayrollDetail(selected, month) : Promise.resolve(null),
    createSupabaseServerClient().then((sb) => sb.from("minimum_wage_rates").select("*").order("valid_from", { ascending: false })),
  ]);
  return (
    <>
      <PageHeader {...HEADER} />
      <PayrollAdminLive tab={one(sp.bereich) === "einstellungen" ? "einstellungen" : "monat"} month={month} today={today} location={UUID.test(loc) ? loc : ""}
        employees={data.employees} records={data.records} accountClosed={data.accountClosed} locations={data.locations} settings={data.settings}
        detail={detail} selected={selected} isOwner={access?.role === "super_admin"} canCommission={perms.includes("commission.manage")}
        ownEmployeeId={access?.employeeId ?? null} userId={ctx.enabled ? ctx.userId ?? "" : ""}
        minimumWage={((mw.data ?? []) as Record<string, unknown>[]).map((x) => ({ validFrom: x.valid_from as string, hourlyCents: Number(x.hourly_cents), note: x.source_note as string }))} />
    </>
  );
}

/** Sensitive: later visible only to roles with "payroll.view" (server check + RLS). */
export default async function AdminPayrollPage({ searchParams }: { searchParams: SP }) {
  if (authEnabled()) return <LivePayroll searchParams={searchParams} />;
  const [employees, profiles, attendance, adjustments] = await Promise.all([listEmployees(), listPayrollProfiles(), listAttendance(), listPayrollAdjustments()]);
  return (
    <>
      <PageHeader eyebrow="Betrieb · vertraulich" title="Lohnvorbereitung" description="Monatliche Vorbereitung der Vergütung auf Basis erfasster Stunden – zur Weitergabe an Steuerberatung oder Lohnbüro." />
      <DemoBanner />
      <PayrollBoard employees={employees} profiles={profiles} attendance={attendance} initialAdjustments={adjustments} today={DEMO.today} actor={DEMO.admin} />
    </>
  );
}
