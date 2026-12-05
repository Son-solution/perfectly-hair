"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/dashboard/interactive";
import { Badge, Card, EmptyState, Field, Stat, Table, Td, Th, btn, inputCls, textareaCls } from "@/components/dashboard/ui";
import { useApi } from "@/components/dashboard/personal/useApi";
import {
  CORR_STATUS_DE, KIND_DE, STATE_DE, WARN_DE, berlinToIso, dateOf, dayLabel, fmtSec, timeOf,
  type AttendanceState, type CorrectionKind, type CorrectionRow, type DayRow, type MonthSummary, type SessionRow,
} from "@/features/attendance/types";
import { cn } from "@/lib/utils";

/** Online state — stamping requires a live server response (no offline queue by design). */
function useOnline() {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  return online;
}

/** Display clock aligned to the SERVER time of the last response (the browser clock may be wrong). */
function useServerClock(serverNow: string) {
  const [clock, setClock] = useState<{ at: number; offset: number } | null>(null);
  useEffect(() => {
    const offset = new Date(serverNow).getTime() - Date.now();
    const tick = () => setClock({ at: Date.now(), offset });
    const first = window.setTimeout(tick, 0);
    const id = window.setInterval(tick, 1000);
    return () => { window.clearTimeout(first); window.clearInterval(id); };
  }, [serverNow]);
  return clock ? clock.at + clock.offset : new Date(serverNow).getTime();
}

const hms = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

export function TimeClockLive({ state, today, days, month, sessions, corrections, employeeId, variant = "full" }: {
  state: AttendanceState; today: string; days: DayRow[]; month: MonthSummary | null; sessions: SessionRow[]; corrections: CorrectionRow[];
  employeeId: string; variant?: "full" | "compact";
}) {
  const router = useRouter();
  const { run, busy, toastNode } = useApi();
  const online = useOnline();
  const now = useServerClock(state.serverNow);
  const [confirmOut, setConfirmOut] = useState(false);
  const [request, setRequest] = useState(false);
  const todayRow = days.find((d) => d.day === today) ?? null;
  const loadedAt = new Date(state.serverNow).getTime();
  // server value at load + running work since then (display only)
  const runningSec = state.state === "arbeitet" ? Math.max(0, (now - loadedAt) / 1000) : 0;
  const netToday = (todayRow?.netSec ?? 0) + runningSec;
  const sinceStart = state.sessionStartedAt ? (now - new Date(state.sessionStartedAt).getTime()) / 1000 : 0;
  const breakRunning = state.breakStartedAt ? (now - new Date(state.breakStartedAt).getTime()) / 1000 : 0;
  const todaySessions = sessions.filter((x) => !x.voided && dateOf(x.start) === today);
  const weekDays = useMemo(() => {
    const d = new Date(`${today}T12:00:00Z`); const wd = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - wd);
    const monday = d.toISOString().slice(0, 10);
    return days.filter((x) => x.day >= monday && x.day <= today);
  }, [days, today]);
  const weekNet = weekDays.reduce((s, d) => s + d.netSec, 0) + runningSec;
  const weekPlan = weekDays.reduce((s, d) => s + d.scheduledSec, 0);
  const stamp = async (action: string, msg: string) => { if (await run("/api/zeiterfassung/stempeln", { action }, msg)) router.refresh(); };

  return (
    <>
      <Card className="mb-4" padded={false}>
        <div className="flex flex-col items-center px-5 py-8 text-center md:py-10">
          <Badge tone={state.state === "arbeitet" ? "solid" : state.state === "pause" ? "dashed" : "muted"}>
            <span className={cn("h-1.5 w-1.5 rounded-full", state.state === "arbeitet" ? "animate-pulse bg-dash-invert" : "bg-current")} />
            {STATE_DE[state.state]}
          </Badge>
          <p className="mt-5 font-display text-6xl tabular-nums md:text-7xl" aria-live="off">{hms(netToday)}</p>
          <p className="mt-1 text-xs text-dash-muted">
            Arbeitszeit heute · {dayLabel(today, { weekday: "long", day: "numeric", month: "long" })}
            {todayRow?.shiftStart ? ` · Schicht ${todayRow.shiftStart.slice(0, 5)}–${todayRow.shiftEnd?.slice(0, 5)}` : " · heute kein Dienst geplant"}
          </p>
          {state.sessionStartedAt && (
            <p className="mt-3 text-sm">Seit {timeOf(state.sessionStartedAt)} Uhr: <strong className="tabular-nums">{hms(sinceStart)}</strong>
              {state.state === "pause" && <> · Pause läuft: <strong className="tabular-nums">{hms(breakRunning)}</strong></>}</p>
          )}
          {!online && <p role="alert" className="mt-3 rounded-md border border-dash-strong px-3 py-1.5 text-xs font-medium">Keine Verbindung – Stempeln ist nur online möglich (keine Offline-Speicherung).</p>}
          <div className="mt-8 grid w-full max-w-md grid-cols-2 gap-3">
            <button type="button" className={cn(btn("primary"), "h-14 text-base")} disabled={state.state !== "aus" || !online || !!busy}
              onClick={() => stamp("kommen", "Arbeitsbeginn erfasst (Serverzeit)")}>Arbeitsbeginn</button>
            <button type="button" className={cn(btn("secondary"), "h-14 text-base")} disabled={state.state === "aus" || !online || !!busy}
              onClick={() => stamp(state.state === "pause" ? "pause_ende" : "pause_start", state.state === "pause" ? "Pause beendet" : "Pause begonnen")}>
              {state.state === "pause" ? "Pause beenden" : "Pause beginnen"}
            </button>
            <button type="button" className={cn(btn("danger"), "col-span-2 h-14 text-base")} disabled={state.state !== "arbeitet" || !online || !!busy}
              onClick={() => setConfirmOut(true)}>Feierabend</button>
          </div>
          {state.state === "pause" && <p className="mt-3 text-xs text-dash-muted">Bitte zuerst die Pause beenden, dann Feierabend stempeln.</p>}
          <p className="mt-3 text-[0.6875rem] text-dash-muted">Es zählt ausschließlich die Serverzeit. Die Anzeige läuft nur zur Orientierung mit.</p>
        </div>
        <dl className="grid grid-cols-2 border-t border-dash-border text-center sm:grid-cols-4">
          <div className="border-b border-r border-dash-border px-3 py-4 sm:border-b-0"><dt className="text-[0.6875rem] text-dash-muted">Erster Beginn</dt><dd className="mt-1 font-display text-xl tabular-nums">{timeOf(todayRow?.firstIn ?? null)}</dd></div>
          <div className="border-b border-dash-border px-3 py-4 sm:border-b-0 sm:border-r"><dt className="text-[0.6875rem] text-dash-muted">Pause gesamt</dt><dd className="mt-1 font-display text-xl tabular-nums">{fmtSec((todayRow?.breakSec ?? 0) + (state.state === "pause" ? Math.max(0, (now - loadedAt) / 1000) : 0))}</dd></div>
          <div className="border-r border-dash-border px-3 py-4"><dt className="text-[0.6875rem] text-dash-muted">Ist heute</dt><dd className="mt-1 font-display text-xl tabular-nums">{fmtSec(netToday)}</dd></div>
          <div className="px-3 py-4"><dt className="text-[0.6875rem] text-dash-muted">Soll heute</dt><dd className="mt-1 font-display text-xl tabular-nums">{fmtSec(todayRow?.scheduledSec ?? 0)}</dd>
            <dd className="text-[0.6875rem] tabular-nums text-dash-muted">{fmtSec(netToday + (todayRow?.creditedSec ?? 0) - (todayRow?.scheduledSec ?? 0), true)}</dd></div>
        </dl>
      </Card>

      <Dialog open={confirmOut} onClose={() => setConfirmOut(false)} title="Feierabend stempeln?" description={`Arbeitszeit heute bisher: ${fmtSec(netToday)}`}
        footer={<>
          <button type="button" className={btn("ghost")} onClick={() => setConfirmOut(false)}>Abbrechen</button>
          <button type="button" className={btn("danger")} disabled={!!busy} onClick={async () => { setConfirmOut(false); await stamp("gehen", "Feierabend erfasst (Serverzeit)"); }}>Feierabend</button>
        </>}>
        <p className="text-sm text-dash-muted">Der Zeitpunkt wird vom Server festgelegt. Spätere Änderungen nur über einen Korrekturantrag.</p>
      </Dialog>

      {variant === "full" && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
            <Stat label="Woche (Ist / Soll)" value={`${fmtSec(weekNet)} / ${fmtSec(weekPlan)}`} hint="laufende Woche im aktuellen Monat" emphasis />
            <Stat label="Monat Ist" value={fmtSec(month?.workedSec ?? 0)} hint={`Soll ${fmtSec(month?.scheduledSec ?? 0)} · Gutschriften ${fmtSec(month?.creditedSec ?? 0)}`} />
            <Stat label="Saldo Monat" value={fmtSec(month?.balanceSec ?? 0, true)} hint="Zeitkonto, kein Lohnabzug" />
            <Stat label="Zeitkonto gesamt" value={fmtSec(month?.cumulativeSec ?? 0, true)} hint={`Übertrag ${fmtSec(month?.carriedInSec ?? 0, true)}`} />
          </div>

          <div className="grid gap-4 xl:grid-cols-[1fr_1.4fr]">
            <Card title="Heute" padded={false}>
              {todaySessions.length === 0 ? <div className="p-5"><EmptyState title="Heute noch nicht gestempelt" /></div> : (
                <ol className="divide-y divide-dash-border text-sm">
                  {todaySessions.map((x) => (
                    <li key={x.id} className="px-5 py-3">
                      <p className="font-medium tabular-nums">{timeOf(x.start)} – {x.end ? timeOf(x.end) : "läuft"}{x.corrected && <Badge tone="dashed" className="ml-2">korrigiert</Badge>}</p>
                      {x.breaks.filter((b) => !b.voided).map((b) => <p key={b.id} className="text-xs text-dash-muted tabular-nums">Pause {timeOf(b.start)} – {b.end ? timeOf(b.end) : "läuft"}</p>)}
                    </li>
                  ))}
                </ol>
              )}
            </Card>
            <Card title="Korrekturanträge" action={<button type="button" className={btn("secondary", "sm")} onClick={() => setRequest(true)}>Korrektur beantragen</button>} padded={false}>
              {corrections.length === 0 ? <div className="p-5"><EmptyState title="Keine Anträge" text="Vergessen zu stempeln? Beantrage eine Korrektur – die Originalzeiten bleiben erhalten." /></div> : (
                <ul className="divide-y divide-dash-border text-sm">
                  {corrections.slice(0, 8).map((c) => (
                    <li key={c.id} className="flex items-start justify-between gap-3 px-5 py-3">
                      <div>
                        <p className="font-medium">{KIND_DE[c.kind]} · {dayLabel(c.workDate)}</p>
                        <p className="text-xs text-dash-muted">{c.proposedStart || c.proposedEnd ? `${timeOf(c.proposedStart)} – ${timeOf(c.proposedEnd)} · ` : ""}{c.reason}</p>
                        {c.decisionNote && <p className="text-xs text-dash-muted">Antwort: {c.decisionNote}</p>}
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <Badge tone={c.status === "genehmigt" ? "solid" : c.status === "offen" ? "outline" : "muted"}>{CORR_STATUS_DE[c.status]}</Badge>
                        {c.status === "offen" && <button type="button" className="text-xs underline underline-offset-4" onClick={() => run("/api/zeiterfassung/zurueckziehen", { id: c.id }, "Antrag zurückgezogen")}>zurückziehen</button>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <Card className="mt-4" title="Mein Monat" description="Sekundengenau berechnet, auf Minuten abgerundet angezeigt. Ein Arbeitstag zählt zum Tag seines Beginns."
            action={<a className={btn("ghost", "sm")} href={`/api/zeiterfassung/export?mitarbeiter=${employeeId}&monat=${today.slice(0, 7)}-01`}>CSV (Excel)</a>} padded={false}>
            <Table label="Arbeitszeit im Monat">
              <thead><tr><Th>Tag</Th><Th>Soll</Th><Th>Zeiten</Th><Th>Pause</Th><Th>Ist</Th><Th>Gutschrift</Th><Th>Hinweise</Th></tr></thead>
              <tbody>
                {days.filter((d) => d.day <= today && (d.scheduledSec || d.grossSec || d.creditedSec)).reverse().map((d) => (
                  <tr key={d.day}>
                    <Td className="whitespace-nowrap">{dayLabel(d.day)}</Td>
                    <Td className="tabular-nums">{fmtSec(d.scheduledSec)}</Td>
                    <Td className="whitespace-nowrap tabular-nums">{d.firstIn ? `${timeOf(d.firstIn)} – ${d.openSession ? "läuft" : timeOf(d.lastOut)}` : "–"}</Td>
                    <Td className="tabular-nums">{fmtSec(d.breakSec)}</Td>
                    <Td className="tabular-nums">{fmtSec(d.netSec)}</Td>
                    <Td className="tabular-nums">{d.creditedSec ? `${fmtSec(d.creditedSec)} ${d.creditReason ?? ""}` : "–"}</Td>
                    <Td className="text-xs">{[...(d.lateSec ? [`${Math.floor(d.lateSec / 60)} Min. später`] : []), ...(d.earlySec ? [`${Math.floor(d.earlySec / 60)} Min. früher`] : []), ...d.warnings.map((w) => WARN_DE[w] ?? w)].join(" · ") || "–"}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
          <CorrectionDialog open={request} onClose={() => setRequest(false)} sessions={sessions.filter((x) => !x.voided)} today={today} />
        </>
      )}
      {toastNode}
    </>
  );
}

/** Correction request (staff: pending; admins with `employeeId` + `apply`: documented direct adjustment). */
export function CorrectionDialog({ open, onClose, sessions, today, employeeId, direct = false }: {
  open: boolean; onClose: () => void; sessions: SessionRow[]; today: string; employeeId?: string; direct?: boolean;
}) {
  const { run, busy, toastNode } = useApi();
  const [f, setF] = useState({ kind: "sitzung_neu" as CorrectionKind, sessionId: "", breakId: "", date: today, start: "", end: "", reason: "" });
  const session = sessions.find((x) => x.id === f.sessionId) ?? null;
  const needsSession = f.kind !== "sitzung_neu";
  const needsBreak = f.kind === "pause_aendern" || f.kind === "pause_entfernen";
  const needsTimes = f.kind !== "sitzung_entfernen" && f.kind !== "pause_entfernen";
  const date = session ? dateOf(session.start) : f.date;
  const submit = async () => {
    const endDate = f.start && f.end && f.end < f.start ? (() => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); })() : date;
    const ok = await run("/api/zeiterfassung/korrektur", {
      employeeId, kind: f.kind, sessionId: needsSession && !needsBreak ? f.sessionId || undefined : f.kind === "pause_neu" ? f.sessionId || undefined : undefined,
      breakId: needsBreak ? f.breakId || undefined : undefined,
      start: needsTimes && f.start ? berlinToIso(date, f.start) : undefined, end: needsTimes && f.end ? berlinToIso(endDate, f.end) : undefined,
      reason: f.reason, apply: direct || undefined,
    }, direct ? "Korrektur gebucht (protokolliert)" : "Antrag gestellt – die Leitung entscheidet");
    if (ok) { onClose(); setF({ ...f, start: "", end: "", reason: "" }); }
  };
  return (
    <>
      <Dialog open={open} onClose={onClose} title={direct ? "Zeit korrigieren (Verwaltung)" : "Korrektur beantragen"}
        description="Originalzeiten werden nie überschrieben; jede Änderung bleibt mit Begründung im Verlauf."
        footer={<>
          <button type="button" className={btn("ghost")} onClick={onClose}>Abbrechen</button>
          <button type="button" className={btn("primary")} disabled={!!busy || f.reason.trim().length < 5 || (needsSession && !f.sessionId) || (needsBreak && !f.breakId)} onClick={submit}>
            {direct ? "Buchen" : "Beantragen"}
          </button>
        </>}>
        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <div className="sm:col-span-2"><Field label="Art" htmlFor="c-kind">
            <select id="c-kind" className={inputCls} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as CorrectionKind, breakId: "" })}>
              {(Object.keys(KIND_DE) as CorrectionKind[]).map((k) => <option key={k} value={k}>{KIND_DE[k]}</option>)}
            </select>
          </Field></div>
          {needsSession ? (
            <div className="sm:col-span-2"><Field label="Eintrag" htmlFor="c-sess">
              <select id="c-sess" className={inputCls} value={f.sessionId} onChange={(e) => setF({ ...f, sessionId: e.target.value, breakId: "" })}>
                <option value="">Bitte wählen</option>
                {sessions.slice().reverse().map((x) => <option key={x.id} value={x.id}>{dayLabel(dateOf(x.start))} · {timeOf(x.start)} – {x.end ? timeOf(x.end) : "offen"}</option>)}
              </select>
            </Field></div>
          ) : (
            <Field label="Datum" htmlFor="c-date"><input id="c-date" type="date" max={today} className={inputCls} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          )}
          {needsBreak && session && (
            <div className="sm:col-span-2"><Field label="Pause" htmlFor="c-brk">
              <select id="c-brk" className={inputCls} value={f.breakId} onChange={(e) => setF({ ...f, breakId: e.target.value })}>
                <option value="">Bitte wählen</option>
                {session.breaks.filter((b) => !b.voided).map((b) => <option key={b.id} value={b.id}>{timeOf(b.start)} – {b.end ? timeOf(b.end) : "offen"}</option>)}
              </select>
            </Field></div>
          )}
          {needsTimes && (<>
            <Field label={f.kind.endsWith("aendern") ? "Neuer Beginn (optional)" : "Beginn"} htmlFor="c-start"><input id="c-start" type="time" className={inputCls} value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
            <Field label={f.kind.endsWith("aendern") ? "Neues Ende (optional)" : "Ende"} hint="Ende vor Beginn = am Folgetag" htmlFor="c-end"><input id="c-end" type="time" className={inputCls} value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
          </>)}
          <div className="sm:col-span-2"><Field label="Begründung (Pflicht)" htmlFor="c-reason"><textarea id="c-reason" rows={2} className={textareaCls} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field></div>
        </div>
      </Dialog>
      {toastNode}
    </>
  );
}
