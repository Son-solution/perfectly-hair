"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmDialog, Dialog, Tabs } from "@/components/dashboard/interactive";
import { Badge, Card, EmptyState, Field, Stat, Table, Td, Th, btn, inputCls, textareaCls } from "@/components/dashboard/ui";
import { useApi } from "@/components/dashboard/personal/useApi";
import {
  ACK_REQUIRED, BLOCKING, GROSS_KINDS, ITEM_DE, STATUS_DE, WARN_DE, eur, hours, monthLabel, parseEuroToCents,
  type Compensation, type ItemKind, type PayrollItem, type PayrollRecord,
} from "@/features/payroll/types";

type Detail = {
  employeeId: string; employeeName: string; current: PayrollRecord | null; versions: PayrollRecord[]; items: PayrollItem[]; compensation: Compensation[];
  agreements: { id: string; validFrom: string; validTo: string | null; rateBp: number; approvedAt: string | null; note: string | null }[];
  commissionPreview: Record<string, unknown> | null; minimumWage: { validFrom: string; hourlyCents: number; note: string }[];
  events: { recordId: string; action: string; at: string; note: string | null }[];
} | null;
type Props = {
  tab: "monat" | "einstellungen"; month: string; today: string; location: string;
  employees: { id: string; name: string; locationId: string | null; status: string }[]; records: PayrollRecord[]; accountClosed: Record<string, boolean>;
  locations: { id: string; name: string }[]; settings: { dualApproval: boolean; singleAdminMode: boolean; singleAdminReason: string | null; hourlyPayCredited: boolean };
  detail: Detail; selected: string | null; isOwner: boolean; canCommission: boolean; ownEmployeeId: string | null; userId: string;
  minimumWage: { validFrom: string; hourlyCents: number; note: string }[];
};
const A = (x: string) => `/api/lohn/${x}`;
const X = (q: string) => `/api/lohn/export?${q}`;
const TONE: Record<string, "solid" | "outline" | "dashed" | "muted"> = { entwurf: "dashed", in_pruefung: "outline", freigegeben: "outline", abgeschlossen: "solid", exportiert: "solid" };

/** Payroll preparation with real data (payroll.view; actions payroll.manage + MFA). */
export function PayrollAdminLive(p: Props) {
  const router = useRouter();
  const { run, busy, toastNode } = useApi();
  const href = (o: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    const merged = { bereich: p.tab === "monat" ? undefined : p.tab, monat: p.month.slice(0, 7), mitarbeiter: p.selected ?? undefined, standort: p.location || undefined, ...o };
    for (const [k, v] of Object.entries(merged)) if (v) u.set(k, v);
    return `/admin/payroll${u.size ? `?${u}` : ""}`;
  };
  const emps = p.employees.filter((e) => !p.location || e.locationId === p.location);
  const rec = (id: string) => p.records.find((r) => r.employeeId === id) ?? null;
  const total = emps.reduce((s, e) => s + (rec(e.id)?.preliminaryGrossCents ?? 0), 0);
  const q = `monat=${p.month}`;
  return (
    <>
      <p role="note" className="mb-4 rounded-md border border-dashed border-dash-muted p-3 text-xs">
        <strong>Lohnvorbereitung – keine Lohnabrechnung.</strong> Vorläufiges Bruttoentgelt aus abgeschlossenen Arbeitszeitkonten, zur Prüfung durch die Lohnbuchhaltung.
        Keine Lohnsteuer, keine Sozialversicherung, kein Nettoentgelt, keine Meldungen.
      </p>
      <div className="mb-4 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <Tabs label="Bereich" value={p.tab} onChange={(id) => router.push(href({ bereich: id === "monat" ? undefined : id }))}
          tabs={[{ id: "monat", label: "Monat" }, { id: "einstellungen", label: "Regeln & Mindestlohn" }]} />
        <div className="flex flex-wrap gap-2">
          <input aria-label="Monat" type="month" className={`${inputCls} w-44`} value={p.month.slice(0, 7)} max={p.today.slice(0, 7)} onChange={(e) => e.target.value && router.push(href({ monat: e.target.value, mitarbeiter: undefined }))} />
          {p.locations.length > 1 && (
            <select aria-label="Standort" className={`${inputCls} w-48`} value={p.location} onChange={(e) => router.push(href({ standort: e.target.value || undefined }))}>
              <option value="">Alle Standorte</option>{p.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          )}
        </div>
      </div>
      {p.tab === "einstellungen" ? <SettingsTab {...p} /> : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
            <Stat label="Vorläufiges Brutto gesamt" value={eur(total)} hint={monthLabel(p.month)} emphasis />
            <Stat label="Vorbereitet" value={`${p.records.length} / ${emps.length}`} hint="aktuelle Versionen" />
            <Stat label="Abgeschlossen" value={p.records.filter((r) => r.status === "abgeschlossen" || r.status === "exportiert").length} />
            <Stat label="Mit Hinweisen" value={p.records.filter((r) => r.warnings.length || r.reviewRequired).length} />
          </div>
          <Card className="mb-4" title={`Übersicht ${monthLabel(p.month)}`} padded={false}
            action={<div className="flex flex-wrap gap-2">
              <button type="button" className={btn("primary", "sm")} disabled={!!busy} onClick={async () => {
                const r = await run(A("monat-vorbereiten"), { month: p.month }, "Lohnvorbereitung berechnet");
                const skip = (r?.result as { uebersprungen?: { name: string; grund: string }[] } | undefined)?.uebersprungen ?? [];
                if (skip.length) window.alert(`Übersprungen:\n${skip.map((x) => `${x.name}: ${x.grund}`).join("\n")}`);
              }}>Alle vorbereiten</button>
              <a className={btn("ghost", "sm")} href={X(`art=monat&format=xlsx&${q}`)}>Excel</a>
              <a className={btn("ghost", "sm")} href={X(`art=monat&format=pdf&${q}`)}>PDF</a>
              <a className={btn("ghost", "sm")} href={X(`art=posten&format=xlsx&${q}`)}>Posten (Excel)</a>
              <a className={btn("secondary", "sm")} href={X(`art=uebergabe&format=csv&${q}`)} title="Nur abgeschlossene Vorbereitungen; werden als exportiert markiert">Übergabe Lohnbuchhaltung (CSV)</a>
            </div>}>
            <Table label="Lohnvorbereitung">
              <thead><tr><Th>Mitarbeiter</Th><Th>Zeitkonto</Th><Th>Status</Th><Th>Art</Th><Th>Bezahlte Std.</Th><Th>Vorläufiges Brutto</Th><Th>Hinweise</Th></tr></thead>
              <tbody>
                {emps.map((e) => {
                  const r = rec(e.id);
                  return (
                    <tr key={e.id} className={p.selected === e.id ? "bg-dash-raised" : "hover:bg-dash-raised"}>
                      <Td><Link className="font-medium underline-offset-4 hover:underline" href={href({ mitarbeiter: e.id })}>{e.name}</Link></Td>
                      <Td>{p.accountClosed[e.id] ? <Badge tone="solid">abgeschlossen</Badge> : <Badge tone="muted">offen</Badge>}</Td>
                      <Td>{r ? <Badge tone={TONE[r.status]}>{STATUS_DE[r.status]}{r.version > 1 ? ` · v${r.version}` : ""}</Badge> : "–"}</Td>
                      <Td>{r?.payType === "festgehalt" ? "Festgehalt" : r?.payType === "stundenlohn" ? "Stundenlohn" : "–"}</Td>
                      <Td className="tabular-nums">{r ? hours(r.payableSec) : "–"}</Td>
                      <Td className="tabular-nums">{r ? eur(r.preliminaryGrossCents) : "–"}</Td>
                      <Td className="text-xs">{r ? (r.reviewRequired ? "Prüfung erforderlich" : r.warnings.length ? `${r.warnings.length} Hinweis(e)` : "–") : ""}</Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </Card>
          {p.detail ? <EmployeeDetail key={`${p.detail.employeeId}-${p.month}`} d={p.detail} month={p.month} ownEmployeeId={p.ownEmployeeId} canCommission={p.canCommission}
            accountClosed={!!p.accountClosed[p.detail.employeeId]} userId={p.userId} singleAdmin={p.settings.singleAdminMode} />
            : <Card><EmptyState title="Mitarbeiter auswählen" text="Berechnung, Posten, Freigabe und Vergütungsvereinbarungen erscheinen hier." /></Card>}
        </>
      )}
      {toastNode}
    </>
  );
}

function EmployeeDetail({ d, month, ownEmployeeId, canCommission, accountClosed, userId, singleAdmin }: {
  d: NonNullable<Detail>; month: string; ownEmployeeId: string | null; canCommission: boolean; accountClosed: boolean; userId: string; singleAdmin: boolean;
}) {
  const { run, busy, toastNode } = useApi();
  const r = d.current;
  const own = d.employeeId === ownEmployeeId;
  const [item, setItem] = useState<{ kind: ItemKind; amount: string; reason: string; legal: string; visible: boolean; note: string } | null>(null);
  const [approve, setApprove] = useState(false);
  const [back, setBack] = useState(false);
  const [reopen, setReopen] = useState(false);
  const [comp, setComp] = useState(false);
  const [ot, setOt] = useState(String(Math.floor((r?.overtimePaidSec ?? 0) / 60)));
  const blocking = (r?.warnings ?? []).filter((w) => BLOCKING.includes(w));
  const needsAck = (r?.warnings ?? []).some((w) => ACK_REQUIRED.includes(w)) || singleAdmin && !!r && (r.preparedBy === userId);
  const q = `monat=${month}&mitarbeiter=${d.employeeId}`;
  return (
    <Card title={`${d.employeeName} · ${monthLabel(month)}`} description={r ? `${STATUS_DE[r.status]} · Version ${r.version}${r.calculatedAt ? ` · berechnet ${new Date(r.calculatedAt).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}` : ""}` : "Noch nicht vorbereitet"}
      action={<div className="flex flex-wrap gap-2">
        <a className={btn("ghost", "sm")} href={X(`art=mitarbeiter&format=pdf&${q}`)}>PDF</a>
        <a className={btn("ghost", "sm")} href={X(`art=mitarbeiter&format=xlsx&${q}`)}>Excel</a>
        <a className={btn("ghost", "sm")} href={X(`art=zeiten&format=xlsx&${q}`)}>Arbeitszeiten</a>
      </div>}>
      {own && <p className="mb-3 rounded-md bg-dash-raised p-3 text-xs">Eigene Lohnvorbereitung: Bearbeitung und Freigabe nur durch eine andere berechtigte Person.</p>}
      <div className="mb-4 flex flex-wrap gap-2">
        {(!r || r.status === "entwurf") && <button type="button" className={btn("secondary", "sm")} disabled={own || !accountClosed || !!busy}
          title={!accountClosed ? "Erst nach Abschluss des Arbeitszeitkontos" : undefined}
          onClick={() => run(A("vorbereiten"), { employeeId: d.employeeId, month }, "Berechnet")}>{r ? "Neu berechnen" : "Vorbereiten"}</button>}
        {r?.status === "entwurf" && <button type="button" className={btn("primary", "sm")} disabled={own || blocking.length > 0 || !!busy} onClick={() => run(A("einreichen"), { id: r.id }, "Zur Prüfung gegeben")}>Zur Prüfung geben</button>}
        {r?.status === "in_pruefung" && <button type="button" className={btn("primary", "sm")} disabled={own || r.reviewRequired || !!busy} onClick={() => setApprove(true)}>{r.approvedBy ? "Zweite Freigabe …" : "Freigeben …"}</button>}
        {r && (r.status === "in_pruefung" || r.status === "freigegeben") && <button type="button" className={btn("ghost", "sm")} disabled={own} onClick={() => setBack(true)}>Zurück in Entwurf</button>}
        {r?.status === "freigegeben" && <button type="button" className={btn("primary", "sm")} disabled={own || r.reviewRequired || !!busy} onClick={() => run(A("abschliessen"), { id: r.id }, "Abgeschlossen – unveränderlich")}>Abschließen</button>}
        {r && (r.status === "abgeschlossen" || r.status === "exportiert") && !r.releasedAt && <button type="button" className={btn("secondary", "sm")} disabled={!!busy} onClick={() => run(A("mitarbeiter-freigeben"), { id: r.id }, "Für den Mitarbeiter sichtbar")}>Für Mitarbeiter freigeben</button>}
        {r && (r.status === "abgeschlossen" || r.status === "exportiert") && <button type="button" className={btn("ghost", "sm")} disabled={own} onClick={() => setReopen(true)}>Neue Version …</button>}
      </div>
      {r?.reviewRequired && <p className="mb-3 rounded-md border border-dash-strong p-3 text-sm">⚠ {r.reviewReason}</p>}
      {r && r.warnings.length > 0 && (
        <ul className="mb-4 space-y-1 text-xs">{r.warnings.map((w) => <li key={w} className="rounded-md bg-dash-raised px-3 py-1.5">{BLOCKING.includes(w) ? "⛔ " : "⚠ "}{WARN_DE[w] ?? w}</li>)}</ul>
      )}
      {r && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-5">
            <Stat label="Soll" value={hours(r.scheduledSec)} />
            <Stat label="Ist (gearbeitet)" value={hours(r.workedSec)} />
            <Stat label="Gutschriften" value={hours(r.creditedSec)} hint="bezahlte Abwesenheit" />
            <Stat label="Bezahlte Stunden" value={hours(r.payableSec)} hint={r.payType === "festgehalt" ? "Information – Festgehalt" : "Stundenlohn-Basis"} />
            <Stat label="Zeitsaldo Monat" value={hours(r.balanceSec)} hint="keine Kürzung" />
          </div>
          <dl className="mb-4 grid gap-2 text-sm md:grid-cols-2">
            <div className="rounded-md border border-dash-border p-3">
              <dt className="text-xs text-dash-muted">Berechnung</dt>
              {r.groups.map((g, i) => (
                <dd key={i} className="flex justify-between gap-3 tabular-nums">
                  <span>{g.art === "festgehalt" ? `Festgehalt ${eur(Number(g.monatsgehalt_cents))} × ${String(g.tage)}/${String(g.monatstage)} Tage` : `${hours(Number(g.sekunden))} × ${eur(Number(g.stundensatz_cents))}`} <span className="text-dash-muted">({String(g.von)} – {String(g.bis)})</span></span>
                  <span>{eur(Number(g.betrag_cents))}</span>
                </dd>
              ))}
              <dd className="flex justify-between"><span>Überstundenvergütung ({hours(r.overtimePaidSec)}{r.overtimeRateCents !== null ? ` × ${eur(r.overtimeRateCents)}` : ""})</span><span className="tabular-nums">{eur(r.overtimeCents)}</span></dd>
              <dd className="flex justify-between"><span>Zulagen brutto</span><span className="tabular-nums">{eur(r.grossItemsCents)}</span></dd>
              <dd className="mt-1 flex justify-between border-t border-dash-border pt-1 font-semibold"><span>Vorläufiges Bruttoentgelt</span><span className="tabular-nums">{eur(r.preliminaryGrossCents)}</span></dd>
            </div>
            <div className="rounded-md border border-dash-border p-3">
              <dt className="text-xs text-dash-muted">Nettoseitig (zur Prüfung durch die Lohnbuchhaltung)</dt>
              <dd className="flex justify-between"><span>Vorschüsse (bereits ausgezahlt)</span><span className="tabular-nums">{eur(r.advancesCents)}</span></dd>
              <dd className="flex justify-between"><span>Abzüge (mit Rechtsgrundlage)</span><span className="tabular-nums">{eur(r.deductionsCents)}</span></dd>
              <dd className="flex justify-between"><span>Sonstige Nettopositionen</span><span className="tabular-nums">{eur(r.otherNetCents)}</span></dd>
              {r.status === "entwurf" && (
                <dd className="mt-3 border-t border-dash-border pt-2 text-xs">
                  <p>Freigegebene Überstunden: <strong>{hours(r.approvedOvertimeSec)}</strong>{r.overtimeRateCents === null ? " – keine Vergütungsvereinbarung, bleiben im Zeitkonto." : ""}</p>
                  {r.overtimeRateCents !== null && r.approvedOvertimeSec > 0 && (
                    <div className="mt-2 flex gap-2">
                      <input aria-label="Zu vergütende Minuten" type="number" min={0} max={Math.floor(r.approvedOvertimeSec / 60)} className={`${inputCls} w-28`} value={ot} onChange={(e) => setOt(e.target.value)} />
                      <button type="button" className={btn("secondary", "sm")} disabled={own || !!busy} onClick={() => run(A("ueberstunden"), { id: r.id, minutes: Number(ot) || 0 }, "Überstundenvergütung gesetzt")}>Minuten vergüten</button>
                    </div>
                  )}
                  <p className="mt-1 text-dash-muted">{r.payType === "stundenlohn" ? "Stundenlohn: Überstunden sind bereits in den bezahlten Stunden – vergütet wird nur der vereinbarte Zuschlag." : "Vergütete Überstunden werden beim Abschluss aus dem Zeitkonto ausgebucht."}</p>
                </dd>
              )}
            </div>
          </dl>
        </>
      )}

      <section className="mb-4">
        <div className="mb-2 flex items-center justify-between">
          <p className="text-xs font-medium text-dash-muted">Posten: Boni, Provisionen, Vorschüsse, Abzüge</p>
          {(!r || r.status === "entwurf") && <button type="button" className={btn("secondary", "sm")} disabled={own} onClick={() => setItem({ kind: "leistungsbonus", amount: "", reason: "", legal: "", visible: true, note: "" })}>+ Posten</button>}
        </div>
        {d.items.length === 0 ? <p className="text-sm text-dash-muted">Keine Posten.</p> : (
          <ul className="divide-y divide-dash-border rounded-md border border-dash-border text-sm">
            {d.items.map((i) => (
              <li key={i.id} className={`flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-center sm:justify-between ${i.voidedAt ? "opacity-50 line-through" : ""}`}>
                <div><p>{ITEM_DE[i.kind]} · <strong className="tabular-nums">{eur(i.amountCents)}</strong>{GROSS_KINDS.includes(i.kind) ? " (brutto)" : " (netto)"}</p>
                  <p className="text-xs text-dash-muted">{i.reason}{i.legalBasis ? ` · Grundlage: ${i.legalBasis}` : ""}{i.needsReview ? " · fachliche Prüfung" : ""}{i.internalNote ? ` · intern: ${i.internalNote}` : ""}</p></div>
                <div className="flex shrink-0 gap-2">
                  {!i.voidedAt && !i.approvedAt && <button type="button" className={btn("secondary", "sm")} disabled={own || !!busy || (i.createdBy === userId && !singleAdmin)}
                    title={i.createdBy === userId && !singleAdmin ? "Freigabe durch eine andere Person" : undefined}
                    onClick={() => { const note = i.createdBy === userId ? window.prompt("Begründung für die Einzelfreigabe (mind. 10 Zeichen)") ?? "" : ""; void run(A("posten-freigeben"), { id: i.id, note: note || undefined }, "Posten freigegeben"); }}>Freigeben</button>}
                  {i.approvedAt && !i.voidedAt && <Badge tone="solid">freigegeben</Badge>}
                  {!i.voidedAt && (!r || r.status === "entwurf") && <button type="button" className={btn("ghost", "sm")} disabled={own}
                    onClick={() => { const why = window.prompt("Begründung für die Stornierung"); if (why) void run(A("posten-stornieren"), { id: i.id, reason: why }, "Posten storniert"); }}>Stornieren</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mb-4 grid gap-4 lg:grid-cols-2">
        <div>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-xs font-medium text-dash-muted">Vergütungsvereinbarungen (Historie)</p>
            <button type="button" className={btn("secondary", "sm")} disabled={own} onClick={() => setComp(true)}>+ Neue Version</button>
          </div>
          <ul className="space-y-1 text-sm">
            {d.compensation.map((c) => (
              <li key={c.id} className="rounded-md bg-dash-raised px-3 py-2">
                {c.payType === "festgehalt" ? `Festgehalt ${eur(c.monthlySalaryCents)}/Monat` : `Stundenlohn ${eur(c.hourlyRateCents)}/Std.`}
                {c.overtimeRateCents !== null ? ` · Überstunden ${eur(c.overtimeRateCents)}/Std.` : ""}{c.contractSecondsMonth ? ` · ${hours(c.contractSecondsMonth)} Std./Monat` : ""}
                <span className="block text-xs text-dash-muted">ab {c.validFrom}{c.validTo ? ` bis ${c.validTo}` : ""}{c.reference ? ` · ${c.reference}` : ""}</span>
              </li>
            ))}
            {d.compensation.length === 0 && <li className="text-dash-muted">Keine Vereinbarung – bitte gemäß Arbeitsvertrag erfassen.</li>}
          </ul>
        </div>
        <div>
          <p className="mb-2 text-xs font-medium text-dash-muted">Provisionen (vorbereitet)</p>
          {d.agreements.map((a) => (
            <p key={a.id} className="mb-1 rounded-md bg-dash-raised px-3 py-2 text-sm">{(a.rateBp / 100).toLocaleString("de-DE")} % auf Leistungen (Katalogpreise) ab {a.validFrom}
              {a.approvedAt ? <Badge tone="solid" className="ml-2">freigegeben</Badge> : canCommission
                ? <button type="button" className={`${btn("secondary", "sm")} ml-2`} onClick={() => run(A("provision-freigeben"), { id: a.id }, "Provisionsvereinbarung freigegeben")}>Freigeben</button>
                : <Badge tone="dashed" className="ml-2">wartet auf Inhaber</Badge>}</p>
          ))}
          {d.commissionPreview && d.commissionPreview.vereinbarung === true
            ? <p className="text-xs">Vorschlag: {eur(Number(d.commissionPreview.vorschlag_cents))} aus {eur(Number(d.commissionPreview.basis_cents))} – {String(d.commissionPreview.hinweis)}</p>
            : <p className="text-xs text-dash-muted">Ohne freigegebene Vereinbarung wird keine Provision berechnet.</p>}
          <button type="button" className={`${btn("ghost", "sm")} mt-2`} disabled={own} onClick={() => {
            const pct = window.prompt("Provisionssatz in Prozent (z. B. 5 oder 2,5) – nur laut Vertrag"); if (!pct) return;
            const m = pct.trim().replace(",", ".").match(/^(\d{1,3})(?:\.(\d{1,2}))?$/); if (!m) return;
            const bp = Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
            void run(A("provision-anlegen"), { employeeId: d.employeeId, validFrom: month, rateBp: bp }, "Vereinbarung angelegt – Freigabe durch den Inhaber");
          }}>+ Provisionsvereinbarung</button>
        </div>
      </section>

      {d.versions.length > 0 && (
        <section>
          <p className="mb-2 text-xs font-medium text-dash-muted">Versionen & Verlauf</p>
          <ul className="space-y-1 text-xs">
            {d.versions.map((v) => (
              <li key={v.id}>v{v.version}: {STATUS_DE[v.status]} · {eur(v.preliminaryGrossCents)}{v.supersededAt ? " · ersetzt" : ""}{v.reopenReason ? ` · Grund: ${v.reopenReason}` : ""}
                <ul className="ml-4 text-dash-muted">{d.events.filter((e) => e.recordId === v.id).map((e, i) => <li key={i}>{new Date(e.at).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })} · {e.action}{e.note ? ` – ${e.note}` : ""}</li>)}</ul>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Dialog open={!!item} onClose={() => setItem(null)} title="Posten erfassen" description="Betrag, Begründung und Freigabe durch eine zweite Person sind Pflicht. Abzüge nur mit Rechts- oder Vertragsgrundlage."
        footer={<>
          <button type="button" className={btn("ghost")} onClick={() => setItem(null)}>Abbrechen</button>
          <button type="button" className={btn("primary")} disabled={!item || parseEuroToCents(item.amount) === null || item.reason.trim().length < 5 || (item.kind === "abzug" && item.legal.trim().length < 10) || !!busy}
            onClick={async () => {
              if (!item) return;
              const ok = await run(A("posten"), { employeeId: d.employeeId, month, kind: item.kind, amountCents: parseEuroToCents(item.amount), reason: item.reason,
                legalBasis: item.legal || undefined, visible: item.visible, internalNote: item.note || undefined }, "Posten erfasst – Freigabe ausstehend");
              if (ok) setItem(null);
            }}>Erfassen</button>
        </>}>
        {item && (
          <div className="grid gap-3 text-sm sm:grid-cols-2">
            <Field label="Art" htmlFor="pi-kind"><select id="pi-kind" className={inputCls} value={item.kind} onChange={(e) => setItem({ ...item, kind: e.target.value as ItemKind })}>
              {(Object.keys(ITEM_DE) as ItemKind[]).map((k) => <option key={k} value={k}>{ITEM_DE[k]}</option>)}</select></Field>
            <Field label="Betrag in €" hint={item.kind === "korrektur_vorperiode" || item.kind === "sonstige_netto" ? "+/−, z. B. -25,00" : "positiv, z. B. 50,00"} htmlFor="pi-amt">
              <input id="pi-amt" inputMode="decimal" className={inputCls} value={item.amount} onChange={(e) => setItem({ ...item, amount: e.target.value })} /></Field>
            <div className="sm:col-span-2"><Field label="Begründung (Pflicht)" htmlFor="pi-reason"><input id="pi-reason" className={inputCls} value={item.reason} onChange={(e) => setItem({ ...item, reason: e.target.value })} /></Field></div>
            {(item.kind === "abzug" || item.kind === "korrektur_vorperiode" || item.kind === "sonstige_netto") && (
              <div className="sm:col-span-2"><Field label={item.kind === "abzug" ? "Rechts- oder Vertragsgrundlage (Pflicht)" : "Grundlage (optional)"} hint="z. B. Vereinbarung vom …, § …" htmlFor="pi-legal">
                <input id="pi-legal" className={inputCls} value={item.legal} onChange={(e) => setItem({ ...item, legal: e.target.value })} /></Field></div>
            )}
            <div className="sm:col-span-2"><Field label="Interne Notiz (nie für Mitarbeiter sichtbar)" htmlFor="pi-note"><textarea id="pi-note" rows={2} className={textareaCls} value={item.note} onChange={(e) => setItem({ ...item, note: e.target.value })} /></Field></div>
            <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" checked={item.visible} onChange={(e) => setItem({ ...item, visible: e.target.checked })} /> In der Mitarbeiter-Übersicht anzeigen (nach Freigabe)</label>
            <p className="text-xs text-dash-muted sm:col-span-2">Keine Abzüge für Verspätung, negative Zeitsalden, fehlende Stempelungen, Kundenbeschwerden oder unentschuldigte Abwesenheit ohne ausdrückliche Rechtsgrundlage.</p>
          </div>
        )}
      </Dialog>
      <ConfirmDialog open={approve} onClose={() => setApprove(false)} requireReason={needsAck} reasonLabel={needsAck ? "Begründung (Pflicht, mind. 10 Zeichen)" : "Notiz (optional)"}
        title={r?.approvedBy ? "Zweite Freigabe" : "Freigeben"} description={singleAdmin ? "Ein-Personen-Modus aktiv: Freigabe nur mit MFA und Begründung; wird protokolliert." : "Freigabe durch eine andere Person als die vorbereitende (Vier-Augen-Prinzip)."}
        confirmLabel="Freigeben" onConfirm={(note) => { setApprove(false); if (r) void run(A("freigeben"), { id: r.id, note: note || undefined }, "Freigegeben"); }} />
      <ConfirmDialog open={back} onClose={() => setBack(false)} requireReason title="Zurück in den Entwurf?" description="Bisherige Freigaben werden zurückgesetzt." confirmLabel="Zurück in Entwurf"
        onConfirm={(reason) => { setBack(false); if (r) void run(A("zurueck"), { id: r.id, reason }, "Zurück im Entwurf"); }} />
      <ConfirmDialog open={reopen} onClose={() => setReopen(false)} requireReason reasonLabel="Begründung (Pflicht, mind. 10 Zeichen)" title="Neue Version öffnen?"
        description="Die abgeschlossene Version bleibt unverändert erhalten; die neue Version startet als Entwurf." confirmLabel="Neue Version"
        onConfirm={(reason) => { setReopen(false); if (r) void run(A("neu-eroeffnen"), { id: r.id, reason }, "Neue Version angelegt"); }} />
      <CompensationDialog open={comp} onClose={() => setComp(false)} employeeId={d.employeeId} month={month} />
      {toastNode}
    </Card>
  );
}

function CompensationDialog({ open, onClose, employeeId, month }: { open: boolean; onClose: () => void; employeeId: string; month: string }) {
  const { run, busy, toastNode } = useApi();
  const [f, setF] = useState({ validFrom: month, payType: "stundenlohn" as "stundenlohn" | "festgehalt", amount: "", overtime: "", hours: "", reference: "", note: "" });
  const cents = parseEuroToCents(f.amount);
  const ot = f.overtime.trim() ? parseEuroToCents(f.overtime) : null;
  const hm = f.hours.trim().match(/^(\d{1,3})(?::(\d{2}))?$/);
  return (
    <>
      <Dialog open={open} onClose={onClose} title="Neue Vergütungsvereinbarung" description="Nur Werte aus dem Arbeitsvertrag. Die bisherige Version endet automatisch am Vortag; abgeschlossene Monate bleiben unberührt."
        footer={<>
          <button type="button" className={btn("ghost")} onClick={onClose}>Abbrechen</button>
          <button type="button" className={btn("primary")} disabled={cents === null || cents < 0 || (f.overtime.trim() !== "" && ot === null) || (f.hours.trim() !== "" && !hm) || !!busy} onClick={async () => {
            const ok = await run(A("verguetung"), { employeeId, validFrom: f.validFrom, payType: f.payType, hourlyRateCents: f.payType === "stundenlohn" ? cents : null,
              monthlySalaryCents: f.payType === "festgehalt" ? cents : null, overtimeRateCents: ot, contractMinutesMonth: hm ? Number(hm[1]) * 60 + Number(hm[2] ?? 0) : null,
              reference: f.reference || undefined, note: f.note || undefined }, "Vergütung gespeichert");
            if (ok) onClose();
          }}>Speichern</button>
        </>}>
        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <Field label="Gültig ab" htmlFor="cp-from"><input id="cp-from" type="date" className={inputCls} value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} /></Field>
          <Field label="Art" htmlFor="cp-type"><select id="cp-type" className={inputCls} value={f.payType} onChange={(e) => setF({ ...f, payType: e.target.value as typeof f.payType })}>
            <option value="stundenlohn">Stundenlohn</option><option value="festgehalt">Festgehalt</option></select></Field>
          <Field label={f.payType === "stundenlohn" ? "Stundenlohn in €" : "Monatsgehalt in €"} htmlFor="cp-amt"><input id="cp-amt" inputMode="decimal" className={inputCls} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label="Überstundenvergütung €/Std. (optional)" hint={f.payType === "stundenlohn" ? "bei Stundenlohn: nur der Zuschlag" : "nur wenn vertraglich vereinbart"} htmlFor="cp-ot">
            <input id="cp-ot" inputMode="decimal" className={inputCls} value={f.overtime} onChange={(e) => setF({ ...f, overtime: e.target.value })} /></Field>
          <Field label="Vertragliche Stunden/Monat (optional)" hint="z. B. 160 oder 86:40" htmlFor="cp-h"><input id="cp-h" className={inputCls} value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} /></Field>
          <Field label="Vertragsreferenz (optional)" htmlFor="cp-ref"><input id="cp-ref" className={inputCls} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
          <div className="sm:col-span-2"><Field label="Individuelle Vereinbarung / Notiz" htmlFor="cp-note"><textarea id="cp-note" rows={2} className={textareaCls} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field></div>
        </div>
      </Dialog>
      {toastNode}
    </>
  );
}

function SettingsTab(p: Props) {
  const { run, busy, toastNode } = useApi();
  const [f, setF] = useState({ ...p.settings, singleAdminReason: p.settings.singleAdminReason ?? "" });
  const [mw, setMw] = useState({ validFrom: "", amount: "", note: "" });
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Freigaberegeln" description="Nur der Inhaber (Super-Admin) ändert diese Regeln. Jede Änderung wird protokolliert.">
        <div className="space-y-3 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.dualApproval} disabled={!p.isOwner} onChange={(e) => setF({ ...f, dualApproval: e.target.checked })} /> Zwei Freigaben durch zwei verschiedene Personen</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.singleAdminMode} disabled={!p.isOwner} onChange={(e) => setF({ ...f, singleAdminMode: e.target.checked })} /> Ein-Personen-Modus (nur wenn es keine zweite berechtigte Person gibt)</label>
          {f.singleAdminMode && <Field label="Begründung (Pflicht, mind. 10 Zeichen)" htmlFor="ps-r"><input id="ps-r" className={inputCls} disabled={!p.isOwner} value={f.singleAdminReason} onChange={(e) => setF({ ...f, singleAdminReason: e.target.value })} /></Field>}
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.hourlyPayCredited} disabled={!p.isOwner} onChange={(e) => setF({ ...f, hourlyPayCredited: e.target.checked })} /> Stundenlohn: bezahlte Abwesenheiten (Urlaub, Krankheit, Feiertag laut Zeiterfassungsregeln) als bezahlte Stunden</label>
          {p.isOwner && <button type="button" className={btn("primary", "sm")} disabled={!!busy || (f.singleAdminMode && f.singleAdminReason.trim().length < 10)}
            onClick={() => run(A("einstellungen"), { dualApproval: f.dualApproval, singleAdminMode: f.singleAdminMode, singleAdminReason: f.singleAdminMode ? f.singleAdminReason : null, hourlyPayCredited: f.hourlyPayCredited }, "Regeln gespeichert")}>Speichern</button>}
        </div>
      </Card>
      <Card title="Mindestlohn (MiLoG)" description="Mit Gültigkeitsdatum. Werte vor Nutzung anhand der aktuellen Mindestlohnanpassungsverordnung prüfen.">
        <form className="grid gap-2 text-sm sm:grid-cols-[1fr_1fr_2fr_auto]" onSubmit={(e) => { e.preventDefault(); const c = parseEuroToCents(mw.amount); if (c !== null) void run(A("mindestlohn"), { validFrom: mw.validFrom, hourlyCents: c, sourceNote: mw.note }, "Mindestlohn gespeichert"); }}>
          <input aria-label="Gültig ab" type="date" className={inputCls} value={mw.validFrom} onChange={(e) => setMw({ ...mw, validFrom: e.target.value })} />
          <input aria-label="Betrag €/Std." inputMode="decimal" placeholder="€/Std." className={inputCls} value={mw.amount} onChange={(e) => setMw({ ...mw, amount: e.target.value })} />
          <input aria-label="Quelle" placeholder="Quelle (Verordnung)" className={inputCls} value={mw.note} onChange={(e) => setMw({ ...mw, note: e.target.value })} />
          <button type="submit" className={btn("secondary", "sm")} disabled={!mw.validFrom || parseEuroToCents(mw.amount) === null || mw.note.trim().length < 5 || !!busy}>Hinzufügen</button>
        </form>
        <ul className="mt-3 space-y-1 text-sm">{p.minimumWage.map((m) => <li key={m.validFrom} className="flex justify-between gap-3"><span>ab {m.validFrom} <span className="text-xs text-dash-muted">{m.note}</span></span><span className="tabular-nums">{eur(m.hourlyCents)}/Std.</span></li>)}</ul>
        <p className="mt-3 text-xs text-dash-muted">Ausnahmen (z. B. Auszubildende, Minderjährige ohne Berufsabschluss, Pflichtpraktika) werden nicht automatisch angewendet, sondern als Prüfhinweis markiert.</p>
      </Card>
      {toastNode}
    </div>
  );
}
