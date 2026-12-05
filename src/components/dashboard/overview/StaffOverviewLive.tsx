import Link from "next/link";
import { Badge, Card, EmptyState, PageHeader, Stat, btn } from "@/components/dashboard/ui";
import { addDays } from "@/features/appointments/dates";
import { listMyAppointments } from "@/features/appointments/repository";
import { getAuthContext } from "@/features/auth/session";
import { getPlannedDays } from "@/features/staff/repository";
import { TimeClockLive } from "@/components/dashboard/attendance/TimeClockLive";
import { getMyAttendance } from "@/features/attendance/repository";
import { requestNow, salonToday } from "@/features/staff/time";

const time = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const berlinDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" });
const fmtDay = (d: string, o: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "short" }) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE", { timeZone: "UTC", ...o });
const STATUS_DE: Record<string, string> = { requested: "Angefragt", confirmed: "Bestätigt", rejected: "Abgelehnt", cancelled: "Storniert", completed: "Abgeschlossen", no_show: "Nicht erschienen" };

/**
 * Staff overview with real data: only the signed-in employee's own appointments and schedule
 * (RLS). The time clock follows with Step 8 and is not simulated here.
 */
export async function StaffOverviewLive() {
  const ctx = await getAuthContext();
  const access = ctx.enabled ? ctx.access : null;
  const today = salonToday();
  const now = requestNow();
  const canClock = !!access?.employeeId && access.permissions.includes("attendance.track_own");
  const [{ appointments, mayDecide }, plan, clock] = await Promise.all([
    listMyAppointments(today, addDays(today, 90)),
    access?.employeeId ? getPlannedDays(access.employeeId, addDays(today, 1), addDays(today, 14)) : Promise.resolve([]),
    canClock ? getMyAttendance(access!.employeeId!, today) : Promise.resolve(null),
  ]);
  const todays = appointments.filter((a) => a.startsAt && berlinDate.format(new Date(a.startsAt)) === today && a.status !== "cancelled" && a.status !== "rejected");
  const pending = appointments.filter((a) => a.status === "requested");
  const next = appointments.filter((a) => a.status === "confirmed" && a.startsAt && new Date(a.startsAt).getTime() > now)
    .sort((a, b) => a.startsAt!.localeCompare(b.startsAt!))[0] ?? null;
  const shifts = plan.filter((p) => p.shifts.length && !p.salonClosed && !p.absence).slice(0, 4);
  const first = access?.displayName?.split(" ")[0];
  return (
    <>
      <PageHeader eyebrow={fmtDay(today, { weekday: "long", day: "numeric", month: "long" })} title={first ? `Hallo ${first}.` : "Hallo."} description="Dein Tag im Überblick – nur deine eigenen Termine." />
      <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr]">
        <div>
          {clock ? <TimeClockLive {...clock} today={today} employeeId={access!.employeeId!} variant="compact" />
            : <Card title="Zeiterfassung"><p className="text-sm text-dash-muted">Für dein Konto ist keine Zeiterfassung freigeschaltet.</p></Card>}
          <Link href="/staff/attendance" className={btn("ghost", "sm")}>Verlauf & Korrekturanträge →</Link>
        </div>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Stat label="Termine heute" value={todays.length} hint="ohne Stornos" emphasis />
            <Stat label="Offene Anfragen" value={pending.length} hint={mayDecide ? "du kannst entscheiden" : "Salonleitung entscheidet"} />
          </div>
          <Card title="Offene Anfragen für dich" padded={false} action={<Link href="/staff/appointments" className={btn("ghost", "sm")}>Bearbeiten</Link>}>
            {pending.length === 0 ? <div className="p-5"><EmptyState title="Keine offenen Anfragen" /></div> : (
              <ul className="divide-y divide-dash-border">
                {pending.slice(0, 4).map((a) => (
                  <li key={a.id} className="px-5 py-3 text-sm">
                    <p className="font-medium">{a.services.map((x) => x.name).join(", ") || "Anfrage"} · {a.customerName}</p>
                    <p className="text-xs text-dash-muted">{a.startsAt ? `${fmtDay(berlinDate.format(new Date(a.startsAt)), { day: "2-digit", month: "2-digit" })} ${time.format(new Date(a.startsAt))}` : a.preferredDate ? `Wunsch ${fmtDay(a.preferredDate, { day: "2-digit", month: "2-digit" })}` : ""}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title="Nächster Termin">
          {next ? (
            <div>
              <p className="font-display text-4xl tabular-nums">{time.format(new Date(next.startsAt!))}</p>
              <p className="mt-2 text-sm font-medium">{next.services.map((x) => x.name).join(", ")}</p>
              <p className="text-sm text-dash-muted">{next.customerName} · {fmtDay(berlinDate.format(new Date(next.startsAt!)), { day: "2-digit", month: "2-digit" })}</p>
            </div>
          ) : <p className="text-sm text-dash-muted">Kein weiterer Termin.</p>}
        </Card>
        <Card title="Heute" padded={false} action={<Link href="/staff/appointments" className={btn("ghost", "sm")}>Alle</Link>}>
          <ul className="divide-y divide-dash-border">
            {todays.slice(0, 5).map((a) => (
              <li key={a.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                <span className="w-12 tabular-nums">{time.format(new Date(a.startsAt!))}</span>
                <span className="flex-1 truncate">{a.services.map((x) => x.name).join(", ")}</span>
                <Badge tone={a.status === "confirmed" ? "solid" : "muted"}>{STATUS_DE[a.status]}</Badge>
              </li>
            ))}
            {todays.length === 0 && <li className="px-5 py-3 text-sm text-dash-muted">Keine Termine.</li>}
          </ul>
        </Card>
        <Card title="Nächste Schichten" padded={false} action={<Link href="/staff/schedule" className={btn("ghost", "sm")}>Dienstplan</Link>}>
          <ul className="divide-y divide-dash-border">
            {shifts.map((p) => (
              <li key={p.day} className="flex items-center justify-between px-5 py-3 text-sm">
                <span>{fmtDay(p.day)}</span>
                <Badge tone="outline">{p.shifts.map((s) => `${s.starts.slice(0, 5)} – ${s.ends.slice(0, 5)}`).join(", ")}</Badge>
              </li>
            ))}
            {shifts.length === 0 && <li className="px-5 py-3 text-sm text-dash-muted">Kein Dienstplan hinterlegt.</li>}
          </ul>
        </Card>
      </div>
    </>
  );
}
