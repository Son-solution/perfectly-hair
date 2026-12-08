"use client";

import { useState } from "react";
import { ConfirmDialog, Dialog, Tabs } from "@/components/dashboard/interactive";
import { Badge, Card, EmptyState, Field, Stat, Table, Td, Th, btn, inputCls, textareaCls } from "@/components/dashboard/ui";
import {
  DAY_PART_LABEL, EMPLOYMENT_STATUS_LABEL, HISTORY_FIELD_LABEL, LEAVE_STATUS_LABEL, WEEKDAYS, WEEKDAY_LABEL, hhmm,
  type AbsenceType, type Balance, type DayPart, type HistoryEntry, type LeaveRequestView, type NoteEntry, type Option,
  type ScheduleException, type ScheduleVersion, type Shift, type StaffEmployee,
} from "@/features/staff/types";
import type { EmployeeExtras } from "@/features/staff/extras-types";
import { DocumentsTab, LocationsTab, WebProfileTab } from "./EmployeeExtras";
import { fmtDay, fmtDays, useApi } from "./useApi";

export type RecordProps = {
  employee: StaffEmployee;
  serviceIds: string[];
  schedules: ScheduleVersion[];
  exceptions: ScheduleException[];
  history: HistoryEntry[];
  notes: NoteEntry[];
  entitlement: { baseDays: number; carriedOverDays: number; carryoverExpiresOn: string | null; note: string | null } | null;
  balance: Balance | null;
  requests: LeaveRequestView[];
  options: { employmentTypes: Option[]; absenceTypes: AbsenceType[]; services: Option[] };
  year: number;
  today: string;
  can: { manage: boolean; leave: boolean; roles: boolean };
  extras?: EmployeeExtras | null;
};

const API = (a: string) => `/api/personal/${a}`;
const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")));

export function EmployeeRecord(p: RecordProps) {
  const [tab, setTab] = useState("profil");
  const pending = p.requests.filter((r) => r.status === "beantragt").length;
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.16em] text-dash-muted">Mitarbeiter</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{p.employee.firstName} {p.employee.lastName}</h1>
          <p className="mt-1 text-sm text-dash-muted">{p.employee.position ?? "Position offen"} · {p.options.employmentTypes.find((t) => t.key === p.employee.employmentType)?.label ?? "Beschäftigungsart offen"}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge tone={p.employee.status === "active" ? "solid" : p.employee.status === "suspended" ? "dashed" : "strike"}>{EMPLOYMENT_STATUS_LABEL[p.employee.status]}</Badge>
          {p.employee.archivedAt && <Badge tone="muted">Archiviert</Badge>}
          <Badge tone={p.employee.account?.active ? "outline" : "dashed"}>{accountLabel(p.employee)}</Badge>
        </div>
      </header>
      <Tabs label="Bereiche" value={tab} onChange={setTab} tabs={[
        { id: "profil", label: "Profil" }, { id: "zugang", label: "Zugang" }, { id: "leistungen", label: "Leistungen", count: p.serviceIds.length },
        { id: "dienstplan", label: "Dienstplan" }, { id: "abwesenheit", label: "Abwesenheiten", count: pending || undefined },
        ...(p.extras ? [{ id: "dokumente", label: "Dokumente", count: p.extras.documents.filter((d) => !d.archivedAt).length || undefined }, { id: "website", label: "Foto & Website" }] : []),
        ...(p.extras && p.extras.locations.length > 1 ? [{ id: "standorte", label: "Standorte" }] : []),
        { id: "verlauf", label: "Verlauf" },
      ]} />
      {tab === "profil" && <ProfileTab {...p} />}
      {tab === "zugang" && <AccessTab {...p} />}
      {tab === "leistungen" && <ServicesTab {...p} />}
      {tab === "dienstplan" && <ScheduleTab {...p} />}
      {tab === "abwesenheit" && <LeaveTab {...p} />}
      {tab === "verlauf" && <HistoryTab {...p} />}
      {tab === "dokumente" && p.extras && <DocumentsTab employeeId={p.employee.id} extras={p.extras} canManage={p.can.manage} />}
      {tab === "website" && p.extras && <WebProfileTab employeeId={p.employee.id} name={`${p.employee.firstName} ${p.employee.lastName}`} extras={p.extras} canManage={p.can.manage} />}
      {tab === "standorte" && p.extras && <LocationsTab employeeId={p.employee.id} extras={p.extras} canManage={p.can.manage} />}
    </div>
  );
}

function accountLabel(e: StaffEmployee) {
  if (!e.account) return "Kein Zugang";
  if (!e.account.active) return "Zugang gesperrt";
  return e.account.invitationAccepted ? "Zugang aktiv" : "Eingeladen";
}

/* ------------------------------------------------------------------ profile + employment */
function ProfileTab(p: RecordProps) {
  const e = p.employee;
  const [f, setF] = useState({
    firstName: e.firstName, lastName: e.lastName, email: e.email ?? "", phone: e.phone ?? "", position: e.position ?? "",
    employmentType: e.employmentType ?? "", employmentStart: e.employmentStart ?? "",
    contractHoursWeek: e.contractHoursWeek?.toString() ?? "", vacationDaysYear: e.vacationDaysYear?.toString() ?? "", audiences: e.audiences,
  });
  const [endOpen, setEndOpen] = useState(false);
  const [endDate, setEndDate] = useState(p.today);
  const { run, busy, toastNode } = useApi();
  const set = (k: keyof typeof f, v: string | string[]) => setF((x) => ({ ...x, [k]: v }));
  const disabled = !p.can.manage || e.status === "terminated";

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card title="Persönliche und berufliche Angaben" className="lg:col-span-2"
        action={p.can.manage && <button type="button" className={btn("primary", "sm")} disabled={disabled || busy !== null}
          onClick={() => run(API("mitarbeiter-speichern"), { id: e.id, ...f, position: f.position || undefined, employmentType: f.employmentType || null,
            contractHoursWeek: num(f.contractHoursWeek), vacationDaysYear: num(f.vacationDaysYear) }, "Angaben gespeichert.")}>Speichern</button>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Vorname" htmlFor="ep-first"><input id="ep-first" className={inputCls} value={f.firstName} disabled={disabled} onChange={(x) => set("firstName", x.target.value)} /></Field>
          <Field label="Nachname" htmlFor="ep-last"><input id="ep-last" className={inputCls} value={f.lastName} disabled={disabled} onChange={(x) => set("lastName", x.target.value)} /></Field>
          <Field label="E-Mail (dienstlich)" htmlFor="ep-mail"><input id="ep-mail" type="email" className={inputCls} value={f.email} disabled={disabled} onChange={(x) => set("email", x.target.value)} /></Field>
          <Field label="Telefon" htmlFor="ep-phone"><input id="ep-phone" type="tel" className={inputCls} value={f.phone} disabled={disabled} onChange={(x) => set("phone", x.target.value)} /></Field>
          <Field label="Position" htmlFor="ep-pos"><input id="ep-pos" className={inputCls} value={f.position} disabled={disabled} onChange={(x) => set("position", x.target.value)} /></Field>
          <Field label="Beschäftigungsart" htmlFor="ep-type">
            <select id="ep-type" className={inputCls} value={f.employmentType} disabled={disabled} onChange={(x) => set("employmentType", x.target.value)}>
              <option value="">– offen –</option>
              {p.options.employmentTypes.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>
          </Field>
          <Field label="Eintritt" htmlFor="ep-start"><input id="ep-start" type="date" className={inputCls} value={f.employmentStart} disabled={disabled} onChange={(x) => set("employmentStart", x.target.value)} /></Field>
          <Field label="Wochenstunden laut Vertrag" htmlFor="ep-hours"><input id="ep-hours" inputMode="decimal" className={inputCls} value={f.contractHoursWeek} disabled={disabled} onChange={(x) => set("contractHoursWeek", x.target.value)} /></Field>
          <Field label="Urlaubstage/Jahr laut Vertrag" htmlFor="ep-vac" hint="Vorlage für den Jahresanspruch."><input id="ep-vac" inputMode="decimal" className={inputCls} value={f.vacationDaysYear} disabled={disabled} onChange={(x) => set("vacationDaysYear", x.target.value)} /></Field>
        </div>
      </Card>
      <Card title="Beschäftigung" description={e.employmentEnd ? `Austritt: ${fmtDay(e.employmentEnd)}${e.terminationReason ? ` · ${e.terminationReason}` : ""}` : "Status des Arbeitsverhältnisses"}>
        <div className="space-y-3">
          {p.can.manage && e.status !== "terminated" && (
            <button type="button" className={btn("secondary", "sm")} disabled={busy !== null}
              onClick={() => run(API("status"), { id: e.id, status: e.status === "active" ? "suspended" : "active" }, "Status geändert.")}>
              {e.status === "active" ? "Als ruhend markieren (z. B. Elternzeit)" : "Wieder aktiv setzen"}
            </button>
          )}
          {p.can.manage && e.status !== "terminated" && (
            <button type="button" className={btn("danger", "sm")} onClick={() => setEndOpen(true)}>Beschäftigung beenden …</button>
          )}
          {p.can.manage && e.status === "terminated" && !e.archivedAt && (
            <button type="button" className={btn("secondary", "sm")} disabled={busy !== null} onClick={() => run(API("archivieren"), { id: e.id }, "Mitarbeiter archiviert.")}>Archivieren</button>
          )}
          <p className="text-xs leading-relaxed text-dash-muted">Mitarbeiter werden nicht gelöscht. Nach dem Austritt wird der Zugang automatisch gesperrt; Daten bleiben für gesetzliche Aufbewahrungsfristen erhalten.</p>
        </div>
      </Card>
      <ConfirmDialog open={endOpen} onClose={() => setEndOpen(false)} title="Beschäftigung beenden" confirmLabel="Beenden" requireReason
        description={<label className="block text-sm">Austrittsdatum<input type="date" className={`${inputCls} mt-1`} value={endDate} onChange={(x) => setEndDate(x.target.value)} /><span className="mt-2 block text-xs text-dash-muted">Der Zugang wird gesperrt und alle Sitzungen beendet.</span></label>}
        onConfirm={(reason) => { setEndOpen(false); run(API("beenden"), { id: e.id, endDate, reason }, "Beschäftigung beendet, Zugang gesperrt."); }} />
      {toastNode}
    </div>
  );
}

/* ------------------------------------------------------------------ account access */
function AccessTab(p: RecordProps) {
  const e = p.employee, a = e.account;
  const [role, setRole] = useState<"staff" | "admin">("staff");
  const [suspendOpen, setSuspendOpen] = useState(false);
  const { run, busy, toastNode } = useApi();
  const K = (x: string) => `/api/konten/${x}`;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="Zugang & Status" description="Anmeldung nur per Einladung. Passwörter legt jede Person selbst fest.">
        {!a ? (
          <div className="space-y-4">
            <p className="text-sm text-dash-muted">Für diesen Mitarbeiter besteht noch kein Zugang.</p>
            {p.can.manage && e.status !== "terminated" && (
              <>
                {p.can.roles && (
                  <Field label="Rolle" htmlFor="ac-role">
                    <select id="ac-role" className={inputCls} value={role} onChange={(x) => setRole(x.target.value as "staff" | "admin")}>
                      <option value="staff">Mitarbeiter</option><option value="admin">Admin (Zwei-Faktor-Pflicht)</option>
                    </select>
                  </Field>
                )}
                <button type="button" className={btn("primary", "sm")} disabled={!e.email || busy !== null}
                  onClick={() => run(K("einladen"), { email: e.email, role, employeeId: e.id }, "Einladung versendet.")}>Einladung senden</button>
                {!e.email && <p className="text-xs text-dash-muted">Bitte zuerst eine E-Mail-Adresse im Profil hinterlegen.</p>}
              </>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <dt className="text-dash-muted">Rolle</dt><dd>{a.role === "super_admin" ? "Super-Admin" : a.role === "admin" ? "Admin" : "Mitarbeiter"}</dd>
              <dt className="text-dash-muted">Status</dt><dd>{accountLabel(e)}</dd>
              <dt className="text-dash-muted">Letzte Anmeldung</dt><dd>{a.lastSignInAt ? new Date(a.lastSignInAt).toLocaleString("de-DE", { timeZone: "Europe/Berlin" }) : "noch nie"}</dd>
            </dl>
            {p.can.manage && (
              <div className="flex flex-wrap gap-2">
                {a.active
                  ? <button type="button" className={btn("danger", "sm")} onClick={() => setSuspendOpen(true)}>Zugang sperren …</button>
                  : e.status !== "terminated" && <button type="button" className={btn("secondary", "sm")} disabled={busy !== null} onClick={() => run(K("entsperren"), { userId: a.userId }, "Zugang wieder freigegeben.")}>Zugang freigeben</button>}
                {!a.invitationAccepted && (
                  <button type="button" className={btn("secondary", "sm")} disabled={busy !== null} onClick={() => run(K("einladung-zurueckziehen"), { userId: a.userId }, "Einladung zurückgezogen.")}>Einladung zurückziehen</button>
                )}
                {p.can.roles && a.invitationAccepted && (
                  <button type="button" className={btn("secondary", "sm")} disabled={busy !== null} onClick={() => run(K("mfa-zuruecksetzen"), { userId: a.userId }, "Zweiter Faktor zurückgesetzt, Sitzungen beendet.")}>Zweiten Faktor zurücksetzen</button>
                )}
              </div>
            )}
            <p className="text-xs leading-relaxed text-dash-muted">Sperren beendet sofort alle Sitzungen; bereits ausgegebene Anmeldetoken erhalten keine Daten mehr. Einzelberechtigungen vergibt der Super-Admin unter Einstellungen → Benutzer &amp; Rollen.</p>
          </div>
        )}
      </Card>
      <ConfirmDialog open={suspendOpen} onClose={() => setSuspendOpen(false)} title="Zugang sperren" confirmLabel="Sperren" requireReason
        description="Die Person kann sich nicht mehr anmelden. Personaldaten bleiben erhalten."
        onConfirm={(reason) => { setSuspendOpen(false); if (a) run(K("sperren"), { userId: a.userId, reason }, "Zugang gesperrt."); }} />
      {toastNode}
    </div>
  );
}

/* ------------------------------------------------------------------ services */
function ServicesTab(p: RecordProps) {
  const [sel, setSel] = useState(new Set(p.serviceIds));
  const { run, busy, toastNode } = useApi();
  return (
    <Card title="Leistungen" description="Welche Leistungen diese Person ausführt (Grundlage für spätere Terminplanung)."
      action={p.can.manage && <button type="button" className={btn("primary", "sm")} disabled={busy !== null} onClick={() => run(API("leistungen"), { id: p.employee.id, serviceIds: [...sel] }, "Leistungen gespeichert.")}>Speichern</button>}>
      {p.options.services.length === 0 ? <EmptyState title="Keine Leistungen im Katalog" /> : (
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {p.options.services.map((s) => (
            <li key={s.key}>
              <label className="flex items-center gap-2 rounded-md border border-dash-border px-3 py-2 text-sm">
                <input type="checkbox" disabled={!p.can.manage} checked={sel.has(s.key)} onChange={(x) => setSel((cur) => { const n = new Set(cur); if (x.target.checked) n.add(s.key); else n.delete(s.key); return n; })} />
                {s.label}
              </label>
            </li>
          ))}
        </ul>
      )}
      {toastNode}
    </Card>
  );
}

/* ------------------------------------------------------------------ schedule */
function ScheduleTab(p: RecordProps) {
  const current = p.schedules.find((s) => s.validFrom <= p.today && (!s.validTo || s.validTo >= p.today)) ?? p.schedules[0] ?? null;
  const [editOpen, setEditOpen] = useState(false);
  const [validFrom, setValidFrom] = useState(p.today);
  const [note, setNote] = useState("");
  const [shifts, setShifts] = useState<Shift[]>(current?.shifts.map((s) => ({ ...s, starts: hhmm(s.starts), ends: hhmm(s.ends), breaks: s.breaks ?? [] })) ?? []);
  const [exc, setExc] = useState({ date: p.today, isDayOff: true, note: "", starts: "09:00", ends: "13:00", breakStarts: "", breakEnds: "" });
  const [conflict, setConflict] = useState<{ message: string; items: Conflict[]; retry: () => void } | null>(null);
  const { run, busy, toastNode } = useApi();

  /** POST with explicit conflict resolution: on KONFLIKT show the affected appointments. */
  async function send(action: string, body: Record<string, unknown>, ok: string): Promise<boolean> {
    const r = await run(API(action), body, ok, action, (d) => {
      if (d.code !== "KONFLIKT") return false;
      setConflict({ message: String(d.message ?? ""), items: (d.conflicts as Conflict[]) ?? [], retry: () => { void send(action, { ...body, resolution: "termine_beibehalten" }, ok); } });
      return true;
    });
    if (r) setConflict(null);
    return !!r;
  }
  const patch = (i: number, c: Partial<Shift>) => setShifts(shifts.map((y, j) => (j === i ? { ...y, ...c } : y)));

  return (
    <div className="space-y-6">
      <Card title="Wochenplan" description={current ? `Gültig ab ${fmtDay(current.validFrom)}${current.validTo ? ` bis ${fmtDay(current.validTo)}` : ""}${current.note ? ` · ${current.note}` : ""}` : "Noch kein Dienstplan hinterlegt."}
        action={p.can.manage && <button type="button" className={btn("primary", "sm")} onClick={() => setEditOpen(true)}>{current ? "Neue Version / Korrektur" : "Dienstplan anlegen"}</button>}>
        {!current ? <EmptyState title="Kein Dienstplan" text="Ohne Dienstplan können keine Urlaubstage berechnet werden." /> : <WeekTable shifts={current.shifts} />}
        <p className="mt-3 text-xs text-dash-muted">Geplante Pausen sind Teil des Plans: In dieser Zeit werden keine Termine bestätigt. Tatsächliche Pausen werden weiterhin gestempelt – nichts wird automatisch abgezogen.</p>
      </Card>
      {p.schedules.length > 1 && (
        <Card title="Frühere und geplante Versionen" padded={false}>
          <ul className="divide-y divide-dash-border text-sm">
            {p.schedules.map((s) => <li key={s.id} className="px-5 py-3">{fmtDay(s.validFrom)} – {s.validTo ? fmtDay(s.validTo) : "offen"} · {s.shifts.length} Schichten{s.note ? ` · ${s.note}` : ""}</li>)}
          </ul>
        </Card>
      )}
      <Card title="Ausnahmen" description="Freie Tage oder abweichende Schichten an einzelnen Tagen – mit eigener geplanter Pause.">
        {p.can.manage && (
          <div className="mb-4 grid gap-3 sm:grid-cols-4 lg:grid-cols-8">
            <Field label="Datum" htmlFor="ex-date"><input id="ex-date" type="date" className={inputCls} value={exc.date} onChange={(x) => setExc({ ...exc, date: x.target.value })} /></Field>
            <Field label="Art" htmlFor="ex-kind">
              <select id="ex-kind" className={inputCls} value={exc.isDayOff ? "frei" : "schicht"} onChange={(x) => setExc({ ...exc, isDayOff: x.target.value === "frei" })}>
                <option value="frei">Frei</option><option value="schicht">Abweichende Schicht</option>
              </select>
            </Field>
            {!exc.isDayOff && <>
              <Field label="Von" htmlFor="ex-from"><input id="ex-from" type="time" className={inputCls} value={exc.starts} onChange={(x) => setExc({ ...exc, starts: x.target.value })} /></Field>
              <Field label="Bis" htmlFor="ex-to"><input id="ex-to" type="time" className={inputCls} value={exc.ends} onChange={(x) => setExc({ ...exc, ends: x.target.value })} /></Field>
              <Field label="Pause von" htmlFor="ex-bs"><input id="ex-bs" type="time" className={inputCls} value={exc.breakStarts} onChange={(x) => setExc({ ...exc, breakStarts: x.target.value })} /></Field>
              <Field label="Pause bis" htmlFor="ex-be"><input id="ex-be" type="time" className={inputCls} value={exc.breakEnds} onChange={(x) => setExc({ ...exc, breakEnds: x.target.value })} /></Field>
            </>}
            <Field label="Notiz" htmlFor="ex-note"><input id="ex-note" className={inputCls} value={exc.note} onChange={(x) => setExc({ ...exc, note: x.target.value })} /></Field>
            <div className="flex items-end"><button type="button" className={btn("secondary")} disabled={busy !== null}
              onClick={() => send("ausnahme", { id: p.employee.id, date: exc.date, isDayOff: exc.isDayOff, note: exc.note || undefined,
                shifts: exc.isDayOff ? [] : [{ starts: exc.starts, ends: exc.ends, breakMinutes: 0, breaks: exc.breakStarts && exc.breakEnds ? [{ starts: exc.breakStarts, ends: exc.breakEnds }] : [] }] }, "Ausnahme gespeichert.")}>Hinzufügen</button></div>
          </div>
        )}
        {p.exceptions.length === 0 ? <p className="text-sm text-dash-muted">Keine Ausnahmen.</p> : (
          <ul className="divide-y divide-dash-border text-sm">
            {p.exceptions.map((x) => (
              <li key={x.id} className="flex items-center justify-between gap-3 py-2.5">
                <span>{fmtDay(x.date, { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" })} · {x.isDayOff ? "frei" : x.shifts.map((s) => `${s.starts}–${s.ends}${s.breaks.length ? ` (Pause ${s.breaks.map((b) => `${b.starts}–${b.ends}`).join(", ")})` : ""}`).join(", ") || "abweichende Schicht"}{x.note ? ` · ${x.note}` : ""}</span>
                {p.can.manage && <button type="button" className={btn("ghost", "sm")} disabled={busy !== null} onClick={() => send("ausnahme-loeschen", { exceptionId: x.id }, "Ausnahme entfernt.")}>Entfernen</button>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Dialog open={editOpen} onClose={() => setEditOpen(false)} wide title="Dienstplan festlegen"
        description="Ab dem gewählten Datum gilt der neue Plan; die bisherige Version endet am Vortag und bleibt im Verlauf. Gleiches Datum wie die aktuelle Version = Korrektur."
        footer={<>
          <button type="button" className={btn("secondary")} onClick={() => setEditOpen(false)}>Abbrechen</button>
          <button type="button" className={btn("primary")} disabled={busy !== null}
            onClick={async () => { if (await send("dienstplan", { id: p.employee.id, validFrom, shifts, note: note || undefined }, "Dienstplan gespeichert.")) setEditOpen(false); }}>Speichern</button>
        </>}>
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          <Field label="Gültig ab" htmlFor="sv-from"><input id="sv-from" type="date" className={inputCls} value={validFrom} onChange={(x) => setValidFrom(x.target.value)} /></Field>
          <Field label="Anlass (Verlauf)" htmlFor="sv-note"><input id="sv-note" className={inputCls} value={note} onChange={(x) => setNote(x.target.value)} placeholder="z. B. neue Teilzeitvereinbarung" /></Field>
        </div>
        <ul className="space-y-3">
          {WEEKDAYS.map((wd) => {
            const list = shifts.map((s, i) => ({ s, i })).filter(({ s }) => s.weekday === wd);
            return (
              <li key={wd} className="rounded-md border border-dash-border p-3">
                <div className="mb-2 flex items-center justify-between text-sm font-medium">
                  {WEEKDAY_LABEL[wd]}
                  <button type="button" className={btn("ghost", "sm")} onClick={() => setShifts([...shifts, { weekday: wd, starts: "09:00", ends: "13:00", breakMinutes: 0, breaks: [] }])}>+ Schicht</button>
                </div>
                {list.length === 0 ? <p className="text-xs text-dash-muted">frei</p> : list.map(({ s, i }) => {
                  const exact = (s.breaks ?? []).length > 0;
                  return (
                    <div key={i} className="mb-3 rounded-md bg-dash-raised p-2">
                      <div className="grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-2">
                        <label className="text-xs text-dash-muted">Von<input type="time" className={inputCls} value={s.starts} onChange={(x) => patch(i, { starts: x.target.value })} /></label>
                        <label className="text-xs text-dash-muted">Bis<input type="time" className={inputCls} value={s.ends} onChange={(x) => patch(i, { ends: x.target.value })} /></label>
                        <label className="text-xs text-dash-muted">Pause gesamt (Min.)<input inputMode="numeric" className={inputCls} disabled={exact} title={exact ? "Summe der geplanten Pausen" : undefined}
                          value={exact ? (s.breaks ?? []).reduce((m, b) => m + minutesOf(b.ends) - minutesOf(b.starts), 0) : s.breakMinutes}
                          onChange={(x) => patch(i, { breakMinutes: Number(x.target.value.replace(/\D/g, "")) || 0 })} /></label>
                        <button type="button" className={btn("ghost", "sm")} aria-label="Schicht entfernen" onClick={() => setShifts(shifts.filter((_, j) => j !== i))}>✕</button>
                      </div>
                      <div className="mt-2 space-y-1">
                        {(s.breaks ?? []).map((b, k) => (
                          <div key={k} className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="w-24 text-dash-muted">Geplante Pause</span>
                            <input aria-label="Pause von" type="time" className={`${inputCls} h-8 w-28`} value={b.starts} onChange={(x) => patch(i, { breaks: (s.breaks ?? []).map((y, m) => (m === k ? { ...y, starts: x.target.value } : y)) })} />
                            <span aria-hidden="true">–</span>
                            <input aria-label="Pause bis" type="time" className={`${inputCls} h-8 w-28`} value={b.ends} onChange={(x) => patch(i, { breaks: (s.breaks ?? []).map((y, m) => (m === k ? { ...y, ends: x.target.value } : y)) })} />
                            <button type="button" className={btn("ghost", "sm")} aria-label="Pause entfernen" onClick={() => patch(i, { breaks: (s.breaks ?? []).filter((_, m) => m !== k) })}>✕</button>
                          </div>
                        ))}
                        {(s.breaks ?? []).length < 6 && <button type="button" className={btn("ghost", "sm")} onClick={() => patch(i, { breaks: [...(s.breaks ?? []), { starts: "12:00", ends: "12:30" }] })}>+ geplante Pause (Uhrzeit)</button>}
                      </div>
                    </div>
                  );
                })}
              </li>
            );
          })}
        </ul>
      </Dialog>
      <Dialog open={!!conflict} onClose={() => setConflict(null)} wide title="Konflikt mit bestätigten Terminen"
        description="Die Änderung wurde nicht gespeichert. Bitte die Termine zuerst verschieben oder einem anderen Mitarbeiter zuweisen – oder sie bewusst beibehalten."
        footer={<>
          <a href="/admin/appointments" className={btn("secondary")}>Zu den Terminen</a>
          <button type="button" className={btn("ghost")} onClick={() => setConflict(null)}>Abbrechen</button>
          <button type="button" className={btn("danger")} disabled={busy !== null} onClick={() => conflict?.retry()}>Trotzdem speichern, Termine bleiben</button>
        </>}>
        {conflict && (
          <>
            <p className="mb-3 text-sm">{conflict.message}</p>
            <ul className="space-y-1 text-sm">
              {conflict.items.map((c) => (
                <li key={c.id} className="flex flex-wrap justify-between gap-2 border-b border-dash-border py-1">
                  <span>{new Date(c.starts_at).toLocaleString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" })} – {new Date(c.ends_at).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" })}</span>
                  <span className="text-xs text-dash-muted">{c.message}</span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-dash-muted">„Trotzdem speichern“ wird protokolliert. Termine werden nie automatisch geändert oder abgesagt.</p>
          </>
        )}
      </Dialog>
      {toastNode}
    </div>
  );
}

type Conflict = { id: string; starts_at: string; ends_at: string; code: string; message: string };
const minutesOf = (t: string) => { const [h, m] = t.split(":").map(Number); return (h || 0) * 60 + (m || 0); };

export function WeekTable({ shifts }: { shifts: { weekday: number; starts: string; ends: string; breakMinutes: number; breaks?: { starts: string; ends: string }[] }[] }) {
  return (
    <Table label="Wochenplan">
      <thead><tr><Th>Tag</Th><Th>Schichten</Th></tr></thead>
      <tbody>
        {WEEKDAYS.map((wd) => {
          const s = shifts.filter((x) => x.weekday === wd);
          return (
            <tr key={wd}>
              <Td className="w-40">{WEEKDAY_LABEL[wd]}</Td>
              <Td>{s.length === 0 ? <span className="text-dash-muted">frei</span> : s.map((x, i) => (
                <span key={i} className="mr-3 inline-flex flex-col">
                  <Badge tone="solid">{hhmm(x.starts)}–{hhmm(x.ends)}</Badge>
                  <span className="mt-1 text-xs text-dash-muted">{x.breaks && x.breaks.length > 0 ? `Pause ${x.breaks.map((b) => `${b.starts}–${b.ends}`).join(", ")}` : x.breakMinutes ? `${x.breakMinutes} Min. Pause (ohne feste Uhrzeit)` : "ohne Pause"}</span>
                </span>
              ))}</Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

/* ------------------------------------------------------------------ leave */
function LeaveTab(p: RecordProps) {
  const e = p.employee;
  const [ent, setEnt] = useState({ baseDays: p.entitlement?.baseDays?.toString() ?? e.vacationDaysYear?.toString() ?? "", carried: p.entitlement?.carriedOverDays?.toString() ?? "0", expires: p.entitlement?.carryoverExpiresOn ?? "", note: p.entitlement?.note ?? "" });
  const [adj, setAdj] = useState({ days: "", reason: "" });
  const [rec, setRec] = useState({ type: p.options.absenceTypes[0]?.key ?? "", from: p.today, to: p.today, dayPart: "ganztags" as DayPart, certificate: false });
  const [reject, setReject] = useState<string | null>(null);
  const { run, busy, toastNode } = useApi();
  const b = p.balance;
  const recType = p.options.absenceTypes.find((t) => t.key === rec.type);

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-4">
        <Stat label={`Anspruch ${p.year}`} value={b?.hasEntitlement ? fmtDays((b.baseDays ?? 0) + b.carriedOverDays + b.adjustmentDays) : "nicht hinterlegt"} />
        <Stat label="Genehmigt" value={fmtDays(b?.approvedDays ?? 0)} />
        <Stat label="Beantragt" value={fmtDays(b?.pendingDays ?? 0)} />
        <Stat label="Verbleibend" value={b?.remainingDays === null || !b ? "–" : fmtDays(b.remainingDays)} emphasis />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title={`Urlaubsanspruch ${p.year}`} description="Wird je Jahr festgelegt. Es gibt bewusst keinen voreingestellten gesetzlichen Wert."
          action={p.can.leave && <button type="button" className={btn("primary", "sm")} disabled={busy !== null || num(ent.baseDays) === null}
            onClick={() => run(API("anspruch"), { id: e.id, year: p.year, baseDays: num(ent.baseDays), carriedOverDays: num(ent.carried) ?? 0, carryoverExpiresOn: ent.expires, note: ent.note || undefined }, "Anspruch gespeichert.")}>Speichern</button>}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Urlaubstage" htmlFor="le-base"><input id="le-base" inputMode="decimal" className={inputCls} disabled={!p.can.leave} value={ent.baseDays} onChange={(x) => setEnt({ ...ent, baseDays: x.target.value })} /></Field>
            <Field label="Übertrag aus Vorjahr" htmlFor="le-carry"><input id="le-carry" inputMode="decimal" className={inputCls} disabled={!p.can.leave} value={ent.carried} onChange={(x) => setEnt({ ...ent, carried: x.target.value })} /></Field>
            <Field label="Übertrag verfällt am" htmlFor="le-exp"><input id="le-exp" type="date" className={inputCls} disabled={!p.can.leave} value={ent.expires} onChange={(x) => setEnt({ ...ent, expires: x.target.value })} /></Field>
            <Field label="Notiz" htmlFor="le-note"><input id="le-note" className={inputCls} disabled={!p.can.leave} value={ent.note} onChange={(x) => setEnt({ ...ent, note: x.target.value })} /></Field>
          </div>
        </Card>
        <Card title="Korrektur" description="Manuelle Gutschrift oder Abzug mit Pflichtbegründung (protokolliert).">
          <div className="grid gap-3 sm:grid-cols-[8rem_1fr_auto]">
            <Field label="Tage (+/−)" htmlFor="la-days"><input id="la-days" inputMode="decimal" className={inputCls} disabled={!p.can.leave} value={adj.days} onChange={(x) => setAdj({ ...adj, days: x.target.value })} /></Field>
            <Field label="Begründung" htmlFor="la-reason"><input id="la-reason" className={inputCls} disabled={!p.can.leave} value={adj.reason} onChange={(x) => setAdj({ ...adj, reason: x.target.value })} /></Field>
            <div className="flex items-end"><button type="button" className={btn("secondary")} disabled={!p.can.leave || busy !== null || !num(adj.days) || adj.reason.trim().length < 5}
              onClick={async () => { if (await run(API("korrektur"), { id: e.id, year: p.year, days: num(adj.days), reason: adj.reason }, "Korrektur gebucht.")) setAdj({ days: "", reason: "" }); }}>Buchen</button></div>
          </div>
        </Card>
      </div>
      {p.can.leave && (
        <Card title="Abwesenheit erfassen" description="Z. B. telefonische Krankmeldung. Bei Krankheit werden keine Angaben zur Erkrankung gespeichert.">
          <div className="grid gap-3 sm:grid-cols-6">
            <Field label="Art" htmlFor="ra-type"><select id="ra-type" className={inputCls} value={rec.type} onChange={(x) => setRec({ ...rec, type: x.target.value })}>{p.options.absenceTypes.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select></Field>
            <Field label="Von" htmlFor="ra-from"><input id="ra-from" type="date" className={inputCls} value={rec.from} onChange={(x) => setRec({ ...rec, from: x.target.value, to: x.target.value > rec.to ? x.target.value : rec.to })} /></Field>
            <Field label="Bis" htmlFor="ra-to"><input id="ra-to" type="date" className={inputCls} value={rec.to} onChange={(x) => setRec({ ...rec, to: x.target.value })} /></Field>
            <Field label="Umfang" htmlFor="ra-part"><select id="ra-part" className={inputCls} value={rec.dayPart} disabled={rec.from !== rec.to || !recType?.allowsPartial} onChange={(x) => setRec({ ...rec, dayPart: x.target.value as DayPart })}>{(Object.keys(DAY_PART_LABEL) as DayPart[]).map((k) => <option key={k} value={k}>{DAY_PART_LABEL[k]}</option>)}</select></Field>
            {recType?.isSick ? <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={rec.certificate} onChange={(x) => setRec({ ...rec, certificate: x.target.checked })} /> AU liegt vor</label> : <span />}
            <div className="flex items-end"><button type="button" className={btn("secondary")} disabled={busy !== null}
              onClick={() => run(API("abwesenheit-erfassen"), { id: e.id, type: rec.type, from: rec.from, to: rec.to, dayPart: rec.from === rec.to ? rec.dayPart : "ganztags", certificate: recType?.isSick ? rec.certificate : undefined }, "Abwesenheit erfasst.")}>Erfassen</button></div>
          </div>
        </Card>
      )}
      <Card title="Anträge und Abwesenheiten" padded={false}>
        {p.requests.length === 0 ? <div className="p-5"><EmptyState title="Noch keine Abwesenheiten" /></div> : (
          <LeaveTable requests={p.requests} actions={p.can.leave ? (r) => r.status === "beantragt" ? (
            <div className="flex gap-2">
              <button type="button" className={btn("primary", "sm")} disabled={busy !== null} onClick={() => run(API("entscheiden"), { requestId: r.id, approve: true }, "Antrag genehmigt.")}>Genehmigen</button>
              <button type="button" className={btn("secondary", "sm")} onClick={() => setReject(r.id)}>Ablehnen</button>
            </div>
          ) : r.status === "genehmigt" ? (
            <button type="button" className={btn("ghost", "sm")} disabled={busy !== null} onClick={() => run(API("stornieren"), { requestId: r.id, reason: "durch Salonleitung" }, "Abwesenheit storniert.")}>Stornieren</button>
          ) : null : undefined} />
        )}
      </Card>
      <ConfirmDialog open={reject !== null} onClose={() => setReject(null)} title="Antrag ablehnen" confirmLabel="Ablehnen" requireReason
        onConfirm={(reason) => { const id = reject; setReject(null); if (id) run(API("entscheiden"), { requestId: id, approve: false, note: reason }, "Antrag abgelehnt."); }} />
      {toastNode}
    </div>
  );
}

export function LeaveTable({ requests, actions, showEmployee = false }: { requests: LeaveRequestView[]; actions?: (r: LeaveRequestView) => React.ReactNode; showEmployee?: boolean }) {
  return (
    <Table label="Abwesenheiten">
      <thead><tr>{showEmployee && <Th>Mitarbeiter</Th>}<Th>Art</Th><Th>Zeitraum</Th><Th>Tage</Th><Th>Status</Th>{actions && <Th><span className="sr-only">Aktionen</span></Th>}</tr></thead>
      <tbody>
        {requests.map((r) => (
          <tr key={r.id}>
            {showEmployee && <Td className="font-medium">{r.employeeName}</Td>}
            <Td>{r.typeLabel}{r.note ? <span className="block text-xs text-dash-muted">{r.note}</span> : null}</Td>
            <Td className="whitespace-nowrap">{fmtDay(r.startsOn)}{r.endsOn !== r.startsOn ? ` – ${fmtDay(r.endsOn)}` : ""}{r.dayPart !== "ganztags" ? ` · ${DAY_PART_LABEL[r.dayPart]}` : ""}</Td>
            <Td className="tabular-nums">{fmtDays(r.days)}</Td>
            <Td><Badge tone={r.status === "genehmigt" ? "solid" : r.status === "beantragt" ? "outline" : r.status === "abgelehnt" ? "strike" : "muted"}>{LEAVE_STATUS_LABEL[r.status]}</Badge>
              {r.decisionNote && <span className="mt-1 block text-xs text-dash-muted">{r.decisionNote}</span>}</Td>
            {actions && <Td>{actions(r)}</Td>}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

/* ------------------------------------------------------------------ history + notes */
function HistoryTab(p: RecordProps) {
  const [note, setNote] = useState("");
  const { run, busy, toastNode } = useApi();
  const show = (v: unknown) => (v === null || v === undefined || v === "" ? "–" : typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? fmtDay(v) : String(v));
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="Beschäftigungsverlauf" description="Unveränderliche Historie aller Vertrags- und Statusänderungen.">
        {p.history.length === 0 ? <p className="text-sm text-dash-muted">Noch keine Einträge.</p> : (
          <ol className="space-y-4 text-sm">
            {p.history.map((h, i) => (
              <li key={i} className="border-l-2 border-dash-border pl-3">
                <p className="text-xs text-dash-muted">{new Date(h.at).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}{h.reason ? ` · ${h.reason}` : ""}</p>
                {Object.entries(h.changes).map(([k, c]) => <p key={k}>{HISTORY_FIELD_LABEL[k] ?? k}: {show(c.von)} → <strong>{show(c.zu)}</strong></p>)}
              </li>
            ))}
          </ol>
        )}
      </Card>
      <Card title="Interne Notizen" description="Nur für die Verwaltung sichtbar – nie für die Person selbst. Keine Gesundheitsdaten.">
        {p.can.manage && (
          <div className="mb-4 space-y-2">
            <textarea className={textareaCls} rows={3} value={note} onChange={(x) => setNote(x.target.value)} aria-label="Neue Notiz" />
            <button type="button" className={btn("secondary", "sm")} disabled={busy !== null || note.trim().length < 2}
              onClick={async () => { if (await run(API("notiz"), { id: p.employee.id, text: note }, "Notiz gespeichert.")) setNote(""); }}>Notiz hinzufügen</button>
          </div>
        )}
        {p.notes.length === 0 ? <p className="text-sm text-dash-muted">Keine Notizen.</p> : (
          <ul className="space-y-3 text-sm">{p.notes.map((n) => <li key={n.id}><p className="text-xs text-dash-muted">{new Date(n.at).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}</p><p className="whitespace-pre-line">{n.text}</p></li>)}</ul>
        )}
      </Card>
      {toastNode}
    </div>
  );
}
