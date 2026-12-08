"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ConfirmDialog, Dialog, Tabs } from "@/components/dashboard/interactive";
import { Badge, Card, EmptyState, Field, Stat, Table, Td, Th, btn, inputCls, textareaCls } from "@/components/dashboard/ui";
import { useApi } from "@/components/dashboard/personal/useApi";
import {
  ADJ_DE, KIND_DE, PROFILE_DE, STATE_DE, WARN_DE, dateOf, dayLabel, fmtSec, timeOf,
  type Adjustment, type AttendanceSettings, type BoardRow, type CorrectionRow, type DayRow, type MonthSummary, type SessionRow,
} from "@/features/attendance/types";
import { CorrectionDialog } from "./TimeClockLive";

type Detail = { employeeId: string; days: DayRow[]; month: MonthSummary | null; adjustments: Adjustment[]; sessions: SessionRow[]; corrections: CorrectionRow[];
  events: { action: string; at: string; note: string | null }[] } | null;
type Props = {
  tab: "heute" | "mitarbeiter" | "korrekturen" | "regeln"; day: string; today: string; month: string; location: string;
  board: BoardRow[]; corrections: CorrectionRow[]; employees: { id: string; name: string; locationId: string | null }[];
  locations: { id: string; name: string }[]; profiles: { employeeId: string; profile: string; note: string | null }[];
  settings: AttendanceSettings; detail: Detail; selectedEmployee: string | null; canProfiles: boolean; ownEmployeeId: string | null;
};
const A = (x: string) => `/api/zeiterfassung/${x}`;

/** Attendance administration with real data (attendance.view_all + MFA; decisions attendance.correct). */
export function AttendanceAdminLive(p: Props) {
  const router = useRouter();
  const href = (o: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    const merged = { bereich: p.tab === "heute" ? undefined : p.tab, mitarbeiter: p.selectedEmployee ?? undefined, monat: p.month.slice(0, 7), standort: p.location || undefined, ...o };
    for (const [k, v] of Object.entries(merged)) if (v) u.set(k, v);
    return `/admin/attendance${u.size ? `?${u}` : ""}`;
  };
  const board = p.board.filter((b) => !p.location || b.locationId === p.location);
  const working = board.filter((b) => b.state === "arbeitet"), onBreak = board.filter((b) => b.state === "pause");
  const notIn = board.filter((b) => b.state === "aus" && b.shiftStart && b.workedTodaySec === 0);
  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-5">
        <Stat label="Arbeiten gerade" value={working.length} emphasis />
        <Stat label="In Pause" value={onBreak.length} />
        <Stat label="Nicht eingestempelt" value={notIn.length} hint="mit Schicht heute" />
        <Stat label="Verspätet" value={board.filter((b) => b.late).length} />
        <Stat label="Ausstempeln fehlt" value={board.filter((b) => b.missingCheckout).length} />
      </div>
      <div className="mb-4 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <Tabs label="Bereich" value={p.tab} onChange={(id) => router.push(href({ bereich: id === "heute" ? undefined : id }))} tabs={[
          { id: "heute", label: "Heute" }, { id: "mitarbeiter", label: "Mitarbeiter & Monat" },
          { id: "korrekturen", label: "Korrekturen", count: p.corrections.length || undefined }, { id: "regeln", label: "Regeln" },
        ]} />
        {p.locations.length > 1 && (
          <select aria-label="Standort" className={`${inputCls} xl:w-56`} value={p.location} onChange={(e) => router.push(href({ standort: e.target.value || undefined }))}>
            <option value="">Alle Standorte</option>
            {p.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        )}
      </div>
      {p.tab === "heute" && <TodayTab board={board} href={href} />}
      {p.tab === "mitarbeiter" && <EmployeeTab {...p} href={href} />}
      {p.tab === "korrekturen" && <CorrectionsTab corrections={p.corrections} ownEmployeeId={p.ownEmployeeId} />}
      {p.tab === "regeln" && <RulesTab settings={p.settings} employees={p.employees} profiles={p.profiles} canProfiles={p.canProfiles} />}
    </>
  );
}

function TodayTab({ board, href }: { board: BoardRow[]; href: (o: Record<string, string | undefined>) => string }) {
  const router = useRouter();
  // live board: refresh from the server every 60 s while visible (no background polling, no subscription)
  useEffect(() => {
    const id = window.setInterval(() => { if (!document.hidden && navigator.onLine) router.refresh(); }, 60_000);
    return () => window.clearInterval(id);
  }, [router]);
  return (
    <Card title="Anwesenheit heute" description="Aus der Datenbank (Serverzeit), aktualisiert sich jede Minute, solange die Seite sichtbar ist." padded={false}>
      {board.length === 0 ? <div className="p-5"><EmptyState title="Keine aktiven Mitarbeiter" /></div> : (
        <Table label="Anwesenheit">
          <thead><tr><Th>Mitarbeiter</Th><Th>Status</Th><Th>Seit</Th><Th>Schicht</Th><Th>Ist heute</Th><Th>Hinweise</Th></tr></thead>
          <tbody>
            {board.map((b) => (
              <tr key={b.employeeId}>
                <Td><Link className="font-medium underline-offset-4 hover:underline" href={href({ bereich: "mitarbeiter", mitarbeiter: b.employeeId })}>{b.name}</Link></Td>
                <Td><Badge tone={b.state === "arbeitet" ? "solid" : b.state === "pause" ? "dashed" : "muted"}>{STATE_DE[b.state]}</Badge></Td>
                <Td className="tabular-nums">{b.state === "pause" ? timeOf(b.breakStartedAt) : timeOf(b.sessionStartedAt)}</Td>
                <Td className="tabular-nums">{b.shiftStart ? `ab ${b.shiftStart.slice(0, 5)}` : "frei"}</Td>
                <Td className="tabular-nums">{fmtSec(b.workedTodaySec)}</Td>
                <Td className="text-xs">{[b.late ? "verspätet" : null, b.missingCheckout ? "Ausstempeln fehlt" : null].filter(Boolean).join(" · ") || "–"}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function EmployeeTab(p: Props & { href: (o: Record<string, string | undefined>) => string }) {
  const router = useRouter();
  const { run, busy, toastNode } = useApi();
  const [correct, setCorrect] = useState(false);
  const [booking, setBooking] = useState<{ kind: Adjustment["kind"]; minutes: string; reason: string } | null>(null);
  const [reopen, setReopen] = useState(false);
  const d = p.detail, m = d?.month ?? null;
  const own = !!p.selectedEmployee && p.selectedEmployee === p.ownEmployeeId;
  const monthDone = `${p.month.slice(0, 7)}` < p.today.slice(0, 7);
  return (
    <>
      <div className="mb-4 grid gap-2 sm:grid-cols-[1fr_auto]">
        <select aria-label="Mitarbeiter" className={inputCls} value={p.selectedEmployee ?? ""} onChange={(e) => router.push(p.href({ mitarbeiter: e.target.value || undefined }))}>
          <option value="">Mitarbeiter wählen</option>
          {p.employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
        <input aria-label="Monat" type="month" className={inputCls} value={p.month.slice(0, 7)} max={p.today.slice(0, 7)} onChange={(e) => e.target.value && router.push(p.href({ monat: e.target.value }))} />
      </div>
      {!d || !m ? <Card><EmptyState title="Mitarbeiter auswählen" text="Tage, Zeitkonto, Korrekturen und Monatsabschluss erscheinen hier." /></Card> : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-5">
            <Stat label="Soll" value={fmtSec(m.scheduledSec)} />
            <Stat label="Ist (netto)" value={fmtSec(m.workedSec)} hint={`Pausen ${fmtSec(m.breakSec)}`} />
            <Stat label="Gutschriften" value={fmtSec(m.creditedSec)} hint="Urlaub, Krankheit, Feiertage laut Regeln" />
            <Stat label="Saldo Monat" value={fmtSec(m.balanceSec, true)} hint={`Buchungen ${fmtSec(m.adjustmentsSec, true)}`} emphasis />
            <Stat label="Zeitkonto kumuliert" value={fmtSec(m.cumulativeSec, true)} hint={`Übertrag ${fmtSec(m.carriedInSec, true)} · freigegebene Überstunden ${fmtSec(m.approvedOvertimeSec)}`} />
          </div>
          <Card className="mb-4" title={`Monat ${dayLabel(p.month, { month: "long", year: "numeric" })}`}
            description={m.status === "abgeschlossen" ? `Abgeschlossen am ${m.closedAt ? new Date(m.closedAt).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" }) : ""} – gesperrt für Änderungen.` : "Offen – Korrekturen und Buchungen möglich."}
            action={<div className="flex flex-wrap gap-2">
              <a className={btn("ghost", "sm")} href={`/api/zeiterfassung/export?mitarbeiter=${d.employeeId}&monat=${p.month}`}>CSV (Excel)</a>
              {m.status === "offen" && <button type="button" className={btn("secondary", "sm")} disabled={own} title={own ? "Eigene Zeiten bearbeitet eine andere berechtigte Person" : undefined} onClick={() => setCorrect(true)}>Zeit korrigieren</button>}
              {m.status === "offen" && <button type="button" className={btn("secondary", "sm")} disabled={own} onClick={() => setBooking({ kind: "korrektur", minutes: "", reason: "" })}>Buchung</button>}
              {m.status === "offen" && <button type="button" className={btn("primary", "sm")} disabled={own || !monthDone || !!busy}
                title={!monthDone ? "Erst nach Monatsende möglich" : undefined}
                onClick={() => run(A("monat-abschliessen"), { employeeId: d.employeeId, month: p.month }, "Monat abgeschlossen")}>Monat abschließen</button>}
              {m.status === "abgeschlossen" && <button type="button" className={btn("secondary", "sm")} disabled={own} onClick={() => setReopen(true)}>Wieder öffnen …</button>}
            </div>}>
            {m.warnings.length > 0 && <ul className="mb-3 space-y-1 text-xs">{m.warnings.map((w) => <li key={w} className="rounded-md bg-dash-raised px-3 py-1.5">⚠ {WARN_DE[w] ?? w}</li>)}</ul>}
            <p className="text-xs text-dash-muted">Ein negativer Saldo ist ein Zeitkontostand – keine Schuld und kein Lohnabzug. Bewertung und Vergütung folgen in Schritt 9. Vergütungsrelevante Basis (Ist + Gutschriften): <strong>{fmtSec(m.payableBasisSec)}</strong>.</p>
            {(d.adjustments.length > 0 || d.events.length > 0) && (
              <ul className="mt-3 space-y-1 text-xs">
                {d.adjustments.map((a) => <li key={a.id}>{ADJ_DE[a.kind]}: <strong className="tabular-nums">{fmtSec(a.seconds, true)}</strong> – {a.reason}</li>)}
                {d.events.map((e, i) => <li key={i} className="text-dash-muted">{new Date(e.at).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })} · {e.action === "abgeschlossen" ? "abgeschlossen" : "wieder geöffnet"}{e.note ? ` – ${e.note}` : ""}</li>)}
              </ul>
            )}
          </Card>
          <Card padded={false}>
            <Table label="Tage">
              <thead><tr><Th>Tag</Th><Th>Soll</Th><Th>Zeiten</Th><Th>Pause</Th><Th>Ist</Th><Th>Gutschrift</Th><Th>Abweichung</Th><Th>Hinweise</Th></tr></thead>
              <tbody>
                {d.days.filter((x) => x.scheduledSec || x.grossSec || x.creditedSec).map((x) => {
                  const ss = d.sessions.filter((s) => !s.voided && dateOf(s.start) === x.day);
                  return (
                    <tr key={x.day} className={x.warnings.length ? "bg-dash-raised" : undefined}>
                      <Td className="whitespace-nowrap">{dayLabel(x.day)}</Td>
                      <Td className="tabular-nums">{fmtSec(x.scheduledSec)}</Td>
                      <Td className="whitespace-nowrap text-xs tabular-nums">{ss.length ? ss.map((s) => `${timeOf(s.start)}–${s.end ? timeOf(s.end) : "offen"}${s.corrected || s.source === "korrektur" ? "*" : ""}`).join(", ") : "–"}</Td>
                      <Td className="tabular-nums">{fmtSec(x.breakSec)}</Td>
                      <Td className="tabular-nums">{fmtSec(x.netSec)}</Td>
                      <Td className="tabular-nums">{x.creditedSec ? `${fmtSec(x.creditedSec)} ${x.creditReason ?? ""}` : "–"}</Td>
                      <Td className="tabular-nums">{fmtSec(x.netSec + x.creditedSec - x.scheduledSec, true)}</Td>
                      <Td className="text-xs">{[...(x.lateSec ? [`${Math.floor(x.lateSec / 60)} Min. verspätet`] : []), ...(x.earlySec ? [`${Math.floor(x.earlySec / 60)} Min. früher`] : []), ...x.warnings.map((w) => WARN_DE[w] ?? w)].join(" · ") || "–"}</Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
            <p className="border-t border-dash-border p-3 text-xs text-dash-muted">* korrigiert oder nachgetragen (Original bleibt im Verlauf). Warnungen ändern keine Zeiten und ziehen keine Pausen ab.</p>
          </Card>
          {d.corrections.length > 0 && (
            <Card className="mt-4" title="Korrekturverlauf im Monat" padded={false}>
              <ul className="divide-y divide-dash-border text-sm">
                {d.corrections.map((c) => <li key={c.id} className="px-5 py-2.5">{KIND_DE[c.kind]} · {dayLabel(c.workDate)} · <Badge tone="muted">{c.status}</Badge> <span className="text-xs text-dash-muted">{c.reason}{c.decisionNote ? ` – ${c.decisionNote}` : ""}</span></li>)}
              </ul>
            </Card>
          )}
          <CorrectionDialog open={correct} onClose={() => setCorrect(false)} sessions={d.sessions.filter((s) => !s.voided)} today={p.today} employeeId={d.employeeId} direct />
          <Dialog open={!!booking} onClose={() => setBooking(null)} title="Zeitkonto-Buchung" description="Jede Buchung braucht eine Begründung und wird protokolliert. Keine Geldbeträge."
            footer={<>
              <button type="button" className={btn("ghost")} onClick={() => setBooking(null)}>Abbrechen</button>
              <button type="button" className={btn("primary")} disabled={!booking || !booking.minutes || booking.reason.trim().length < 5 || !!busy} onClick={async () => {
                if (!booking) return;
                const ok = await run(A("buchung"), { employeeId: d.employeeId, month: p.month, kind: booking.kind, minutes: Number(booking.minutes), reason: booking.reason }, "Buchung gespeichert");
                if (ok) setBooking(null);
              }}>Buchen</button>
            </>}>
            {booking && (
              <div className="grid gap-3 text-sm sm:grid-cols-2">
                <Field label="Art" htmlFor="b-kind"><select id="b-kind" className={inputCls} value={booking.kind} onChange={(e) => setBooking({ ...booking, kind: e.target.value as Adjustment["kind"] })}>
                  {(Object.keys(ADJ_DE) as Adjustment["kind"][]).map((k) => <option key={k} value={k}>{ADJ_DE[k]}</option>)}</select></Field>
                <Field label="Minuten" hint={booking.kind === "freizeitausgleich" ? "negativ, z. B. -120" : booking.kind === "ueberstunden_freigabe" ? "positiv; ändert den Saldo nicht" : "+/−"} htmlFor="b-min">
                  <input id="b-min" type="number" className={inputCls} value={booking.minutes} onChange={(e) => setBooking({ ...booking, minutes: e.target.value })} /></Field>
                <div className="sm:col-span-2"><Field label="Begründung (Pflicht)" htmlFor="b-reason"><textarea id="b-reason" rows={2} className={textareaCls} value={booking.reason} onChange={(e) => setBooking({ ...booking, reason: e.target.value })} /></Field></div>
              </div>
            )}
          </Dialog>
          <ConfirmDialog open={reopen} onClose={() => setReopen(false)} requireReason title="Monat wieder öffnen?" description="Nur mit Begründung; der Vorgang wird protokolliert. Danach ist der Monat erneut abzuschließen."
            confirmLabel="Wieder öffnen" onConfirm={(reason) => { setReopen(false); void run(A("monat-oeffnen"), { employeeId: d.employeeId, month: p.month, reason }, "Monat wieder geöffnet"); }} />
        </>
      )}
      {toastNode}
    </>
  );
}

function CorrectionsTab({ corrections, ownEmployeeId }: { corrections: CorrectionRow[]; ownEmployeeId: string | null }) {
  const { run, busy, toastNode } = useApi();
  const [reject, setReject] = useState<string | null>(null);
  return (
    <Card title="Offene Korrekturanträge" description="Genehmigen übernimmt die Zeit als Korrektur – das Original bleibt erhalten. Eigene Anträge entscheidet eine andere berechtigte Person." padded={false}>
      {corrections.length === 0 ? <div className="p-5"><EmptyState title="Keine offenen Anträge" /></div> : (
        <ul className="divide-y divide-dash-border text-sm">
          {corrections.map((c) => (
            <li key={c.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <p className="font-medium">{c.employeeName ?? "Mitarbeiter"} · {KIND_DE[c.kind]} · {dayLabel(c.workDate)}</p>
                <p className="text-xs text-dash-muted">{c.proposedStart || c.proposedEnd ? `Vorschlag: ${timeOf(c.proposedStart)} – ${timeOf(c.proposedEnd)} · ` : ""}{c.reason}</p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button type="button" className={btn("secondary", "sm")} disabled={!!busy || c.employeeId === ownEmployeeId} onClick={() => setReject(c.id)}>Ablehnen</button>
                <button type="button" className={btn("primary", "sm")} disabled={!!busy || c.employeeId === ownEmployeeId} onClick={() => run(A("entscheiden"), { id: c.id, approve: true }, "Korrektur genehmigt")}>Genehmigen</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog open={!!reject} onClose={() => setReject(null)} requireReason title="Antrag ablehnen?" description="Die Begründung sieht der Mitarbeiter." confirmLabel="Ablehnen"
        onConfirm={(note) => { const id = reject!; setReject(null); void run(A("entscheiden"), { id, approve: false, note }, "Antrag abgelehnt"); }} />
      {toastNode}
    </Card>
  );
}

function RulesTab({ settings, employees, profiles, canProfiles }: { settings: AttendanceSettings; employees: { id: string; name: string }[];
  profiles: { employeeId: string; profile: string; note: string | null }[]; canProfiles: boolean }) {
  const { run, busy, toastNode } = useApi();
  const [f, setF] = useState(settings);
  const num = (k: keyof AttendanceSettings, label: string, hint?: string) => (
    <Field label={label} hint={hint} htmlFor={`r-${k}`}><input id={`r-${k}`} type="number" className={inputCls} value={Number(f[k])} onChange={(e) => setF({ ...f, [k]: Number(e.target.value) })} /></Field>
  );
  return (
    <div className="grid gap-4 xl:grid-cols-[1.3fr_1fr]">
      <Card title="Prüfregeln (Minuten)" description="Voreinstellungen nach ArbZG. Änderungen nur nach Rücksprache (Steuerberatung/Arbeitsrecht). Die Regeln erzeugen nur Hinweise – sie ändern nie erfasste Zeiten.">
        <div className="grid gap-3 text-sm sm:grid-cols-2">
          {num("dailyLimitMin", "Tägliche Regelgrenze", "§ 3 S. 1: 480 (8 Std.)")}
          {num("dailyMaxMin", "Höchstgrenze mit Ausgleich", "§ 3 S. 2: 600 – nur mit Ausgleich")}
          {num("averagingWeeks", "Ausgleichszeitraum (Wochen)", "24 Wochen / 6 Monate")}
          {num("breakAfter6hMin", "Pause ab 6 Std.", "§ 4: 30")}
          {num("breakAfter9hMin", "Pause ab 9 Std.", "§ 4: 45")}
          {num("breakMinSegmentMin", "Mindestlänge Pausenabschnitt", "§ 4: 15")}
          {num("maxContinuousMin", "Max. ohne Pause", "§ 4 S. 3: 360")}
          {num("restPeriodMin", "Ruhezeit", "§ 5: 660 (11 Std.)")}
          {num("lateToleranceMin", "Toleranz Verspätung", "Entscheidung Inhaber")}
          {num("earlyToleranceMin", "Toleranz früher Feierabend", "Entscheidung Inhaber")}
          {num("openSessionAlertMin", "Hinweis „Ausstempeln fehlt“ nach", "technische Schwelle")}
          <div className="space-y-2 self-end pb-1">
            <label className="flex items-center gap-2"><input type="checkbox" checked={f.creditPublicHolidays} onChange={(e) => setF({ ...f, creditPublicHolidays: e.target.checked })} /> Feiertage gutschreiben (EFZG § 2)</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={f.creditSalonClosures} onChange={(e) => setF({ ...f, creditSalonClosures: e.target.checked })} /> Betriebsschließungen gutschreiben</label>
          </div>
        </div>
        <button type="button" className={`${btn("primary", "sm")} mt-3`} disabled={!!busy} onClick={() => run(A("einstellungen"), f, "Regeln gespeichert")}>Speichern</button>
      </Card>
      <Card title="Sonderregeln je Mitarbeiter" description="Nur die Regel wird gespeichert, nie der Grund (z. B. keine Gesundheits- oder Schwangerschaftsdaten). Mutterschutz bitte außerhalb des Systems behandeln." padded={false}>
        <ul className="divide-y divide-dash-border text-sm">
          {employees.map((e) => {
            const cur = profiles.find((x) => x.employeeId === e.id)?.profile ?? "standard";
            return (
              <li key={e.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
                <span>{e.name}</span>
                <select aria-label={`Regel ${e.name}`} className={`${inputCls} w-56`} value={cur} disabled={!canProfiles || !!busy}
                  onChange={(ev) => run(A("profil"), { employeeId: e.id, profile: ev.target.value }, "Regel gespeichert")}>
                  {Object.entries(PROFILE_DE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </li>
            );
          })}
        </ul>
      </Card>
      {toastNode}
    </div>
  );
}
