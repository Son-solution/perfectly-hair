"use client";

import { useState } from "react";
import { Tabs } from "@/components/dashboard/interactive";
import { Card, EmptyState, Field, SkeletonRows, Table, Td, Th, btn, inputCls } from "@/components/dashboard/ui";
import { REPORT_KINDS, type ReportKind, type ShapedReport } from "@/features/admin/report-shape";

type Filters = { kind: ReportKind; from: string; to: string; location: string; employee: string };

/** Admin → Berichte (connected): on-demand reports from the database, exports CSV/XLSX/PDF. */
export function ReportsLive({ kinds, initial, initialReport, locations, employees, today }: {
  kinds: ReportKind[]; initial: Filters; initialReport: ShapedReport | null;
  locations: { id: string; name: string }[]; employees: { id: string; name: string }[]; today: string;
}) {
  const [f, setF] = useState(initial);
  const [report, setReport] = useState<ShapedReport | null>(initialReport);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qs = (x: Filters, format: string) => new URLSearchParams({ art: x.kind, von: x.from, bis: x.to, format, ...(x.location ? { standort: x.location } : {}), ...(x.employee ? { mitarbeiter: x.employee } : {}) }).toString();

  async function load(next: Filters) {
    setF(next); setLoading(true); setError(null);
    try {
      const res = await fetch(`/api/berichte?${qs(next, "json")}`, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; report?: ShapedReport; message?: string };
      if (!res.ok || !data.ok || !data.report) { setError(data.message ?? "Der Bericht konnte nicht geladen werden."); setReport(null); }
      else setReport(data.report);
    } catch { setError("Keine Verbindung."); } finally { setLoading(false); }
  }
  const preset = (p: "monat" | "vormonat" | "jahr") => {
    const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
    if (p === "monat") return { from: `${today.slice(0, 7)}-01`, to: today };
    if (p === "jahr") return { from: `${y}-01-01`, to: today };
    const pm = m === 1 ? 12 : m - 1, py = m === 1 ? y - 1 : y;
    const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
    return { from: `${py}-${String(pm).padStart(2, "0")}-01`, to: `${py}-${String(pm).padStart(2, "0")}-${last}` };
  };
  const usesEmployee = ["termine", "leistungen", "mitarbeiter", "arbeitszeit", "abwesenheiten", "lohn"].includes(f.kind);
  const usesLocation = !["bewerbungen", "lohn"].includes(f.kind);

  return (
    <>
      <Tabs label="Berichte" value={f.kind} onChange={(k) => load({ ...f, kind: k as ReportKind })} tabs={REPORT_KINDS.filter((k) => kinds.includes(k.id)).map((k) => ({ id: k.id, label: k.label }))} />
      <Card className="mt-4">
        <div className="grid gap-3 md:grid-cols-[1fr_1fr_1fr_1fr_auto] md:items-end">
          <Field label="Von" htmlFor="r-from"><input id="r-from" type="date" className={inputCls} value={f.from} max={f.to} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          <Field label="Bis" htmlFor="r-to"><input id="r-to" type="date" className={inputCls} value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
          {locations.length > 1 && usesLocation ? (
            <Field label="Standort" htmlFor="r-loc"><select id="r-loc" className={inputCls} value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })}><option value="">Alle Standorte</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
          ) : <div className="hidden md:block" />}
          {usesEmployee && employees.length > 0 ? (
            <Field label="Mitarbeiter" htmlFor="r-emp"><select id="r-emp" className={inputCls} value={f.employee} onChange={(e) => setF({ ...f, employee: e.target.value })}><option value="">Alle</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field>
          ) : <div className="hidden md:block" />}
          <button type="button" className={btn("primary")} disabled={loading} onClick={() => load(f)}>Anzeigen</button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2 text-xs">
          <button type="button" className={btn("ghost", "sm")} onClick={() => load({ ...f, ...preset("monat") })}>Dieser Monat</button>
          <button type="button" className={btn("ghost", "sm")} onClick={() => load({ ...f, ...preset("vormonat") })}>Letzter Monat</button>
          <button type="button" className={btn("ghost", "sm")} onClick={() => load({ ...f, ...preset("jahr") })}>Dieses Jahr</button>
          <span className="ml-auto flex flex-wrap gap-2">
            {(["csv", "xlsx", "pdf"] as const).map((x) => <a key={x} className={btn("secondary", "sm")} href={`/api/berichte?${qs(f, x)}`}>{x.toUpperCase()}</a>)}
          </span>
        </div>
        <p className="mt-2 text-xs text-dash-muted">Exporte werden bei Abruf erzeugt, nicht gespeichert, und im Zugriffsprotokoll vermerkt.</p>
      </Card>
      <div className="mt-4 space-y-4">
        {loading && <Card><SkeletonRows rows={4} /></Card>}
        {!loading && error && <Card><EmptyState title="Bericht nicht verfügbar" text={error} /></Card>}
        {!loading && !error && report && (
          <>
            {report.tables.map((t) => (
              <Card key={t.heading} title={t.heading}>
                {t.rows.length === 0 ? <EmptyState title="Keine Daten im Zeitraum" /> : (
                  <Table label={t.heading}>
                    <thead><tr>{t.columns.map((c, i) => <Th key={c} className={i ? "text-right" : undefined}>{c}</Th>)}</tr></thead>
                    <tbody>{t.rows.map((r, i) => <tr key={i}>{r.map((v, j) => <Td key={j} className={j ? "text-right tabular-nums" : undefined}>{v === null ? "–" : String(v)}</Td>)}</tr>)}</tbody>
                  </Table>
                )}
              </Card>
            ))}
            {report.notes.length > 0 && <div role="note" className="rounded-lg border border-dashed border-dash-muted bg-dash-raised px-4 py-3 text-xs text-dash-muted">{report.notes.map((n) => <p key={n}>{n}</p>)}</div>}
          </>
        )}
      </div>
    </>
  );
}
