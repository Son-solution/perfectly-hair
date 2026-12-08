"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ConfirmDialog, Dialog, Segmented } from "@/components/dashboard/interactive";
import { Card, EmptyState, Field, Stat, Table, Td, Th, btn, inputCls, textareaCls } from "@/components/dashboard/ui";
import { useApi } from "@/components/dashboard/personal/useApi";
import type { ApptStatus, ApptView, EmployeeOption, ServiceOption } from "@/features/appointments/repository";
import { AUDIENCE_DE, SOURCE_DE, STATUS_DE, StatusPill, addDays, dayLabel, durationOf, isoWeekday, price, when } from "./shared";

export type View = "anfragen" | "tag" | "woche" | "monat" | "liste";
const API = "/api/termine";

/** Admin appointments with real data: requests, calendar views, filters, actions, conflicts. */
export function AppointmentsLive({ appointments, employees, services, today, anchor, canCustomers, now, initialView }: {
  appointments: ApptView[]; employees: EmployeeOption[]; services: ServiceOption[]; today: string; anchor: string; canCustomers: boolean; now: number;
  /** "anfragen" for the request inbox (Terminanfragen); otherwise requests first if any are open. */
  initialView?: View;
}) {
  const requests = appointments.filter((a) => a.status === "requested");
  const [view, setView] = useState<View>(initialView ?? (requests.length ? "anfragen" : "woche"));
  const [emp, setEmp] = useState("alle");
  const [svc, setSvc] = useState("alle");
  const [status, setStatus] = useState<ApptStatus | "alle">("alle");
  const [openId, setOpenId] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const open = appointments.find((a) => a.id === openId) ?? null;

  const filtered = useMemo(() => appointments.filter((a) =>
    (emp === "alle" || a.employeeId === emp) && (svc === "alle" || a.services.some((s) => s.serviceId === svc)) && (status === "alle" || a.status === status)), [appointments, emp, svc, status]);
  const monday = addDays(anchor, -(isoWeekday(anchor) - 1));
  const monthDays = useMemo(() => {
    const first = `${anchor.slice(0, 7)}-01`;
    const start = addDays(first, -(isoWeekday(first) - 1));
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [anchor]);
  const onDay = (d: string) => filtered.filter((a) => a.status !== "requested" && when(a).date === d).sort((x, y) => when(x).time.localeCompare(when(y).time));
  const stats = {
    today: appointments.filter((a) => a.status === "confirmed" && when(a).date === today).length,
    open: requests.length,
    upcoming: appointments.filter((a) => a.status === "confirmed" && when(a).date >= today).length,
    done: appointments.filter((a) => a.status === "completed" && when(a).date.slice(0, 7) === today.slice(0, 7)).length,
  };
  const nav = (d: string) => `/admin/appointments?datum=${d}`;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-4">
        <Stat label="Heute bestätigt" value={stats.today} />
        <Stat label="Offene Anfragen" value={stats.open} emphasis={stats.open > 0} />
        <Stat label="Bestätigt (kommend)" value={stats.upcoming} />
        <Stat label="Abgeschlossen (Monat)" value={stats.done} />
      </div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Segmented label="Ansicht" value={view} onChange={setView} options={[
          { id: "anfragen", label: `Anfragen (${requests.length})` }, { id: "tag", label: "Tag" }, { id: "woche", label: "Woche" }, { id: "monat", label: "Monat" }, { id: "liste", label: "Liste" },
        ]} />
        <div className="flex flex-wrap items-end gap-2">
          <select aria-label="Mitarbeiter" className={`${inputCls} w-auto`} value={emp} onChange={(e) => setEmp(e.target.value)}>
            <option value="alle">Alle Mitarbeiter</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
          <select aria-label="Leistung" className={`${inputCls} w-auto`} value={svc} onChange={(e) => setSvc(e.target.value)}>
            <option value="alle">Alle Leistungen</option>{services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select aria-label="Status" className={`${inputCls} w-auto`} value={status} onChange={(e) => setStatus(e.target.value as ApptStatus | "alle")}>
            <option value="alle">Alle Status</option>{(Object.keys(STATUS_DE) as ApptStatus[]).map((s) => <option key={s} value={s}>{STATUS_DE[s]}</option>)}
          </select>
          <button type="button" className={btn("primary")} onClick={() => setNewOpen(true)}>Neuer Termin</button>
        </div>
      </div>
      {view !== "anfragen" && view !== "liste" && (
        <div className="flex items-center gap-2 text-sm">
          <Link className={btn("secondary", "sm")} href={nav(addDays(anchor, view === "tag" ? -1 : view === "woche" ? -7 : -30))}>‹</Link>
          <Link className={btn("secondary", "sm")} href={nav(today)}>Heute</Link>
          <Link className={btn("secondary", "sm")} href={nav(addDays(anchor, view === "tag" ? 1 : view === "woche" ? 7 : 30))}>›</Link>
          <span className="ml-2 font-medium">{view === "tag" ? dayLabel(anchor, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : view === "woche" ? `Woche ab ${dayLabel(monday)}` : dayLabel(anchor, { month: "long", year: "numeric" })}</span>
        </div>
      )}

      {view === "anfragen" && (
        <Card padded={false}>{requests.length === 0 ? <div className="p-5"><EmptyState title="Keine offenen Anfragen" /></div> :
          <ApptTable rows={requests} onOpen={setOpenId} showWish />}</Card>
      )}
      {view === "liste" && <Card padded={false}>{filtered.length === 0 ? <div className="p-5"><EmptyState title="Keine Termine im Zeitraum" /></div> : <ApptTable rows={filtered} onOpen={setOpenId} />}</Card>}
      {view === "tag" && (
        <Card title="Tagesplan" padded={false}>
          {employees.length === 0 ? <div className="p-5"><EmptyState title="Noch keine Mitarbeiter" /></div> : (
            <div className="grid divide-y divide-dash-border md:grid-cols-2 md:divide-x md:divide-y-0 lg:grid-cols-3">
              {employees.filter((e) => emp === "alle" || e.id === emp).map((e) => (
                <div key={e.id} className="p-4">
                  <p className="mb-2 text-sm font-medium">{e.name}</p>
                  {onDay(anchor).filter((a) => a.employeeId === e.id).map((a) => <Chip key={a.id} a={a} onOpen={setOpenId} />)}
                  {onDay(anchor).filter((a) => a.employeeId === e.id).length === 0 && <p className="text-xs text-dash-muted">Keine Termine</p>}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
      {view === "woche" && (
        <div className="grid gap-3 md:grid-cols-7">
          {Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((d) => (
            <div key={d} className={`rounded-lg border border-dash-border bg-dash-surface p-3 ${d === today ? "ring-2 ring-dash-strong" : ""}`}>
              <p className="mb-2 text-xs font-semibold">{dayLabel(d)}</p>
              {onDay(d).map((a) => <Chip key={a.id} a={a} onOpen={setOpenId} />)}
              {onDay(d).length === 0 && <p className="text-xs text-dash-muted">–</p>}
            </div>
          ))}
        </div>
      )}
      {view === "monat" && (
        <div className="grid grid-cols-7 gap-1 text-xs">
          {["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].map((x) => <div key={x} className="px-2 py-1 font-semibold text-dash-muted">{x}</div>)}
          {monthDays.map((d) => {
            const n = onDay(d).length;
            return (
              <Link key={d} href={nav(d)} onClick={() => setView("tag")} className={`min-h-16 rounded-md border border-dash-border p-2 hover:bg-dash-raised ${d.slice(0, 7) !== anchor.slice(0, 7) ? "opacity-40" : ""} ${d === today ? "ring-2 ring-dash-strong" : ""}`}>
                <span className="block font-medium">{Number(d.slice(8))}</span>
                {n > 0 && <span className="mt-1 inline-block rounded bg-dash-strong px-1.5 text-dash-invert">{n} Termin{n > 1 ? "e" : ""}</span>}
              </Link>
            );
          })}
        </div>
      )}

      {open && <ApptDialog a={open} employees={employees} today={today} now={now} onClose={() => setOpenId(null)} canCustomers={canCustomers} />}
      {newOpen && <NewAppointment employees={employees} services={services} today={today} onClose={() => setNewOpen(false)} />}
    </div>
  );
}

function Chip({ a, onOpen }: { a: ApptView; onOpen: (id: string) => void }) {
  const w = when(a);
  return (
    <button type="button" onClick={() => onOpen(a.id)} className={`mb-1.5 block w-full rounded-md border px-2 py-1.5 text-left text-xs hover:bg-dash-raised ${a.status === "confirmed" ? "border-dash-strong" : "border-dashed border-dash-muted"} ${a.status === "cancelled" || a.status === "rejected" ? "line-through opacity-60" : ""}`}>
      <span className="font-semibold tabular-nums">{w.time}{w.end ? `–${w.end}` : ""}</span> {a.customerName}
      <span className="block text-dash-muted">{a.services.map((s) => s.name).join(", ")}{a.employeeName ? ` · ${a.employeeName}` : ""}</span>
    </button>
  );
}

function ApptTable({ rows, onOpen, showWish = false }: { rows: ApptView[]; onOpen: (id: string) => void; showWish?: boolean }) {
  return (
    <Table label="Termine">
      <thead><tr><Th>{showWish ? "Wunsch" : "Termin"}</Th><Th>Kunde</Th><Th>Leistung</Th><Th>Mitarbeiter</Th><Th>Status</Th></tr></thead>
      <tbody>
        {rows.map((a) => { const w = when(a); return (
          <tr key={a.id} className="cursor-pointer hover:bg-dash-raised" onClick={() => onOpen(a.id)}>
            <Td className="whitespace-nowrap tabular-nums">{w.date ? dayLabel(w.date) : "–"} {w.time}{w.wish && a.alternativeTime ? ` / ${a.alternativeTime.slice(0, 5)}` : ""}</Td>
            <Td><button type="button" className="font-medium underline-offset-4 hover:underline" onClick={() => onOpen(a.id)}>{a.customerName}</button><span className="block text-xs text-dash-muted">{AUDIENCE_DE[a.audience]} · {SOURCE_DE[a.source]}</span></Td>
            <Td>{a.services.map((s) => s.name).join(", ")}</Td>
            <Td>{a.employeeName ?? <span className="text-dash-muted">offen</span>}</Td>
            <Td><StatusPill status={a.status} /></Td>
          </tr>
        ); })}
      </tbody>
    </Table>
  );
}

/* ------------------------------------------------------------------ detail + actions */
function ApptDialog({ a, employees, today, now, onClose, canCustomers }: { a: ApptView; employees: EmployeeOption[]; today: string; now: number; onClose: () => void; canCustomers: boolean }) {
  const w = when(a);
  const qualified = employees.filter((e) => a.services.every((s) => e.serviceIds.includes(s.serviceId)));
  const [f, setF] = useState({ employeeId: a.employeeId ?? qualified[0]?.id ?? "", date: w.date || today, time: w.time || "10:00", duration: durationOf(a)?.toString() ?? "" });
  const [conflicts, setConflicts] = useState<string[] | null>(null);
  const [reason, setReason] = useState<null | "reject" | "cancel">(null);
  const [note, setNote] = useState(a.internalNote ?? "");
  const { run, busy, toastNode } = useApi();
  const started = a.startsAt ? new Date(a.startsAt).getTime() <= now : false;
  const plan = { employeeId: f.employeeId || undefined, date: f.date, time: f.time, durationMin: f.duration ? Number(f.duration) : undefined };
  const act = async (action: string, extra: Record<string, unknown> = {}, msg = "Gespeichert.") => { if (await run(`${API}/aktion`, { id: a.id, action, ...extra }, msg)) onClose(); };
  async function check() {
    const r = await run(`${API}/konflikte`, { employeeId: f.employeeId || null, date: f.date, time: f.time, durationMin: f.duration ? Number(f.duration) : null,
      services: a.services.map((s) => s.serviceId), audience: a.audience, source: a.source === "online" ? "telefon" : a.source, ignoreId: a.id }, "Prüfung abgeschlossen.");
    if (r) setConflicts((r.conflicts as string[]) ?? []);
  }
  const editable = a.status === "requested" || a.status === "confirmed";

  return (
    <Dialog open onClose={onClose} wide title={`${a.customerName} · ${STATUS_DE[a.status]}`} description={`Vorgang ${a.reference} · ${SOURCE_DE[a.source]} · ${AUDIENCE_DE[a.audience]}`}>
      <div className="grid gap-6 md:grid-cols-2">
        <div className="space-y-3 text-sm">
          <p><span className="text-dash-muted">{w.wish ? "Wunschtermin:" : "Termin:"}</span> {w.date ? dayLabel(w.date, { weekday: "long", day: "numeric", month: "long" }) : "–"} {w.time}{w.end ? `–${w.end}` : ""}{w.wish && a.alternativeTime ? ` (alternativ ${a.alternativeTime.slice(0, 5)})` : ""}</p>
          <p><span className="text-dash-muted">Telefon:</span> {a.customerPhone ? <a className="underline" href={`tel:${a.customerPhone.replace(/[^+0-9]/g, "")}`}>{a.customerPhone}</a> : "–"}</p>
          <ul className="space-y-1">{a.services.map((s, i) => <li key={i}>{s.name} · {price(s.priceCents, s.priceIsFrom)} · {s.durationMin ? `${s.durationMin} Min.` : "Dauer offen"}</li>)}</ul>
          {a.customerNote && <p className="rounded-md bg-dash-raised p-2"><span className="text-dash-muted">Nachricht:</span> {a.customerNote}</p>}
          {a.decisionReason && <p><span className="text-dash-muted">Begründung:</span> {a.decisionReason}</p>}
          {canCustomers && a.customerId && <Link className="text-xs underline" href={`/admin/customers?kunde=${a.customerId}`}>Kundenprofil öffnen</Link>}
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-dash-muted">Verlauf</p>
            <ol className="space-y-1 text-xs">{a.events.map((e, i) => <li key={i}>{new Date(e.at).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })} · {e.action}{e.note ? ` – ${e.note}` : ""}</li>)}</ol>
          </div>
        </div>
        <div className="space-y-4">
          {editable && (
            <div className="space-y-3 rounded-lg border border-dash-border p-4">
              <p className="text-sm font-medium">{a.status === "requested" ? "Bestätigen" : "Verschieben / zuweisen"}</p>
              <Field label="Mitarbeiter" htmlFor="ad-emp">
                <select id="ad-emp" className={inputCls} value={f.employeeId} onChange={(e) => { setF({ ...f, employeeId: e.target.value }); setConflicts(null); }}>
                  <option value="">– wählen –</option>
                  {employees.map((e) => <option key={e.id} value={e.id}>{e.name}{qualified.some((q) => q.id === e.id) ? "" : " (nicht qualifiziert)"}</option>)}
                </select>
              </Field>
              <div className="grid grid-cols-3 gap-2">
                <Field label="Datum" htmlFor="ad-date"><input id="ad-date" type="date" className={inputCls} value={f.date} onChange={(e) => { setF({ ...f, date: e.target.value }); setConflicts(null); }} /></Field>
                <Field label="Uhrzeit" htmlFor="ad-time"><input id="ad-time" type="time" className={inputCls} value={f.time} onChange={(e) => { setF({ ...f, time: e.target.value }); setConflicts(null); }} /></Field>
                <Field label="Dauer (Min.)" htmlFor="ad-dur"><input id="ad-dur" inputMode="numeric" className={inputCls} value={f.duration} placeholder="nötig" onChange={(e) => { setF({ ...f, duration: e.target.value.replace(/\D/g, "") }); setConflicts(null); }} /></Field>
              </div>
              {conflicts && (conflicts.length === 0
                ? <p className="text-xs">✓ Keine Konflikte gefunden.</p>
                : <ul role="alert" className="space-y-1 text-xs">{conflicts.map((c, i) => <li key={i}>⚠ {c}</li>)}</ul>)}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btn("secondary", "sm")} disabled={busy !== null} onClick={check}>Verfügbarkeit prüfen</button>
                {a.status === "requested"
                  ? <button type="button" className={btn("primary", "sm")} disabled={busy !== null} onClick={() => act("confirm", plan, "Termin bestätigt.")}>Bestätigen</button>
                  : <button type="button" className={btn("primary", "sm")} disabled={busy !== null} onClick={() => act("reschedule", plan, "Termin verschoben.")}>Speichern</button>}
              </div>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {a.status === "requested" && <button type="button" className={btn("secondary", "sm")} onClick={() => setReason("reject")}>Ablehnen</button>}
            {editable && <button type="button" className={btn("danger", "sm")} onClick={() => setReason("cancel")}>Stornieren</button>}
            {a.status === "confirmed" && started && <>
              <button type="button" className={btn("secondary", "sm")} disabled={busy !== null} onClick={() => act("complete", {}, "Als abgeschlossen markiert.")}>Abgeschlossen</button>
              <button type="button" className={btn("secondary", "sm")} disabled={busy !== null} onClick={() => act("no_show", {}, "Als nicht erschienen markiert.")}>Nicht erschienen</button>
            </>}
          </div>
          <Field label="Interne Notiz" htmlFor="ad-note"><textarea id="ad-note" rows={3} className={textareaCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <button type="button" className={btn("secondary", "sm")} disabled={busy !== null || note === (a.internalNote ?? "")} onClick={() => act("note", { note }, "Notiz gespeichert.")}>Notiz speichern</button>
        </div>
      </div>
      <ConfirmDialog open={reason !== null} onClose={() => setReason(null)} requireReason title={reason === "reject" ? "Anfrage ablehnen" : "Termin stornieren"} confirmLabel={reason === "reject" ? "Ablehnen" : "Stornieren"}
        onConfirm={(r) => { const kind = reason; setReason(null); act(kind === "reject" ? "reject" : "cancel", { reason: r }, kind === "reject" ? "Anfrage abgelehnt." : "Termin storniert."); }} />
      {toastNode}
    </Dialog>
  );
}

/* ------------------------------------------------------------------ new appointment */
function NewAppointment({ employees, services, today, onClose }: { employees: EmployeeOption[]; services: ServiceOption[]; today: string; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ id: string; name: string; phone: string | null }[]>([]);
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(null);
  const [nc, setNc] = useState({ firstName: "", lastName: "", phone: "", email: "" });
  const [f, setF] = useState({ audience: "damen", serviceIds: [] as string[], employeeId: "", date: today, time: "10:00", duration: "", source: "telefon", status: "confirmed" });
  const [conflicts, setConflicts] = useState<string[] | null>(null);
  const { run, busy, toastNode } = useApi();
  const offered = services.filter((s) => s.audiences.includes(f.audience));
  const body = () => ({
    ...(customer ? { customerId: customer.id } : nc), audience: f.audience, services: f.serviceIds.map((serviceId) => ({ serviceId })),
    employeeId: f.employeeId || undefined, date: f.date, time: f.time, durationMin: f.duration ? Number(f.duration) : undefined, source: f.source, status: f.status,
  });
  return (
    <Dialog open onClose={onClose} wide title="Neuer Termin" description="Telefonische Termine, Laufkundschaft (nur heute) oder vorgemerkte Anfragen. Herren freitags/samstags nur ohne Termin."
      footer={<>
        <button type="button" className={btn("secondary")} onClick={onClose}>Abbrechen</button>
        <button type="button" className={btn("secondary")} disabled={busy !== null || !f.serviceIds.length} onClick={async () => {
          const r = await run(`${API}/konflikte`, { employeeId: f.employeeId || null, date: f.date, time: f.time, durationMin: f.duration ? Number(f.duration) : null, services: f.serviceIds, audience: f.audience, source: f.source }, "Prüfung abgeschlossen.");
          if (r) setConflicts((r.conflicts as string[]) ?? []);
        }}>Verfügbarkeit prüfen</button>
        <button type="button" className={btn("primary")} disabled={busy !== null || !f.serviceIds.length} onClick={async () => { if (await run(`${API}/erstellen`, body(), f.status === "confirmed" ? "Termin angelegt." : "Anfrage vorgemerkt.")) onClose(); }}>Anlegen</button>
      </>}>
      <div className="grid gap-5 md:grid-cols-2">
        <div className="space-y-3">
          <p className="text-sm font-medium">Kunde</p>
          {customer ? (
            <p className="text-sm">{customer.name} <button type="button" className={btn("ghost", "sm")} onClick={() => setCustomer(null)}>ändern</button></p>
          ) : (<>
            <div className="flex gap-2">
              <input aria-label="Kunde suchen" className={inputCls} placeholder="Name oder Telefon" value={q} onChange={(e) => setQ(e.target.value)} />
              <button type="button" className={btn("secondary", "sm")} disabled={q.trim().length < 2} onClick={async () => { const r = await run(`${API}/kunden-suche`, { query: q }, "Suche abgeschlossen."); if (r) setHits(r.customers as typeof hits); }}>Suchen</button>
            </div>
            {hits.length > 0 && <ul className="space-y-1 text-sm">{hits.map((h) => <li key={h.id}><button type="button" className="underline" onClick={() => setCustomer({ id: h.id, name: h.name })}>{h.name}</button> <span className="text-dash-muted">{h.phone}</span></li>)}</ul>}
            <p className="text-xs text-dash-muted">Oder neuen Kunden erfassen:</p>
            <div className="grid grid-cols-2 gap-2">
              <input aria-label="Vorname" className={inputCls} placeholder="Vorname" value={nc.firstName} onChange={(e) => setNc({ ...nc, firstName: e.target.value })} />
              <input aria-label="Nachname" className={inputCls} placeholder="Nachname" value={nc.lastName} onChange={(e) => setNc({ ...nc, lastName: e.target.value })} />
              <input aria-label="Telefon" className={inputCls} placeholder="Telefon" value={nc.phone} onChange={(e) => setNc({ ...nc, phone: e.target.value })} />
              <input aria-label="E-Mail" className={inputCls} placeholder="E-Mail (optional)" value={nc.email} onChange={(e) => setNc({ ...nc, email: e.target.value })} />
            </div>
          </>)}
        </div>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <Field label="Bereich" htmlFor="na-aud"><select id="na-aud" className={inputCls} value={f.audience} onChange={(e) => setF({ ...f, audience: e.target.value, serviceIds: [] })}>{Object.entries(AUDIENCE_DE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Art" htmlFor="na-src"><select id="na-src" className={inputCls} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value, date: e.target.value === "walk_in" ? today : f.date })}><option value="telefon">Telefonisch</option><option value="walk_in">Laufkundschaft (heute)</option><option value="rueckruf">Aus Rückruf</option></select></Field>
          </div>
          <fieldset><legend className="mb-1 text-xs font-medium text-dash-muted">Leistungen</legend>
            <div className="grid max-h-40 grid-cols-1 gap-1 overflow-auto text-sm sm:grid-cols-2">{offered.map((s) => (
              <label key={s.id} className="inline-flex items-center gap-2"><input type="checkbox" checked={f.serviceIds.includes(s.id)} onChange={(e) => setF({ ...f, serviceIds: e.target.checked ? [...f.serviceIds, s.id].slice(0, 5) : f.serviceIds.filter((x) => x !== s.id) })} />{s.name}</label>
            ))}</div>
          </fieldset>
          <Field label="Mitarbeiter" htmlFor="na-emp"><select id="na-emp" className={inputCls} value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })}><option value="">– offen –</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Datum" htmlFor="na-date"><input id="na-date" type="date" className={inputCls} value={f.date} disabled={f.source === "walk_in"} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
            <Field label="Uhrzeit" htmlFor="na-time"><input id="na-time" type="time" className={inputCls} value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></Field>
            <Field label="Dauer (Min.)" htmlFor="na-dur"><input id="na-dur" inputMode="numeric" className={inputCls} value={f.duration} onChange={(e) => setF({ ...f, duration: e.target.value.replace(/\D/g, "") })} /></Field>
          </div>
          <Field label="Status" htmlFor="na-status"><select id="na-status" className={inputCls} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="confirmed">Direkt bestätigen</option><option value="requested">Als Anfrage vormerken</option></select></Field>
          {conflicts && (conflicts.length === 0 ? <p className="text-xs">✓ Keine Konflikte gefunden.</p> : <ul role="alert" className="space-y-1 text-xs">{conflicts.map((c, i) => <li key={i}>⚠ {c}</li>)}</ul>)}
        </div>
      </div>
      {toastNode}
    </Dialog>
  );
}


