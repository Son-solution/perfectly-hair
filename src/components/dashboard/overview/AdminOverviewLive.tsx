import Link from "next/link";
import { Badge, Card, EmptyState, PageHeader, Stat, btn } from "@/components/dashboard/ui";
import { getAdminLiveData } from "@/features/dashboard/live-overview";
import { getAuthContext } from "@/features/auth/session";
import { salonToday } from "@/features/staff/time";

const STATUS_DE: Record<string, string> = { requested: "Angefragt", confirmed: "Bestätigt", rejected: "Abgelehnt", cancelled: "Storniert", completed: "Abgeschlossen", no_show: "Nicht erschienen" };
const time = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const fmtDay = (d: string, o: Intl.DateTimeFormatOptions = { day: "2-digit", month: "2-digit" }) => new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE", { timeZone: "UTC", ...o });

/**
 * Admin overview with real data (Supabase Auth). Appointment, request, application and leave
 * figures come from the database; attendance and revenue cards follow with Steps 8–9 and are
 * not simulated here.
 */
export async function AdminOverviewLive() {
  const ctx = await getAuthContext();
  const perms = ctx.enabled && ctx.access ? ctx.access.permissions : [];
  const today = salonToday();
  const d = await getAdminLiveData(today);
  const active = d.today.filter((a) => a.status !== "cancelled" && a.status !== "rejected");
  const pendingLeave = d.leave.filter((l) => l.status === "beantragt");
  return (
    <>
      <PageHeader
        eyebrow={fmtDay(today, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
        title="Übersicht"
        description="Der Salon auf einen Blick: heutige Termine, offene Anfragen, Bewerbungen und Abwesenheiten."
        actions={<>
          <Link href="/admin/appointments" className={btn("primary")}>Terminkalender</Link>
          <Link href="/admin/callbacks" className={btn("secondary")}>Terminanfragen</Link>
        </>}
      />
      <div className="grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
        <Stat label="Termine heute" value={active.length} hint={`${active.filter((a) => a.status === "completed").length} abgeschlossen · ohne Stornos`} emphasis />
        <Stat label="Offene Terminanfragen" value={d.requests.length} hint="noch nicht bestätigt" />
        <Stat label="Bestätigt (kommend)" value={d.confirmedUpcoming} hint="ab jetzt" />
        {perms.includes("applications.manage")
          ? <Stat label="Neue Bewerbungen" value={d.applications.length} hint="noch nicht gesichtet" />
          : <Stat label="Abwesenheitsanträge" value={pendingLeave.length} hint="offen" />}
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="Heute im Salon" description={`${active.length} aktive Termine (ohne storniert/abgelehnt)`}
          action={<Link href="/admin/appointments" className={btn("ghost", "sm")}>Alle anzeigen</Link>} padded={false}>
          {active.length === 0 ? <div className="p-5"><EmptyState title="Heute keine Termine" /></div> : (
            <ul className="divide-y divide-dash-border">
              {active.slice(0, 8).map((a) => (
                <li key={a.id} className="flex items-center gap-4 px-5 py-3">
                  <span className="w-12 font-display text-lg tabular-nums">{time.format(new Date(a.startsAt))}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{a.customerName}</p>
                    <p className="truncate text-xs text-dash-muted">{a.services || "–"} · {a.employee ?? "Nicht zugewiesen"}</p>
                  </div>
                  <Badge tone={a.status === "confirmed" ? "solid" : "muted"}>{STATUS_DE[a.status] ?? a.status}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Offene Anfragen" action={<Link href="/admin/callbacks" className={btn("ghost", "sm")}>Bearbeiten</Link>} padded={false}>
          {d.requests.length === 0 ? <div className="p-5"><EmptyState title="Keine offenen Anfragen" /></div> : (
            <ul className="divide-y divide-dash-border">
              {d.requests.slice(0, 6).map((r) => (
                <li key={r.id} className="px-5 py-3">
                  <p className="text-sm font-medium">{r.services || "Anfrage"} · {r.customerName}</p>
                  <p className="text-xs text-dash-muted">{r.preferredDate ? `Wunsch ${fmtDay(r.preferredDate)} ${r.preferredTime ?? ""}` : "ohne Wunschtermin"} · {r.reference}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {perms.includes("applications.manage") && (
          <Card title="Neue Bewerbungen" action={<Link href="/admin/applications" className={btn("ghost", "sm")}>Öffnen</Link>} padded={false}>
            {d.applications.length === 0 ? <div className="p-5"><EmptyState title="Keine neuen Bewerbungen" /></div> : (
              <ul className="divide-y divide-dash-border">
                {d.applications.slice(0, 5).map((a) => (
                  <li key={a.id} className="px-5 py-3">
                    <Link href={`/admin/applications?bewerbung=${a.id}`} className="text-sm font-medium underline-offset-4 hover:underline">{a.name}</Link>
                    <p className="text-xs text-dash-muted">{a.title}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}
        <Card title="Kommende Abwesenheiten" action={<Link href="/admin/leave" className={btn("ghost", "sm")}>Kalender</Link>} padded={false}>
          {d.leave.length === 0 ? <div className="p-5"><EmptyState title="Keine Abwesenheiten geplant" /></div> : (
            <ul className="divide-y divide-dash-border">
              {d.leave.slice(0, 5).map((l) => (
                <li key={l.id} className="flex items-center justify-between gap-3 px-5 py-3">
                  <div><p className="text-sm font-medium">{l.name}</p><p className="text-xs text-dash-muted">{fmtDay(l.from)} – {fmtDay(l.to)}</p></div>
                  <Badge tone={l.status === "genehmigt" ? "solid" : "dashed"}>{l.status === "genehmigt" ? "Genehmigt" : "Beantragt"}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {d.attendance ? (
          <Card title="Anwesenheit jetzt" description="Selbst gestempelt (Serverzeit)" action={<Link href="/admin/attendance" className={btn("ghost", "sm")}>Details</Link>} padded={false}>
            {d.attendance.length === 0 ? <div className="p-5"><EmptyState title="Keine aktiven Mitarbeiter" /></div> : (
              <ul className="divide-y divide-dash-border">
                {d.attendance.slice(0, 8).map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-3 px-5 py-3">
                    <div><p className="text-sm">{a.name}</p><p className="text-xs text-dash-muted">{a.since ? `seit ${time.format(new Date(a.since))}` : a.shiftStart ? `Schicht ab ${a.shiftStart.slice(0, 5)}` : "kein Dienst"}{a.late ? " · verspätet" : ""}{a.missingCheckout ? " · Ausstempeln fehlt" : ""}</p></div>
                    <Badge tone={a.state === "arbeitet" ? "solid" : a.state === "pause" ? "dashed" : "muted"}>{a.state === "arbeitet" ? "Eingestempelt" : a.state === "pause" ? "Pause" : "Nicht eingestempelt"}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ) : (
          <Card title="Umsatz"><p className="text-sm text-dash-muted">Umsatzwerte erst nach Anbindung einer Kasse. Die Lohnvorbereitung finden Sie unter „Lohnvorbereitung“. Es werden keine geschätzten Werte angezeigt.</p></Card>
        )}
      </div>
    </>
  );
}
