import { Badge, Card, DemoBanner, PageHeader } from "@/components/dashboard/ui";
import { addDays, fmtDate, isoWeekday } from "@/features/dashboard/calc";
import { LEAVE_LABEL } from "@/features/dashboard/domain";
import { DEMO, DEMO_STAFF_ID, getEmployee, listLeaveForEmployee } from "@/features/dashboard/repository";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/dashboard/ui";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { getMyStaffData, getOptions, getPlannedDays } from "@/features/staff/repository";
import { salonToday } from "@/features/staff/time";
import { EMPLOYMENT_STATUS_LABEL, LEAVE_STATUS_LABEL, hhmm } from "@/features/staff/types";

/** Real schedule + own profile (Supabase Auth active). */
async function LiveSchedule() {
  const ctx = await getAuthContext();
  const employeeId = ctx.enabled && ctx.access ? ctx.access.employeeId : null;
  const header = <PageHeader eyebrow="Mein Bereich" title="Dienstplan" description="Deine Schichten der nächsten zwei Wochen und deine Angaben." />;
  if (!employeeId) return <>{header}<EmptyState title="Kein Personaldatensatz verknüpft" /></>;
  const today = salonToday();
  const monday = addDays(today, -(isoWeekday(today) - 1));
  const [days, mine, options] = await Promise.all([
    getPlannedDays(employeeId, monday, addDays(monday, 13)), getMyStaffData(employeeId, Number(today.slice(0, 4))), getOptions(),
  ]);
  const e = mine.employee;
  const weeks = [days.slice(0, 7), days.slice(7, 14)];
  return (
    <>
      {header}
      <div className="space-y-4">
        {weeks.map((list, wi) => (
          <Card key={wi} title={wi === 0 ? "Diese Woche" : "Nächste Woche"} padded={false}>
            {list.length === 0 ? <div className="p-5"><EmptyState title="Noch kein Dienstplan hinterlegt" text="Die Salonleitung legt deinen Dienstplan an." /></div> : (
              <ul className="divide-y divide-dash-border">
                {list.map((d) => (
                  <li key={d.day} className={cn("flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-sm", d.day === today && "bg-dash-raised")}>
                    <span className={cn(d.day === today && "font-semibold")}>{fmtDate(d.day, { weekday: "long", day: "numeric", month: "short" })}{d.day === today && " · heute"}</span>
                    <span className="flex flex-wrap justify-end gap-2">
                      {d.absence ? <Badge tone="dashed">{d.absence}{d.absenceStatus === "beantragt" ? ` (${LEAVE_STATUS_LABEL.beantragt})` : ""}</Badge>
                        : d.salonClosed ? <Badge tone="muted">Salon geschlossen</Badge>
                        : d.shifts.length ? <>{d.shifts.map((s, i) => <Badge key={i} tone="solid">{hhmm(s.starts)} – {hhmm(s.ends)}{!d.breaks.length && s.breakMinutes ? ` · Pause ${s.breakMinutes} Min.` : ""}</Badge>)}{d.breaks.map((b, i) => <Badge key={`b${i}`} tone="outline">{`Pause ${b.starts} – ${b.ends}`}</Badge>)}</>
                        : <Badge tone="muted">Frei</Badge>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ))}
        {e && (
          <Card title="Meine Angaben" description="Änderungen bitte über die Salonleitung.">
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <dt className="text-dash-muted">Name</dt><dd>{e.firstName} {e.lastName}</dd>
              <dt className="text-dash-muted">Position</dt><dd>{e.position ?? "–"}</dd>
              <dt className="text-dash-muted">Beschäftigung</dt><dd>{options.employmentTypes.find((t) => t.key === e.employmentType)?.label ?? "–"} · {EMPLOYMENT_STATUS_LABEL[e.status]}</dd>
              <dt className="text-dash-muted">Wochenstunden laut Vertrag</dt><dd>{e.contractHoursWeek !== null ? `${e.contractHoursWeek.toLocaleString("de-DE")} h` : "–"}</dd>
              <dt className="text-dash-muted">Eintritt</dt><dd>{e.employmentStart ? fmtDate(e.employmentStart) : "–"}</dd>
              <dt className="text-dash-muted">Leistungen</dt><dd>{mine.serviceNames.length ? mine.serviceNames.join(", ") : "–"}</dd>
            </dl>
          </Card>
        )}
      </div>
    </>
  );
}

export default async function StaffSchedulePage() {
  if (authEnabled()) return <LiveSchedule />;
  const me = (await getEmployee(DEMO_STAFF_ID))!;
  const leave = (await listLeaveForEmployee(me.id)).filter((l) => l.status === "genehmigt" && l.to >= DEMO.today);
  const monday = addDays(DEMO.today, -(isoWeekday(DEMO.today) - 1));
  const weeks = [0, 1].map((w) => Array.from({ length: 7 }, (_, i) => addDays(monday, w * 7 + i)));
  return (
    <>
      <PageHeader eyebrow="Mein Bereich" title="Dienstplan" description="Deine Schichten der nächsten zwei Wochen." />
      <DemoBanner />
      <div className="space-y-4">
        {weeks.map((days, wi) => (
          <Card key={wi} title={wi === 0 ? "Diese Woche" : "Nächste Woche"} padded={false}>
            <ul className="divide-y divide-dash-border">
              {days.map((d) => {
                const s = me.schedule[String(isoWeekday(d))];
                const off = leave.find((l) => d >= l.from && d <= l.to);
                return (
                  <li key={d} className={cn("flex items-center justify-between gap-3 px-5 py-3.5 text-sm", d === DEMO.today && "bg-dash-raised")}>
                    <span className={cn(d === DEMO.today && "font-semibold")}>
                      {fmtDate(d, { weekday: "long", day: "numeric", month: "short" })}{d === DEMO.today && " · heute"}
                    </span>
                    {off ? <Badge tone="dashed">{LEAVE_LABEL[off.type]}</Badge>
                      : s ? <Badge tone="solid">{s.start} – {s.end} · Pause {s.breakMin} Min.</Badge>
                      : <Badge tone="muted">Frei</Badge>}
                  </li>
                );
              })}
            </ul>
          </Card>
        ))}
        <Card title="Anstehender Urlaub">
          {leave.length === 0 ? <p className="text-sm text-dash-muted">Kein genehmigter Urlaub geplant.</p> : (
            <ul className="space-y-2 text-sm">
              {leave.map((l) => <li key={l.id}>{LEAVE_LABEL[l.type]} · {fmtDate(l.from)} – {fmtDate(l.to)}</li>)}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
