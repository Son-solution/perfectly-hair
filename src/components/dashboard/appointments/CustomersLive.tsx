"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmDialog } from "@/components/dashboard/interactive";
import { Badge, Card, EmptyState, Field, Table, Td, Th, btn, inputCls, textareaCls } from "@/components/dashboard/ui";
import { useApi } from "@/components/dashboard/personal/useApi";
import type { ApptView, CustomerRow } from "@/features/appointments/repository";
import { AUDIENCE_DE, StatusPill, dayLabel, when } from "./shared";

type Detail = {
  customer: { id: string; firstName: string; lastName: string; phone: string | null; email: string | null; source: string; legalBasis: string; privacyVersion: string | null;
    legalRecordedAt: string; marketingConsentAt: string | null; marketingSource: string | null; marketingWithdrawnAt: string | null; anonymizedAt: string | null; createdAt: string };
  appointments: ApptView[];
  notes: { id: string; text: string; at: string }[];
  duplicates: { id: string; name: string; phone: string | null; reason: string }[];
} | null;

const LEGAL_DE: Record<string, string> = { vertragsanbahnung: "Vertragsanbahnung (Art. 6 Abs. 1 lit. b DSGVO)", einwilligung: "Einwilligung (Art. 6 Abs. 1 lit. a)", berechtigtes_interesse: "Berechtigtes Interesse (Art. 6 Abs. 1 lit. f)" };

/** Customer management with real data: server-side search + pagination, profile, history, GDPR tools. */
export function CustomersLive({ rows, total, page, pageSize, query, detail, canNotes }: {
  rows: CustomerRow[]; total: number; page: number; pageSize: number; query: string; detail: Detail; canNotes: boolean;
}) {
  const router = useRouter();
  const [q, setQ] = useState(query);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const href = (p: Record<string, string | number | undefined>) => {
    const u = new URLSearchParams();
    const merged = { q: query || undefined, seite: page > 1 ? page : undefined, kunde: detail?.customer.id, ...p };
    for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "" && v !== 1) u.set(k, String(v));
    return `/admin/customers${u.size ? `?${u}` : ""}`;
  };
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <Card padded={false}>
        <form className="flex gap-2 border-b border-dash-border p-4" onSubmit={(e) => { e.preventDefault(); router.push(href({ q, seite: undefined, kunde: undefined })); }}>
          <input aria-label="Kunden suchen" className={inputCls} placeholder="Name, Telefon oder E-Mail" value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="submit" className={btn("secondary")}>Suchen</button>
        </form>
        {rows.length === 0 ? <div className="p-5"><EmptyState title={query ? "Keine Treffer" : "Noch keine Kunden"} text={query ? undefined : "Kunden entstehen mit Online-Anfragen oder neuen Terminen."} /></div> : (
          <Table label="Kunden">
            <thead><tr><Th>Name</Th><Th>Kontakt</Th><Th>Termine</Th></tr></thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} className={detail?.customer.id === c.id ? "bg-dash-raised" : "hover:bg-dash-raised"}>
                  <Td><Link className="font-medium underline-offset-4 hover:underline" href={href({ kunde: c.id })}>{c.lastName}, {c.firstName}</Link>
                    {c.anonymizedAt && <Badge tone="muted" className="ml-2">anonymisiert</Badge>}{c.audience && <span className="block text-xs text-dash-muted">{AUDIENCE_DE[c.audience]}</span>}</Td>
                  <Td className="text-xs">{c.phone ?? "–"}<span className="block text-dash-muted">{c.email ?? ""}</span></Td>
                  <Td className="tabular-nums">{c.appointmentCount}{c.lastVisit && <span className="block text-xs text-dash-muted">zuletzt {dayLabel(c.lastVisit.slice(0, 10), { day: "2-digit", month: "2-digit", year: "numeric" })}</span>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <div className="flex items-center justify-between border-t border-dash-border p-3 text-xs text-dash-muted">
          <span>{total} Kunde{total === 1 ? "" : "n"}</span>
          <span className="flex gap-2">
            {page > 1 && <Link className={btn("secondary", "sm")} href={href({ seite: page - 1, kunde: undefined })}>Zurück</Link>}
            <span className="self-center">Seite {page} / {pages}</span>
            {page < pages && <Link className={btn("secondary", "sm")} href={href({ seite: page + 1, kunde: undefined })}>Weiter</Link>}
          </span>
        </div>
      </Card>
      {detail ? <CustomerDetail d={detail} canNotes={canNotes} /> : <Card><EmptyState title="Kunden auswählen" text="Profil, Termine und Datenschutz-Angaben erscheinen hier." /></Card>}
    </div>
  );
}

function CustomerDetail({ d, canNotes }: { d: NonNullable<Detail>; canNotes: boolean }) {
  const c = d.customer;
  const [f, setF] = useState({ firstName: c.firstName, lastName: c.lastName, phone: c.phone ?? "", email: c.email ?? "" });
  const [note, setNote] = useState("");
  const [merge, setMerge] = useState<string | null>(null);
  const [anon, setAnon] = useState(false);
  const { run, busy, toastNode } = useApi();
  const A = (x: string) => `/api/termine/${x}`;
  const locked = !!c.anonymizedAt;
  return (
    <div className="space-y-6">
      <Card title={`${c.firstName} ${c.lastName}`} description={`Kunde seit ${new Date(c.createdAt).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })}`}
        action={!locked && <button type="button" className={btn("primary", "sm")} disabled={busy !== null} onClick={() => run(A("kunde-speichern"), { id: c.id, ...f }, "Kundendaten gespeichert.")}>Speichern</button>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Vorname" htmlFor="cu-first"><input id="cu-first" className={inputCls} disabled={locked} value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} /></Field>
          <Field label="Nachname" htmlFor="cu-last"><input id="cu-last" className={inputCls} disabled={locked} value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} /></Field>
          <Field label="Telefon" htmlFor="cu-phone"><input id="cu-phone" className={inputCls} disabled={locked} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="E-Mail" htmlFor="cu-mail"><input id="cu-mail" className={inputCls} disabled={locked} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        </div>
      </Card>
      <Card title="Datenschutz">
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <dt className="text-dash-muted">Rechtsgrundlage</dt><dd>{LEGAL_DE[c.legalBasis] ?? c.legalBasis}</dd>
          <dt className="text-dash-muted">Hinweis-Version</dt><dd>{c.privacyVersion ?? "–"} · erfasst {new Date(c.legalRecordedAt).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })}</dd>
          <dt className="text-dash-muted">Werbeeinwilligung</dt>
          <dd>{c.marketingConsentAt ? `ja, seit ${new Date(c.marketingConsentAt).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })} (${c.marketingSource ?? "–"})` : c.marketingWithdrawnAt ? `widerrufen am ${new Date(c.marketingWithdrawnAt).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })}` : "nein"}</dd>
        </dl>
        {!locked && (
          <div className="mt-4 flex flex-wrap gap-2">
            {c.marketingConsentAt && <button type="button" className={btn("secondary", "sm")} disabled={busy !== null} onClick={() => run(A("marketing-widerruf"), { id: c.id }, "Werbeeinwilligung widerrufen.")}>Einwilligung widerrufen</button>}
            <button type="button" className={btn("danger", "sm")} onClick={() => setAnon(true)}>Anonymisieren (Löschwunsch)</button>
          </div>
        )}
      </Card>
      {d.duplicates.length > 0 && !locked && (
        <Card title="Mögliche Dubletten" description="Zusammenführen überträgt Termine und Notizen auf dieses Profil; das andere wird anonymisiert.">
          <ul className="space-y-2 text-sm">{d.duplicates.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center justify-between gap-2"><span>{x.name} · {x.phone ?? "–"} <span className="text-dash-muted">({x.reason})</span></span>
              <button type="button" className={btn("secondary", "sm")} onClick={() => setMerge(x.id)}>In dieses Profil übernehmen</button></li>
          ))}</ul>
        </Card>
      )}
      <Card title="Termine" padded={false}>
        {d.appointments.length === 0 ? <div className="p-5"><EmptyState title="Keine Termine" /></div> : (
          <ul className="divide-y divide-dash-border text-sm">{d.appointments.map((a) => { const w = when(a); return (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
              <span>{w.date ? dayLabel(w.date, { day: "2-digit", month: "2-digit", year: "numeric" }) : "–"} {w.time} · {a.services.map((s) => s.name).join(", ")}{a.employeeName ? ` · ${a.employeeName}` : ""}</span>
              <StatusPill status={a.status} />
            </li>); })}</ul>
        )}
      </Card>
      {canNotes && (
        <Card title="Interne Notizen" description="Nur für berechtigte Personen. Keine Gesundheitsdaten eintragen.">
          {!locked && <div className="mb-3 space-y-2">
            <textarea aria-label="Neue Notiz" rows={2} className={textareaCls} value={note} onChange={(e) => setNote(e.target.value)} />
            <button type="button" className={btn("secondary", "sm")} disabled={busy !== null || note.trim().length < 2} onClick={async () => { if (await run(A("kunde-notiz"), { id: c.id, text: note }, "Notiz gespeichert.")) setNote(""); }}>Notiz hinzufügen</button>
          </div>}
          {d.notes.length === 0 ? <p className="text-sm text-dash-muted">Keine Notizen.</p> : <ul className="space-y-2 text-sm">{d.notes.map((n) => <li key={n.id}><span className="block text-xs text-dash-muted">{new Date(n.at).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}</span>{n.text}</li>)}</ul>}
        </Card>
      )}
      <ConfirmDialog open={merge !== null} onClose={() => setMerge(null)} requireReason title="Profile zusammenführen" confirmLabel="Zusammenführen"
        onConfirm={(reason) => { const id = merge; setMerge(null); if (id) run(A("zusammenfuehren"), { keepId: c.id, removeId: id, reason }, "Profile zusammengeführt."); }} />
      <ConfirmDialog open={anon} onClose={() => setAnon(false)} requireReason title="Kunden anonymisieren" confirmLabel="Anonymisieren"
        description="Name, Telefon, E-Mail und Notizen werden entfernt. Termine und Preise bleiben ohne Personenbezug für die Buchhaltung erhalten. Nicht umkehrbar."
        onConfirm={(reason) => { setAnon(false); run(A("anonymisieren"), { id: c.id, reason }, "Kunde anonymisiert."); }} />
      {toastNode}
    </div>
  );
}
