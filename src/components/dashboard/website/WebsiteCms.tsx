"use client";

import { usePathname, useRouter } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";
import { Dialog, Tabs } from "@/components/dashboard/interactive";
import { useApi } from "@/components/dashboard/personal/useApi";
import { Badge, Card, EmptyState, Field, btn, inputCls, textareaCls } from "@/components/dashboard/ui";
import type { CmsBundle, CmsDoc, CmsMedia } from "@/features/admin/cms";
import { cn } from "@/lib/utils";

const API = (a: string) => `/api/website/${a}`;
const LEGAL = ["page:impressum", "page:datenschutz"];
const PAGE_LABEL: Record<string, string> = {
  "": "Startseite", herren: "Herren", damen: "Damen", kinder: "Kinder", leistungen: "Leistungen", preise: "Preise", team: "Team", galerie: "Galerie",
  salon: "Salon", kontakt: "Kontakt", termin: "Termin", impressum: "Impressum", datenschutz: "Datenschutz", bildnachweise: "Bildnachweise", karriere: "Karriere",
};
const SECTION_LABEL: Record<string, string> = {
  "hero-cinematic": "Bühne (Startseite)", "audience-panels": "Bereiche", "editorial-story": "Geschichte", "cinematic-gallery": "Bildstrecke", "price-list": "Preisliste",
  "booking-finale": "Abschluss mit Termin", "page-hero": "Seitenkopf", principles: "Grundsätze", "service-list": "Leistungsliste", "audience-index": "Bereichsübersicht",
  "other-audiences": "Weitere Bereiche", marquee: "Laufband", notice: "Hinweis", "editorial-split": "Text und Bild", values: "Werte", team: "Team", "gallery-grid": "Galerie",
  "contact-details": "Kontaktdaten", location: "Anfahrt", "booking-flow": "Online-Buchung", "legal-text": "Rechtstext", credits: "Bildnachweise",
  "walk-in-announcement": "Hinweis ohne Termin", "callback-form": "Anfrageformular", "application-form": "Bewerbungsformular",
};
const KEY_LABEL: Record<string, string> = {
  eyebrow: "Überzeile", title: "Titel", italic: "Kursiv", titleLines: "Titelzeilen", intro: "Einleitung", cta: "Schaltfläche", ctas: "Schaltflächen", label: "Beschriftung",
  href: "Link", variant: "Stil", paragraphs: "Absätze", note: "Hinweis", imageId: "Bild", imageIds: "Bilder", insetImageId: "Kleines Bild", emptyText: "Text ohne Einträge",
  description: "Beschreibung", heading: "Überschrift", text: "Text", items: "Einträge", lines: "Zeilen", values: "Werte", slides: "Bilder der Bühne", marqueeWords: "Laufband-Wörter",
  marqueeWord: "Laufband-Wort", unavailableNotice: "Hinweis wenn nicht verfügbar", privacyText: "Datenschutzhinweis", disclaimer: "Hinweis", draftNotice: "Entwurfshinweis",
  positions: "Positionen", employmentOptions: "Beschäftigungsarten", experienceOptions: "Erfahrung", cvMaxMb: "Lebenslauf max. MB", blocks: "Blöcke", edgeLabel: "Randbeschriftung",
  showHeading: "Überschrift zeigen", compact: "Kompakt", tone: "Ton", collection: "Sammlung", audience: "Bereich", primary: "Primär", secondary: "Sekundär",
  footerTagline: "Zeile im Fußbereich", footerBandWords: "Wörter im Fußband", stockLabel: "Beschriftung Symbolbild", placeholderLabel: "Beschriftung Platzhalter",
  features: "Seiten und Formulare", teamPageVisible: "Team-Seite sichtbar", careersPageVisible: "Karriere-Seite sichtbar", applicationFormVisible: "Bewerbungsformular sichtbar",
  notificationEmail: "E-Mail für Hinweise (intern)", caption: "Bildunterschrift", group: "Gruppe", ratio: "Format", visible: "Sichtbar", order: "Reihenfolge",
};
const SKIP = new Set(["id", "type", "slug", "status", "appearance", "visible"]);
const IMAGE_KEYS = new Set(["imageId", "insetImageId"]);
const LONG = new Set(["intro", "text", "description", "note", "privacyText", "disclaimer", "emptyText", "unavailableNotice", "draftNotice"]);

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const keyOf = (slug: string) => `page:${slug}`;

/** Admin → Website (connected CMS): drafts, preview, publication, versions, rollback, media. */
export function WebsiteCms({ data, tab }: { data: CmsBundle; tab: string }) {
  const router = useRouter();
  const path = usePathname();
  const setTab = (t: string) => router.replace(`${path}?bereich=${t}`, { scroll: false });
  const doc = (k: string) => data.docs.find((d) => d.key === k);
  const imgOpts = data.media.map((m) => ({ id: m.id, label: `${m.alt.slice(0, 48)}${m.credit ? " (Symbolbild)" : ""} · ${m.id}` }));
  return (
    <>
      <Tabs label="Website" value={tab} onChange={setTab} tabs={[{ id: "seiten", label: "Seiten" }, { id: "einstellungen", label: "Einstellungen" }, { id: "galerie", label: "Galerie" }, { id: "medien", label: "Medien" }]} />
      <div className="mt-6">
        {tab === "seiten" && <Pages data={data} doc={doc} imgOpts={imgOpts} />}
        {tab === "einstellungen" && <DocEditor key="site:settings" docKey="site:settings" title="Website-Einstellungen" doc={doc("site:settings")} current={data.settings as Json} imgOpts={imgOpts}
          hint="Die Team-Seite zeigt nur Profile mit dokumentierter Einwilligung (Mitarbeiter → Foto & Website). Kontaktdaten, Öffnungszeiten und Social Media pflegen Sie unter Einstellungen; Leistungen und Preise unter Leistungen & Preise." />}
        {tab === "galerie" && <GalleryEditor doc={doc("gallery")} current={data.gallery as Json[]} imgOpts={imgOpts} media={data.media} />}
        {tab === "medien" && <MediaLibrary media={data.media} storage={data.storage} />}
      </div>
    </>
  );
}

function Status({ doc }: { doc?: CmsDoc }) {
  return (
    <span className="flex flex-wrap gap-1">
      {doc?.publishedVersion ? <Badge tone="solid">Veröffentlicht · Version {doc.publishedVersion}</Badge> : <Badge tone="muted">Ausgangsfassung</Badge>}
      {doc?.draft ? <Badge tone="dashed">Entwurf offen</Badge> : null}
    </span>
  );
}

function Pages({ data, doc, imgOpts }: { data: CmsBundle; doc: (k: string) => CmsDoc | undefined; imgOpts: { id: string; label: string }[] }) {
  const [slug, setSlug] = useState<string | null>(null);
  const page = data.pages.find((p) => p.slug === slug);
  if (page) {
    return (
      <>
        <button type="button" className={cn(btn("ghost", "sm"), "mb-3")} onClick={() => setSlug(null)}>← Alle Seiten</button>
        <DocEditor key={page.slug} docKey={keyOf(page.slug)} title={`Seite: ${PAGE_LABEL[page.slug] ?? page.slug}`} doc={doc(keyOf(page.slug))} current={page as unknown as Json} imgOpts={imgOpts} pageSlug={page.slug}
          hint={LEGAL.includes(keyOf(page.slug)) ? "Rechtstext: Veröffentlichung nur nach rechtlicher Prüfung (Bestätigung erforderlich). Platzhalter wie {{business.name}} werden automatisch aus den Einstellungen gefüllt." : undefined} />
      </>
    );
  }
  return (
    <Card title="Seiten" description="Texte, Sichtbarkeit einzelner Abschnitte, Bilder und Suchmaschinen-Angaben. Aufbau, Reihenfolge, Gestaltung und Animationen bleiben geschützt." padded={false}>
      <ul className="divide-y divide-dash-border">
        {data.pages.map((p) => (
          <li key={p.slug} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <span className="mr-auto text-sm font-medium">{PAGE_LABEL[p.slug] ?? p.slug}<span className="block text-xs font-normal text-dash-muted">/{p.slug} · {p.sections.length} Abschnitte{p.seo.noindex ? " · noindex" : ""}{!p.visible ? " · ausgeblendet" : ""}</span></span>
            <Status doc={doc(keyOf(p.slug))} />
            <button type="button" className={btn("secondary", "sm")} onClick={() => setSlug(p.slug)}>Bearbeiten</button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Draft editor for one document with preview, publication (legal confirmation), versions. */
function DocEditor({ docKey, title, doc, current, imgOpts, hint, pageSlug }: {
  docKey: string; title: string; doc?: CmsDoc; current: Json; imgOpts: { id: string; label: string }[]; hint?: string; pageSlug?: string;
}) {
  const { run, busy, toastNode } = useApi();
  const start = (doc?.draft ?? current) as Json;
  const [value, setValue] = useState<Json>(start);
  const [saved, setSaved] = useState(JSON.stringify(start));
  const [publish, setPublish] = useState(false);
  const [legal, setLegal] = useState(false);
  const [note, setNote] = useState("");
  const [versions, setVersions] = useState<{ version: number; note: string | null; legal_confirmed: boolean; created_at: string }[] | null>(null);
  const dirty = JSON.stringify(value) !== saved;
  const isLegal = LEGAL.includes(docKey);

  async function saveDraft() {
    if (await run(API("entwurf"), { key: docKey, content: value }, "Entwurf gespeichert – noch nicht öffentlich.", "draft")) setSaved(JSON.stringify(value));
  }
  return (
    <>
      <Card title={title} description={hint} action={<Status doc={doc} />}>
        <div className="sticky top-16 z-10 -mx-5 mb-4 flex flex-wrap items-center gap-2 border-b border-dash-border bg-dash-surface/95 px-5 py-3 backdrop-blur">
          <span className="mr-auto text-xs">{dirty ? <Badge tone="dashed">Ungespeicherte Änderungen</Badge> : doc?.draft ? "Entwurf gespeichert" : "Keine Änderungen"}</span>
          <button type="button" className={btn("ghost", "sm")} onClick={async () => { const r = await run(API("versionen"), { key: docKey }, "Versionen geladen.", "ver"); if (r) setVersions(r.rows as typeof versions); }}>Versionen</button>
          {!!doc?.draft && <button type="button" className={btn("ghost", "sm")} disabled={!!busy} onClick={async () => { if (await run(API("verwerfen"), { key: docKey }, "Entwurf verworfen.", "discard")) { setValue(current); setSaved(JSON.stringify(current)); } }}>Entwurf verwerfen</button>}
          <button type="button" className={btn("secondary", "sm")} disabled={!dirty || !!busy} onClick={saveDraft}>Entwurf speichern</button>
          {pageSlug !== undefined && <a className={cn(btn("secondary", "sm"), dirty && "pointer-events-none opacity-40")} href={`/vorschau/${pageSlug}`} target="_blank" rel="noopener">Vorschau</a>}
          <button type="button" className={btn("primary", "sm")} disabled={dirty || !doc?.draft || !!busy} onClick={() => setPublish(true)}>Veröffentlichen</button>
        </div>
        {pageSlug !== undefined ? <PageFields value={value as Record<string, Json>} onChange={setValue} imgOpts={imgOpts} legal={isLegal} /> : <Struct value={value} onChange={setValue} imgOpts={imgOpts} path={docKey} />}
      </Card>
      <Dialog open={publish} onClose={() => setPublish(false)} title="Veröffentlichen" description="Der gespeicherte Entwurf wird als neue Version veröffentlicht. Frühere Versionen bleiben erhalten und können wiederhergestellt werden."
        footer={<><button type="button" className={btn("ghost")} onClick={() => setPublish(false)}>Abbrechen</button>
          <button type="button" className={btn("primary")} disabled={!!busy || (isLegal && !legal)} onClick={async () => { if (await run(API("veroeffentlichen"), { key: docKey, note: note || undefined, legalConfirmed: legal }, "Veröffentlicht – die Website ist aktualisiert.", "pub")) setPublish(false); }}>Veröffentlichen</button></>}>
        <div className="space-y-3">
          <Field label="Anlass (optional)" htmlFor="pub-note"><input id="pub-note" className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          {isLegal && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-current" checked={legal} onChange={(e) => setLegal(e.target.checked)} />Ich bestätige, dass dieser Rechtstext rechtlich geprüft wurde.</label>}
        </div>
      </Dialog>
      <Dialog open={!!versions} onClose={() => setVersions(null)} title="Versionen" description="Wiederherstellen übernimmt eine frühere Version als Entwurf – zuerst prüfen (Vorschau), dann veröffentlichen.">
        {versions && (versions.length === 0 ? <EmptyState title="Noch keine veröffentlichte Version" text="Bisher gilt die Ausgangsfassung." /> : (
          <ul className="space-y-1 text-sm">
            {versions.map((v) => (
              <li key={v.version} className="flex flex-wrap items-center justify-between gap-2 border-b border-dash-border py-1.5">
                <span>Version {v.version} · {new Date(v.created_at).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}{v.note ? ` · ${v.note}` : ""}{v.legal_confirmed ? " · rechtlich bestätigt" : ""}</span>
                <button type="button" className={btn("ghost", "sm")} onClick={async () => { if (await run(API("wiederherstellen"), { key: docKey, version: v.version }, "Version als Entwurf übernommen.", "restore")) setVersions(null); }}>Wiederherstellen</button>
              </li>
            ))}
          </ul>
        ))}
      </Dialog>
      {toastNode}
    </>
  );
}

function PageFields({ value, onChange, imgOpts, legal }: { value: Record<string, Json>; onChange: (v: Json) => void; imgOpts: { id: string; label: string }[]; legal: boolean }) {
  const seo = (value.seo ?? {}) as Record<string, Json>;
  const sections = (value.sections ?? []) as Record<string, Json>[];
  const set = (k: string, v: Json) => onChange({ ...value, [k]: v });
  return (
    <div className="space-y-4">
      <fieldset className="grid gap-3 rounded-lg border border-dash-border p-4 md:grid-cols-2">
        <legend className="px-1 text-xs font-semibold">Suchmaschinen (SEO)</legend>
        <Field label="Seitentitel" htmlFor="seo-t" hint="Leer = Standardtitel"><input id="seo-t" className={inputCls} value={String(seo.title ?? "")} onChange={(e) => set("seo", { ...seo, title: e.target.value || null })} /></Field>
        <Field label="Beschreibung (max. ca. 160 Zeichen)" htmlFor="seo-d"><textarea id="seo-d" rows={2} className={textareaCls} value={String(seo.description ?? "")} onChange={(e) => set("seo", { ...seo, description: e.target.value || null })} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-current" checked={seo.noindex === true} onChange={(e) => set("seo", { ...seo, noindex: e.target.checked })} />Nicht in Suchmaschinen aufnehmen (noindex)</label>
        {!legal && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-current" checked={value.visible !== false} onChange={(e) => set("visible", e.target.checked)} />Seite sichtbar</label>}
      </fieldset>
      {sections.map((s, i) => (
        <details key={String(s.id)} className="rounded-lg border border-dash-border" open={i === 0}>
          <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-4 py-3 text-sm font-medium">
            {SECTION_LABEL[String(s.type)] ?? String(s.type)} <span className="text-xs font-normal text-dash-muted">({String(s.id)})</span>
            {s.visible === false && <Badge tone="strike">ausgeblendet</Badge>}
          </summary>
          <div className="space-y-3 border-t border-dash-border p-4">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-current" checked={s.visible !== false} onChange={(e) => set("sections", sections.map((x, j) => (j === i ? { ...x, visible: e.target.checked } : x)))} />Abschnitt anzeigen</label>
            <Struct value={s} onChange={(v) => set("sections", sections.map((x, j) => (j === i ? (v as Record<string, Json>) : x)))} imgOpts={imgOpts} path={`s${i}`} />
          </div>
        </details>
      ))}
    </div>
  );
}

/** Generic structured editor: texts, switches, numbers, image choices. No HTML, no code. */
function Struct({ value, onChange, imgOpts, path, label }: { value: Json; onChange: (v: Json) => void; imgOpts: { id: string; label: string }[]; path: string; label?: string }): ReactNode {
  if (value === null || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    if (value.every((x) => typeof x === "string")) {
      if (label === "imageIds") return (
        <div className="space-y-1">{value.map((x, i) => <ImageSelect key={i} id={`${path}-${i}`} value={x as string} imgOpts={imgOpts} onChange={(v) => onChange(value.map((y, j) => (j === i ? v : y)))} />)}</div>
      );
      return <textarea aria-label={KEY_LABEL[label ?? ""] ?? label} rows={Math.max(2, value.length)} className={textareaCls} value={(value as string[]).join("\n")} onChange={(e) => onChange(e.target.value.split("\n"))} />;
    }
    return (
      <div className="space-y-2">
        {value.map((item, i) => (
          <div key={i} className="rounded-md bg-dash-raised p-3"><p className="mb-2 text-[0.6875rem] font-medium text-dash-muted">Eintrag {i + 1}</p>
            <Struct value={item} onChange={(v) => onChange(value.map((y, j) => (j === i ? v : y)))} imgOpts={imgOpts} path={`${path}-${i}`} /></div>
        ))}
      </div>
    );
  }
  const obj = value as Record<string, Json>;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {Object.entries(obj).filter(([k]) => !SKIP.has(k) && k !== "seo" && k !== "sections").map(([k, v]) => {
        const id = `${path}-${k}`;
        const lab = KEY_LABEL[k] ?? k;
        const set = (nv: Json) => onChange({ ...obj, [k]: nv });
        if (IMAGE_KEYS.has(k)) return <Field key={k} label={lab} htmlFor={id}><ImageSelect id={id} value={(v as string | null) ?? ""} imgOpts={imgOpts} allowNone={v === null || k === "insetImageId"} onChange={(nv) => set(nv || null)} /></Field>;
        if (typeof v === "boolean") return <label key={k} className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-current" checked={v} onChange={(e) => set(e.target.checked)} />{lab}</label>;
        if (typeof v === "number") return <Field key={k} label={lab} htmlFor={id}><input id={id} inputMode="numeric" className={inputCls} value={v} onChange={(e) => set(Number(e.target.value) || 0)} /></Field>;
        if (typeof v === "string" || v === null) {
          const long = LONG.has(k) || (typeof v === "string" && v.length > 90);
          return <Field key={k} label={lab} htmlFor={id} hint={k === "href" ? "Interne Seite (/…), tel:, mailto: oder https://" : undefined}>
            {long ? <textarea id={id} rows={3} className={textareaCls} value={v ?? ""} onChange={(e) => set(e.target.value || (v === null ? null : ""))} />
              : <input id={id} className={inputCls} value={v ?? ""} onChange={(e) => set(e.target.value || (v === null ? null : ""))} />}
          </Field>;
        }
        return <fieldset key={k} className="rounded-md border border-dash-border p-3 md:col-span-2"><legend className="px-1 text-xs font-semibold">{lab}</legend><Struct value={v} onChange={set} imgOpts={imgOpts} path={id} label={k} /></fieldset>;
      })}
    </div>
  );
}

function ImageSelect({ id, value, imgOpts, onChange, allowNone }: { id: string; value: string; imgOpts: { id: string; label: string }[]; onChange: (v: string) => void; allowNone?: boolean }) {
  return (
    <select id={id} aria-label="Bild" className={inputCls} value={value} onChange={(e) => onChange(e.target.value)}>
      {allowNone && <option value="">Kein Bild</option>}
      {!imgOpts.some((o) => o.id === value) && value && <option value={value}>{value} (fehlt)</option>}
      {imgOpts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
    </select>
  );
}

/* ------------------------------------------------------------------ gallery */

function GalleryEditor({ doc, current, imgOpts, media }: { doc?: CmsDoc; current: Json[]; imgOpts: { id: string; label: string }[]; media: CmsMedia[] }) {
  return (
    <>
      <p role="note" className="mb-4 rounded-lg border border-dashed border-dash-muted bg-dash-raised px-4 py-3 text-xs text-dash-muted">
        „Portfolio“ nur für echte Arbeiten des Salons; lizenzierte Symbolbilder gehören zu „Inspiration“ und werden auf der Website gekennzeichnet. Bilder zuerst unter „Medien“ hochladen.
      </p>
      <GalleryDoc doc={doc} current={current} imgOpts={imgOpts} media={media} />
    </>
  );
}

function GalleryDoc({ doc, current, imgOpts, media }: { doc?: CmsDoc; current: Json[]; imgOpts: { id: string; label: string }[]; media: CmsMedia[] }) {
  const { run, busy, toastNode } = useApi();
  const start = ((doc?.draft ?? current) as Record<string, Json>[]).map((x) => ({ ...x }));
  const [items, setItems] = useState(start);
  const [saved, setSaved] = useState(JSON.stringify(start));
  const dirty = JSON.stringify(items) !== saved;
  const patch = (i: number, c: Record<string, Json>) => setItems((l) => l.map((x, j) => (j === i ? { ...x, ...c } : x)));
  const srcOf = (id: unknown) => media.find((m) => m.id === id)?.src ?? null;
  return (
    <Card title="Galerie" action={<Status doc={doc} />}>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className="mr-auto text-xs">{dirty ? <Badge tone="dashed">Ungespeicherte Änderungen</Badge> : `${items.length} Einträge`}</span>
        <button type="button" className={btn("secondary", "sm")} disabled={!dirty || !!busy} onClick={async () => { if (await run(API("entwurf"), { key: "gallery", content: items }, "Entwurf gespeichert.", "g")) setSaved(JSON.stringify(items)); }}>Entwurf speichern</button>
        <button type="button" className={btn("primary", "sm")} disabled={dirty || !doc?.draft || !!busy} onClick={() => run(API("veroeffentlichen"), { key: "gallery" }, "Galerie veröffentlicht.", "gp")}>Veröffentlichen</button>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {items.map((g, i) => (
          <div key={i} className="flex gap-3 rounded-lg border border-dash-border p-3">
            <div className="h-24 w-20 shrink-0 overflow-hidden rounded bg-dash-subtle">
              {/* eslint-disable-next-line @next/next/no-img-element -- admin thumbnail */}
              {srcOf(g.imageId) ? <img src={srcOf(g.imageId)!} alt="" className="h-full w-full object-cover grayscale" /> : null}
            </div>
            <div className="grid flex-1 gap-2">
              <ImageSelect id={`g-${i}`} value={String(g.imageId ?? "")} imgOpts={imgOpts} onChange={(v) => patch(i, { imageId: v })} />
              <div className="grid grid-cols-3 gap-2">
                <select aria-label="Gruppe" className={inputCls} value={String(g.group)} onChange={(e) => patch(i, { group: e.target.value })}><option value="damen">Damen</option><option value="herren">Herren</option><option value="kinder">Kinder</option><option value="salon">Salon</option></select>
                <select aria-label="Format" className={inputCls} value={String(g.ratio)} onChange={(e) => patch(i, { ratio: e.target.value })}><option value="portrait">Hoch</option><option value="landscape">Quer</option><option value="square">Quadrat</option></select>
                <select aria-label="Sammlung" className={inputCls} value={String(g.collection)} onChange={(e) => patch(i, { collection: e.target.value })}><option value="inspiration">Inspiration</option><option value="portfolio">Portfolio</option></select>
              </div>
              <input aria-label="Bildunterschrift" className={inputCls} placeholder="Bildunterschrift (optional)" value={String(g.caption ?? "")} onChange={(e) => patch(i, { caption: e.target.value || null })} />
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="flex items-center gap-1"><input type="checkbox" className="h-4 w-4 accent-current" checked={g.visible !== false} onChange={(e) => patch(i, { visible: e.target.checked })} />Sichtbar</label>
                <label className="flex items-center gap-1">Reihenfolge<input inputMode="numeric" className={cn(inputCls, "h-8 w-16")} value={Number(g.order ?? 0)} onChange={(e) => patch(i, { order: Number(e.target.value) || 0 })} /></label>
                <button type="button" className={cn(btn("ghost", "sm"), "ml-auto")} onClick={() => setItems((l) => l.filter((_, j) => j !== i))}>Entfernen</button>
              </div>
            </div>
          </div>
        ))}
      </div>
      <button type="button" className={cn(btn("ghost", "sm"), "mt-3")} disabled={imgOpts.length === 0}
        onClick={() => setItems((l) => [...l, { id: `galerie-${Date.now().toString(36)}`, imageId: imgOpts[0]?.id ?? "", group: "salon", ratio: "portrait", caption: null, collection: "portfolio", order: l.length + 1, visible: true }])}>+ Eintrag</button>
      {toastNode}
    </Card>
  );
}

/* ------------------------------------------------------------------ media library */

function MediaLibrary({ media, storage }: { media: CmsMedia[]; storage: CmsBundle["storage"] }) {
  const router = useRouter();
  const { run, busy, toastNode } = useApi();
  const fileRef = useRef<HTMLInputElement>(null);
  const [up, setUp] = useState({ id: "", alt: "", replace: false });
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [edit, setEdit] = useState<CmsMedia | null>(null);
  const total = storage.reduce((s, b) => s + b.bytes, 0);

  async function upload() {
    const f = fileRef.current?.files?.[0];
    if (!f) return;
    setState({ busy: true, error: null });
    const form = new FormData();
    form.set("id", up.id); form.set("alt", up.alt); form.set("replace", up.replace ? "1" : "0"); form.set("file", f);
    try {
      const res = await fetch("/api/website/medien", { method: "POST", body: form });
      const d = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      if (!res.ok || !d.ok) setState({ busy: false, error: d.message ?? "Upload fehlgeschlagen." });
      else { setState({ busy: false, error: null }); setUp({ id: "", alt: "", replace: false }); if (fileRef.current) fileRef.current.value = ""; router.refresh(); }
    } catch { setState({ busy: false, error: "Keine Verbindung." }); }
  }
  return (
    <>
      <Card title="Speicher" description="Supabase Free: 1 GB Speicher gesamt. Website-Bilder werden beim Hochladen als WebP optimiert.">
        <div className="flex flex-wrap gap-4 text-sm">
          {storage.length === 0 ? <span className="text-dash-muted">Noch keine Dateien.</span> : storage.map((b) => <span key={b.bucket}>{b.bucket === "website-media" ? "Website" : b.bucket === "hr-documents" ? "Personaldokumente" : b.bucket === "employee-photos" ? "Mitarbeiterfotos" : b.bucket === "applications" ? "Bewerbungen" : b.bucket}: {b.files} Dateien · {(b.bytes / 1048576).toFixed(1)} MB</span>)}
          <span className="font-medium">Gesamt {(total / 1048576).toFixed(1)} MB von 1024 MB</span>
        </div>
      </Card>
      <Card className="mt-4" title="Bild hochladen" description="JPG, PNG oder WebP bis 12 MB. Wird ohne Metadaten als WebP (max. 2000 px) gespeichert. Mit der ID eines Symbolbilds ersetzen Sie dieses überall durch ein eigenes Foto.">
        <div className="grid gap-3 md:grid-cols-[12rem_1fr_1fr_auto] md:items-end">
          <Field label="Bild-ID" htmlFor="m-id" hint="z. B. salon-empfang"><input id="m-id" className={inputCls} value={up.id} onChange={(e) => setUp({ ...up, id: e.target.value })} list="m-ids" /></Field>
          <datalist id="m-ids">{media.map((m) => <option key={m.id} value={m.id} />)}</datalist>
          <Field label="Alternativtext (Pflicht, beschreibt das Bild)" htmlFor="m-alt"><input id="m-alt" className={inputCls} value={up.alt} onChange={(e) => setUp({ ...up, alt: e.target.value })} /></Field>
          <Field label="Datei" htmlFor="m-file"><input id="m-file" ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="block w-full text-sm" /></Field>
          <button type="button" className={btn("primary", "sm")} disabled={state.busy || up.id.length < 2} onClick={upload}>{state.busy ? "Lädt …" : up.replace ? "Ersetzen" : "Hochladen"}</button>
        </div>
        {media.some((m) => m.db && m.id === up.id) && <label className="mt-2 flex items-center gap-2 text-xs"><input type="checkbox" className="h-4 w-4 accent-current" checked={up.replace} onChange={(e) => setUp({ ...up, replace: e.target.checked })} />Vorhandenes Bild mit dieser ID ersetzen (alle Verwendungen bleiben bestehen)</label>}
        {state.error && <p role="alert" className="mt-2 text-xs font-medium">— {state.error}</p>}
      </Card>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {media.map((m) => (
          <div key={m.id} className="overflow-hidden rounded-lg border border-dash-border bg-dash-surface">
            <div className="aspect-[4/3] bg-dash-subtle">
              {/* eslint-disable-next-line @next/next/no-img-element -- admin thumbnail */}
              {m.src ? <img src={m.src} alt={m.alt} className="h-full w-full object-cover grayscale" style={m.focal ? { objectPosition: m.focal } : undefined} /> : <div className="flex h-full items-center justify-center text-xs text-dash-muted">Platzhalter</div>}
            </div>
            <div className="space-y-1 p-3 text-xs">
              <p className="font-medium">{m.id}</p>
              <p className="text-dash-muted">{m.alt}</p>
              <p className="flex flex-wrap gap-1">{m.db ? <Badge tone="outline">Eigenes Bild</Badge> : m.credit ? <Badge tone="muted">Symbolbild</Badge> : <Badge tone="muted">Projektbild</Badge>}{m.sizeBytes ? <Badge tone="muted">{Math.round(m.sizeBytes / 1024)} KB</Badge> : null}</p>
              {m.db && <p className="text-dash-muted">{m.usage.length ? `Verwendet: ${m.usage.join(", ")}` : "Nicht verwendet"}</p>}
              {m.db && (
                <div className="flex gap-1 pt-1">
                  <button type="button" className={btn("ghost", "sm")} onClick={() => setEdit(m)}>Bearbeiten</button>
                  <button type="button" className={btn("ghost", "sm")} disabled={m.usage.length > 0 || !!busy} title={m.usage.length ? "Wird noch verwendet" : undefined} onClick={() => { if (window.confirm(`Bild „${m.id}“ endgültig löschen?`)) run(API("medium-loeschen"), { id: m.id }, "Bild gelöscht.", `del-${m.id}`); }}>Löschen</button>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
      {edit && <MediaEdit m={edit} onClose={() => setEdit(null)} />}
      {toastNode}
    </>
  );
}

function MediaEdit({ m, onClose }: { m: CmsMedia; onClose: () => void }) {
  const { run, busy, toastNode } = useApi();
  const [f, setF] = useState({ alt: m.alt, focal: m.focal ?? "", sortOrder: String(m.sortOrder) });
  return (
    <Dialog open onClose={onClose} title={`Bild bearbeiten: ${m.id}`}
      footer={<><button type="button" className={btn("ghost")} onClick={onClose}>Abbrechen</button><button type="button" className={btn("primary")} disabled={!!busy}
        onClick={async () => { if (await run(API("medium"), { id: m.id, alt: f.alt, focal: f.focal.trim() || null, sortOrder: Number(f.sortOrder) || 0 }, "Gespeichert.", "me")) onClose(); }}>Speichern</button></>}>
      <div className="space-y-3">
        <Field label="Alternativtext" htmlFor="me-alt"><input id="me-alt" className={inputCls} value={f.alt} onChange={(e) => setF({ ...f, alt: e.target.value })} /></Field>
        <Field label="Bildausschnitt (Fokus)" htmlFor="me-focal" hint="z. B. 50% 30% (links/oben in Prozent)"><input id="me-focal" className={inputCls} value={f.focal} onChange={(e) => setF({ ...f, focal: e.target.value })} /></Field>
        <Field label="Reihenfolge" htmlFor="me-order"><input id="me-order" inputMode="numeric" className={inputCls} value={f.sortOrder} onChange={(e) => setF({ ...f, sortOrder: e.target.value })} /></Field>
      </div>
      {toastNode}
    </Dialog>
  );
}
