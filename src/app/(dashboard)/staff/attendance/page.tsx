import { TimeClock } from "@/components/dashboard/staff/TimeClock";
import { DemoBanner, PageHeader } from "@/components/dashboard/ui";
import { addDays, effective, isoWeekday, monthTotals, scheduledMinutes, workedMinutes } from "@/features/dashboard/calc";
import { DEMO, DEMO_STAFF_ID, getEmployee, listAttendanceForEmployee } from "@/features/dashboard/repository";

import { TimeClockLive } from "@/components/dashboard/attendance/TimeClockLive";
import { Card, EmptyState } from "@/components/dashboard/ui";
import { getMyAttendance } from "@/features/attendance/repository";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { salonToday } from "@/features/staff/time";

const HEADER = { eyebrow: "Mein Bereich", title: "Zeiterfassung", description: "Stemple Arbeitsbeginn, Pausen und Feierabend – es zählt die Serverzeit. Änderungen nur über einen Korrekturantrag; die Originalzeiten bleiben erhalten." };

/** Real attendance (Supabase Auth): only the signed-in employee's own records. */
async function LiveAttendance() {
  const ctx = await getAuthContext();
  const access = ctx.enabled ? ctx.access : null;
  if (!access?.employeeId || !access.permissions.includes("attendance.track_own")) {
    return (<><PageHeader {...HEADER} /><Card><EmptyState title="Keine Zeiterfassung" text="Für dein Konto ist keine Zeiterfassung freigeschaltet." /></Card></>);
  }
  const today = salonToday();
  const data = await getMyAttendance(access.employeeId, today);
  return (<><PageHeader {...HEADER} /><TimeClockLive {...data} today={today} employeeId={access.employeeId} /></>);
}

export default async function StaffAttendancePage() {
  if (authEnabled()) return <LiveAttendance />;
  const me = (await getEmployee(DEMO_STAFF_ID))!;
  const records = await listAttendanceForEmployee(me.id);
  const monday = addDays(DEMO.today, -(isoWeekday(DEMO.today) - 1));
  const week = records.filter((r) => r.date >= monday && r.date < DEMO.today).reduce((s, r) => s + (workedMinutes(effective(r)) ?? 0), 0);
  return (
    <>
      <PageHeader
        eyebrow="Mein Bereich"
        title="Zeiterfassung"
        description="Stemple Arbeitsbeginn, Pausen und Feierabend. Abgeschlossene Tage kannst du nicht selbst ändern – beantrage eine Korrektur."
      />
      <DemoBanner>Demo-Zeiterfassung: Stempelungen werden nur in dieser Ansicht simuliert und nicht gespeichert.</DemoBanner>
      <TimeClock
        today={DEMO.today}
        now={DEMO.now}
        todayRecord={records.find((r) => r.date === DEMO.today) ?? null}
        history={records}
        weekWorked={week}
        monthWorked={monthTotals(me, records, DEMO.today.slice(0, 7), DEMO.today).worked}
        scheduledToday={scheduledMinutes(me, DEMO.today)}
        shiftLabel={me.schedule[String(isoWeekday(DEMO.today))] ? `${me.schedule[String(isoWeekday(DEMO.today))]!.start}–${me.schedule[String(isoWeekday(DEMO.today))]!.end}` : null}
      />
    </>
  );
}
