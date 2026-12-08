"use client";

import { useState } from "react";
import { Dialog } from "@/components/dashboard/interactive";
import { useApi } from "@/components/dashboard/personal/useApi";
import { Badge, Card, EmptyState, Field, btn, inputCls, textareaCls } from "@/components/dashboard/ui";
import type { CatalogueAdmin, CatCategory, CatPrice, CatService, PriceHistoryRow } from "@/features/admin/catalogue";
import { cn } from "@/lib/utils";

const AUD = ["herren", "damen", "kinder"] as const;
type Aud = (typeof AUD)[number];
const AUD_DE: Record<Aud, string> = { herren: "Herren", damen: "Damen", kinder: "Kinder" };
const STATUS_DE = { active: "Angeboten", inactive: "Vorübergehend nicht angeboten", archived: "Archiviert" } as const;
const API = (a: string) => `/api/katalog/${a}`;

type Block = { offered: boolean; price: string; from: boolean; byLength: boolean; kurz: string; mittel: string; lang: string; duration: string };
const euro = (c: number | null) => (c === null ? "" : (c / 100).toFixed(2).replace(".", ",").replace(",00", ""));
const toCents = (v: string): number | null | "err" => {
  const t = v.trim();
  if (!t) return null;
  if (!/^\d{1,4}([.,]\d{1,2})?$/.test(t)) return "err";
  const c = Math.round(Number(t.replace(",", ".")) * 100);
  return c > 100000 ? "err" : c;
};
const blockOf = (p: CatPrice | undefined): Block => ({
  offered: !!p, price: euro(p?.priceCents ?? null), from: p?.priceIsFrom ?? false, byLength: !!p && (p.kurz !== null || p.mittel !== null || p.lang !== null),
  kurz: euro(p?.kurz ?? null), mittel: euro(p?.mittel ?? null), lang: euro(p?.lang ?? null), duration: p?.durationMin ? String(p.durationMin) : "",
});
const fmt = (c: number | null, from: boolean) => (c === null ? "auf Anfrage" : `${from ? "ab " : ""}${(c / 100).toLocaleString("de-DE", { minimumFractionDigits: c % 100 ? 2 : 0 })} €`);

/** Converts the edit blocks into price rows; returns an error text or the rows. */
function toPrices(blocks: Record<string, Block>, locationId: string | null): { error: string } | { rows: Omit<CatPrice, "id">[] } {
  const rows: Omit<CatPrice, "id">[] = [];
  for (const a of AUD) {
    const b = blocks[a];
    if (!b?.offered) continue;
    const d = b.duration.trim() ? Number(b.duration) : null;
    if (d !== null && (!Number.isInteger(d) || d < 5 || d > 480)) return { error: `${AUD_DE[a]}: Dauer 5–480 Minuten oder leer lassen.` };
    if (b.byLength) {
      const l = [toCents(b.kurz), toCents(b.mittel), toCents(b.lang)];
      if (l.includes("err")) return { error: `${AUD_DE[a]}: Preise z. B. 20 oder 20,50.` };
      const set = (l as (number | null)[]).filter((x): x is number => x !== null);
      if (!set.length) return { error: `${AUD_DE[a]}: mindestens ein Längenpreis.` };
      rows.push({ audience: a, locationId, priceCents: Math.min(...set), priceIsFrom: b.from, kurz: l[0] as number | null, mittel: l[1] as number | null, lang: l[2] as number | null, durationMin: d });
    } else {
      const c = toCents(b.price);
      if (c === "err") return { error: `${AUD_DE[a]}: Preis z. B. 20 oder 20,50 (leer = auf Anfrage).` };
      rows.push({ audience: a, locationId, priceCents: c, priceIsFrom: b.from, kurz: null, mittel: null, lang: null, durationMin: d });
    }
  }
  return { rows };
}

/** Admin → Leistungen & Preise (connected): one card per service, saved individually. */
export function ServicesLive({ data, canEdit, canQualify }: { data: CatalogueAdmin; canEdit: boolean; canQualify: boolean }) {
  const { run, busy, toastNode } = useApi();
  const [showArchived, setShowArchived] = useState(false);
  const [newName, setNewName] = useState("");
  const [history, setHistory] = useState<{ name: string; rows: PriceHistoryRow[] } | null>(null);
  const list = data.services.filter((s) => showArchived || s.status !== "archived");
  const missing = data.services.filter((s) => s.status === "active" && s.prices.some((p) => p.durationMin === null)).length;

  async function move(i: number, dir: -1 | 1) {
    const ids = list.map((s) => s.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await run(API("reihenfolge"), { order: ids }, "Reihenfolge gespeichert.", "order");
  }
  async function openHistory(s: CatService) {
    const r = await run(API("historie"), { serviceId: s.id }, "Preishistorie geladen.", `hist-${s.id}`);
    if (r) setHistory({ name: s.name, rows: (r.rows as PriceHistoryRow[]) ?? [] });
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="mr-auto text-sm text-dash-muted">{data.services.filter((s) => s.status === "active").length} angebotene Leistungen{missing > 0 && <> · <Badge tone="dashed">{missing} ohne Dauer</Badge></>}</p>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-current" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />Archivierte zeigen</label>
      </div>
      {missing > 0 && (
        <p role="note" className="mb-4 rounded-lg border border-dashed border-dash-muted bg-dash-raised px-4 py-3 text-xs text-dash-muted">
          Leistungsdauern sind in der offiziellen Preisliste nicht angegeben und werden nicht erfunden. Ohne Dauer bleibt es bei Terminanfragen; beim Bestätigen wird die Dauer im Termin festgelegt.
        </p>
      )}
      {list.length === 0 && <EmptyState title="Keine Leistungen" />}
      <div className="space-y-4">
        {list.map((s, i) => (
          <ServiceCard key={s.id} s={s} data={data} canEdit={canEdit} canQualify={canQualify} busyOrder={busy === "order"}
            onUp={i > 0 ? () => move(i, -1) : undefined} onDown={i < list.length - 1 ? () => move(i, 1) : undefined} onHistory={() => openHistory(s)} />
        ))}
      </div>
      {canEdit && (
        <Card className="mt-4" title="Neue Leistung">
          <form className="flex flex-col gap-2 sm:flex-row" onSubmit={async (e) => {
            e.preventDefault();
            if (await run(API("speichern"), { name: newName, description: null, status: "active", isVisible: false, isBookable: true, prices: [] }, "Leistung angelegt – noch nicht auf der Website. Bitte Preise festlegen und veröffentlichen.", "new")) setNewName("");
          }}>
            <label htmlFor="sv-new" className="sr-only">Name</label>
            <input id="sv-new" className={inputCls} placeholder="z. B. Strähnen" value={newName} onChange={(e) => setNewName(e.target.value)} />
            <button type="submit" className={btn("secondary")} disabled={newName.trim().length < 2 || busy === "new"}>Anlegen</button>
          </form>
          <p className="mt-2 text-xs text-dash-muted">Neue Leistungen sind zunächst nicht sichtbar – Veröffentlichung ist ein eigener Schritt.</p>
        </Card>
      )}
      <Categories categories={data.categories} canEdit={canEdit} />
      <Dialog open={!!history} onClose={() => setHistory(null)} wide title={`Preishistorie: ${history?.name ?? ""}`} description="Jede Preisänderung bleibt erhalten. Bestehende Termine behalten ihren damaligen Preis.">
        {history && (history.rows.length === 0 ? <EmptyState title="Keine Einträge" /> : (
          <ul className="space-y-1 text-sm">
            {history.rows.map((h, k) => (
              <li key={k} className="flex flex-wrap justify-between gap-2 border-b border-dash-border py-1">
                <span>{AUD_DE[h.audience as Aud]}{h.locationId ? ` · ${data.locations.find((l) => l.id === h.locationId)?.name ?? "Standort"}` : ""}: {h.kurz !== null || h.mittel !== null || h.lang !== null ? [h.kurz, h.mittel, h.lang].map((c) => (c === null ? "–" : fmt(c, false))).join(" / ") : fmt(h.priceCents, h.priceIsFrom)}{h.durationMin ? ` · ${h.durationMin} Min.` : ""}</span>
                <span className="text-xs text-dash-muted">{new Date(h.validFrom).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })} – {h.validTo ? new Date(h.validTo).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" }) : "aktuell"}</span>
              </li>
            ))}
          </ul>
        ))}
      </Dialog>
      {toastNode}
    </>
  );
}

function ServiceCard({ s, data, canEdit, canQualify, busyOrder, onUp, onDown, onHistory }: {
  s: CatService; data: CatalogueAdmin; canEdit: boolean; canQualify: boolean; busyOrder: boolean; onUp?: () => void; onDown?: () => void; onHistory: () => void;
}) {
  const { run, busy, toastNode } = useApi();
  const general = Object.fromEntries(AUD.map((a) => [a, blockOf(s.prices.find((p) => p.audience === a && p.locationId === null))])) as Record<Aud, Block>;
  const others = data.locations.filter((l) => !l.isDefault);
  const byLoc = Object.fromEntries(others.map((l) => [l.id, Object.fromEntries(AUD.map((a) => [a, blockOf(s.prices.find((p) => p.audience === a && p.locationId === l.id))]))])) as Record<string, Record<Aud, Block>>;
  const [f, setF] = useState({ name: s.name, description: s.description ?? "", status: s.status, isVisible: s.isVisible, isBookable: s.isBookable, blocks: general, byLoc, reason: "" });
  const [staff, setStaff] = useState(new Set(s.employeeIds));
  const [err, setErr] = useState<string | null>(null);
  const patch = (a: Aud, c: Partial<Block>) => setF((x) => ({ ...x, blocks: { ...x.blocks, [a]: { ...x.blocks[a], ...c } } }));
  const archived = s.status === "archived";

  async function save() {
    const g = toPrices(f.blocks, null);
    if ("error" in g) { setErr(g.error); return; }
    const rows = [...g.rows];
    for (const l of others) {
      const r = toPrices(f.byLoc[l.id], l.id);
      if ("error" in r) { setErr(`${l.name} · ${r.error}`); return; }
      rows.push(...r.rows);
    }
    setErr(null);
    await run(API("speichern"), { id: s.id, name: f.name, description: f.description.trim() || null, status: f.status, isVisible: f.status === "archived" ? false : f.isVisible, isBookable: f.isBookable, prices: rows, reason: f.reason }, "Gespeichert – die Website wird aktualisiert.", "save");
  }

  return (
    <Card padded={false} className={cn(archived && "opacity-70")}>
      <div className="flex flex-col gap-3 border-b border-dash-border p-4 md:flex-row md:items-center">
        <div className="flex items-center gap-1">
          <button type="button" className={btn("ghost", "sm")} disabled={!canEdit || !onUp || busyOrder} onClick={onUp} aria-label={`${s.name} nach oben`}>↑</button>
          <button type="button" className={btn("ghost", "sm")} disabled={!canEdit || !onDown || busyOrder} onClick={onDown} aria-label={`${s.name} nach unten`}>↓</button>
        </div>
        <label className="sr-only" htmlFor={`sv-${s.id}`}>Name</label>
        <input id={`sv-${s.id}`} disabled={!canEdit} className={cn(inputCls, "font-medium md:max-w-sm")} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <div className="flex flex-wrap items-center gap-2 md:ml-auto">
          {s.source === "flyer" && <Badge tone="muted">Offizielle Preisliste</Badge>}
          {!s.isVisible && !archived && <Badge tone="dashed">Nicht veröffentlicht</Badge>}
          <button type="button" className={btn("ghost", "sm")} onClick={onHistory}>Preishistorie</button>
        </div>
      </div>
      <fieldset disabled={!canEdit} className="grid gap-3 border-b border-dash-border p-4 md:grid-cols-4">
        <Field label="Status" htmlFor={`st-${s.id}`}>
          <select id={`st-${s.id}`} className={inputCls} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as CatService["status"] })}>
            {(Object.keys(STATUS_DE) as CatService["status"][]).map((k) => <option key={k} value={k}>{STATUS_DE[k]}</option>)}
          </select>
        </Field>
        <div className="flex flex-col justify-end gap-2 pb-1">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-current" disabled={f.status === "archived"} checked={f.isVisible && f.status !== "archived"} onChange={(e) => setF({ ...f, isVisible: e.target.checked })} />Auf der Website veröffentlicht</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-current" checked={f.isBookable} onChange={(e) => setF({ ...f, isBookable: e.target.checked })} />In Anfragen wählbar</label>
        </div>
        <div className="md:col-span-2"><Field label="Beschreibung (optional, öffentlich)" htmlFor={`ds-${s.id}`}><textarea id={`ds-${s.id}`} rows={2} className={textareaCls} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div>
      </fieldset>
      <div className="grid gap-px bg-dash-border md:grid-cols-3">
        {AUD.map((a) => <PriceBlock key={a} id={`${s.id}-${a}`} label={AUD_DE[a]} b={f.blocks[a]} disabled={!canEdit} onChange={(c) => patch(a, c)} />)}
      </div>
      {others.length > 0 && (
        <details className="border-t border-dash-border p-4">
          <summary className="cursor-pointer text-sm font-medium">Abweichende Preise je Standort</summary>
          {others.map((l) => (
            <div key={l.id} className="mt-3">
              <p className="mb-2 text-xs font-semibold">{l.name} <span className="font-normal text-dash-muted">(nicht angeboten = es gilt der allgemeine Preis)</span></p>
              <div className="grid gap-px bg-dash-border md:grid-cols-3">
                {AUD.map((a) => <PriceBlock key={a} id={`${s.id}-${l.id}-${a}`} label={`${AUD_DE[a]} – eigener Preis`} b={f.byLoc[l.id][a]} disabled={!canEdit}
                  onChange={(c) => setF((x) => ({ ...x, byLoc: { ...x.byLoc, [l.id]: { ...x.byLoc[l.id], [a]: { ...x.byLoc[l.id][a], ...c } } } }))} />)}
              </div>
            </div>
          ))}
        </details>
      )}
      {canQualify && (
        <details className="border-t border-dash-border p-4">
          <summary className="cursor-pointer text-sm font-medium">Wer führt diese Leistung aus? ({staff.size})</summary>
          {data.employees.length === 0 ? <p className="mt-2 text-xs text-dash-muted">Noch keine aktiven Mitarbeiter.</p> : (
            <div className="mt-2 flex flex-wrap gap-3">
              {data.employees.map((e) => (
                <label key={e.id} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" className="h-4 w-4 accent-current" checked={staff.has(e.id)} onChange={(ev) => setStaff((x) => { const n = new Set(x); if (ev.target.checked) n.add(e.id); else n.delete(e.id); return n; })} />{e.name}
                </label>
              ))}
              <button type="button" className={btn("secondary", "sm")} disabled={busy === "q"} onClick={() => run(API("qualifikationen"), { serviceId: s.id, employeeIds: [...staff] }, "Zuordnung gespeichert.", "q")}>Zuordnung speichern</button>
            </div>
          )}
        </details>
      )}
      {canEdit && (
        <div className="flex flex-col gap-2 border-t border-dash-border p-4 sm:flex-row sm:items-center">
          <label className="sr-only" htmlFor={`rs-${s.id}`}>Anlass der Änderung</label>
          <input id={`rs-${s.id}`} className={cn(inputCls, "sm:max-w-md")} placeholder="Anlass der Änderung (optional, wird protokolliert)" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
          {err && <p role="alert" className="text-xs font-medium">— {err}</p>}
          <button type="button" className={cn(btn("primary", "sm"), "sm:ml-auto")} disabled={busy === "save"} onClick={save}>Speichern</button>
        </div>
      )}
      {toastNode}
    </Card>
  );
}

function PriceBlock({ id, label, b, disabled, onChange }: { id: string; label: string; b: Block; disabled: boolean; onChange: (c: Partial<Block>) => void }) {
  return (
    <fieldset disabled={disabled} className={cn("bg-dash-surface p-4", !b.offered && "bg-dash-raised")}>
      <legend className="sr-only">{label}</legend>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold">{label}</p>
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="h-4 w-4 accent-current" checked={b.offered} onChange={(e) => onChange({ offered: e.target.checked })} />Angeboten</label>
      </div>
      <div className={cn("mt-3 grid grid-cols-2 gap-2", !b.offered && "pointer-events-none opacity-40")}>
        <label className="col-span-2 flex items-center gap-2 text-xs"><input type="checkbox" className="h-4 w-4 accent-current" checked={b.byLength} onChange={(e) => onChange({ byLength: e.target.checked })} />Preis nach Haarlänge</label>
        {b.byLength ? (
          <div className="col-span-2 grid grid-cols-3 gap-2">
            {(["kurz", "mittel", "lang"] as const).map((k) => (
              <div key={k}><label htmlFor={`${id}-${k}`} className="text-[0.6875rem] text-dash-muted">{k[0].toUpperCase() + k.slice(1)} (€)</label>
                <input id={`${id}-${k}`} inputMode="decimal" placeholder="–" className={cn(inputCls, "mt-1 tabular-nums")} value={b[k]} onChange={(e) => onChange({ [k]: e.target.value })} /></div>
            ))}
          </div>
        ) : (
          <div><label htmlFor={`${id}-p`} className="text-[0.6875rem] text-dash-muted">Preis (€)</label>
            <input id={`${id}-p`} inputMode="decimal" placeholder="auf Anfrage" className={cn(inputCls, "mt-1 tabular-nums")} value={b.price} onChange={(e) => onChange({ price: e.target.value })} /></div>
        )}
        <div><label htmlFor={`${id}-d`} className="text-[0.6875rem] text-dash-muted">Dauer (Min.)</label>
          <input id={`${id}-d`} inputMode="numeric" placeholder="offen" className={cn(inputCls, "mt-1 tabular-nums")} value={b.duration} onChange={(e) => onChange({ duration: e.target.value })} /></div>
        <label className="col-span-2 flex items-center gap-2 text-xs"><input type="checkbox" className="h-4 w-4 accent-current" checked={b.from} onChange={(e) => onChange({ from: e.target.checked })} />„ab“-Preis</label>
      </div>
      {b.offered && !b.duration.trim() && <p className="mt-2 text-xs text-dash-muted">Dauer noch offen</p>}
    </fieldset>
  );
}

function Categories({ categories, canEdit }: { categories: CatCategory[]; canEdit: boolean }) {
  return (
    <Card className="mt-6" title="Bereiche (Herren, Damen, Kinder)" description="Texte der Bereichsseiten, des Menüs und der Startseite.">
      <div className="space-y-4">{categories.map((c) => <CategoryForm key={c.id} c={c} canEdit={canEdit} />)}</div>
    </Card>
  );
}

function CategoryForm({ c, canEdit }: { c: CatCategory; canEdit: boolean }) {
  const { run, busy, toastNode } = useApi();
  const [f, setF] = useState({ ...c, principles: c.principles.map((p) => ({ ...p })) });
  return (
    <details className="rounded-lg border border-dash-border p-4">
      <summary className="cursor-pointer text-sm font-semibold">{c.label}{!c.isVisible && <Badge tone="strike" className="ml-2">ausgeblendet</Badge>}</summary>
      <fieldset disabled={!canEdit} className="mt-3 grid gap-3 md:grid-cols-2">
        <Field label="Bezeichnung" htmlFor={`c-l-${c.id}`}><input id={`c-l-${c.id}`} className={inputCls} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
        <Field label="Überzeile" htmlFor={`c-e-${c.id}`}><input id={`c-e-${c.id}`} className={inputCls} value={f.eyebrow} onChange={(e) => setF({ ...f, eyebrow: e.target.value })} /></Field>
        <Field label="Titel" htmlFor={`c-t-${c.id}`}><input id={`c-t-${c.id}`} className={inputCls} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Titel kursiv" htmlFor={`c-i-${c.id}`}><input id={`c-i-${c.id}`} className={inputCls} value={f.titleItalic} onChange={(e) => setF({ ...f, titleItalic: e.target.value })} /></Field>
        <Field label="Einleitung" htmlFor={`c-n-${c.id}`}><textarea id={`c-n-${c.id}`} rows={3} className={textareaCls} value={f.intro} onChange={(e) => setF({ ...f, intro: e.target.value })} /></Field>
        <Field label="Kurztext (Teaser)" htmlFor={`c-x-${c.id}`}><textarea id={`c-x-${c.id}`} rows={3} className={textareaCls} value={f.teaser} onChange={(e) => setF({ ...f, teaser: e.target.value })} /></Field>
        <Field label="Bild oben (Medien-ID)" htmlFor={`c-h-${c.id}`} hint="IDs siehe Website → Medien"><input id={`c-h-${c.id}`} className={inputCls} value={f.heroImageId} onChange={(e) => setF({ ...f, heroImageId: e.target.value })} /></Field>
        <Field label="Detailbild (Medien-ID)" htmlFor={`c-d-${c.id}`}><input id={`c-d-${c.id}`} className={inputCls} value={f.detailImageId} onChange={(e) => setF({ ...f, detailImageId: e.target.value })} /></Field>
        {f.principles.map((p, i) => (
          <div key={i} className="grid gap-2 md:col-span-2 md:grid-cols-[14rem_1fr]">
            <input aria-label={`Grundsatz ${i + 1} Titel`} className={inputCls} value={p.title} onChange={(e) => setF({ ...f, principles: f.principles.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)) })} />
            <input aria-label={`Grundsatz ${i + 1} Text`} className={inputCls} value={p.text} onChange={(e) => setF({ ...f, principles: f.principles.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} />
          </div>
        ))}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-current" checked={f.isVisible} onChange={(e) => setF({ ...f, isVisible: e.target.checked })} />Bereich auf der Website sichtbar</label>
      </fieldset>
      {canEdit && <div className="mt-3 flex justify-end"><button type="button" className={btn("primary", "sm")} disabled={busy === "cat"} onClick={() => run(API("kategorie"), {
        id: c.id, label: f.label, isVisible: f.isVisible, eyebrow: f.eyebrow, title: f.title, titleItalic: f.titleItalic, intro: f.intro, teaser: f.teaser,
        heroImageId: f.heroImageId, detailImageId: f.detailImageId, principles: f.principles,
      }, "Bereich gespeichert.", "cat")}>Speichern</button></div>}
      {toastNode}
    </details>
  );
}
