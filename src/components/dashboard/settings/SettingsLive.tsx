"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Tabs } from "@/components/dashboard/interactive";
import { fmtDay, useApi } from "@/components/dashboard/personal/useApi";
import { Badge, Card, EmptyState, Field, btn, inputCls, textareaCls } from "@/components/dashboard/ui";
import { AUDIENCE_DE, MODE_DE, WEEKDAYS, type LocationRow, type SettingsBundle, type UserRow, type PermissionRow } from "@/features/admin/types";
import { cn } from "@/lib/utils";
import { PeopleTab, PrivacyTab, RulesTab } from "./SettingsPeople";
import { UsersRoles } from "./UsersRoles";

export type SettingsCaps = { settings: boolean; employees: boolean; leave: boolean; roles: boolean; attendance: boolean; payroll: boolean; applications: boolean };
const API = (a: string) => `/api/verwaltung/${a}`;

/** Admin → Einstellungen (connected). Every tab saves to the database; RLS + MFA decide. */
export function SettingsLive({ data, users, caps, me, tab }: { data: SettingsBundle; users: { users: UserRow[]; permissions: PermissionRow[] } | null; caps: SettingsCaps; me: string; tab: string }) {
  const router = useRouter();
  const path = usePathname();
  const multi = data.locations.length > 1;
  const [loc, setLoc] = useState(data.locations[0]?.id ?? "");
  const setTab = (t: string) => router.replace(`${path}?bereich=${t}`, { scroll: false });
  const tabs = [
    { id: "salon", label: "Salon & Standorte" }, { id: "zeiten", label: "Öffnungszeiten" }, { id: "buchung", label: "Buchung" },
    { id: "personal", label: "Beschäftigung & Abwesenheit" }, { id: "regeln", label: "Betriebsregeln" }, { id: "datenschutz", label: "Datenschutz & Aufbewahrung" },
    ...(users ? [{ id: "benutzer", label: "Benutzer & Rollen" }] : []),
  ];
  const locPicker = multi && (tab === "zeiten" || tab === "buchung") ? (
    <div className="mb-4 flex items-center gap-2">
      <label htmlFor="set-loc" className="text-xs font-medium">Standort</label>
      <select id="set-loc" className={cn(inputCls, "max-w-xs")} value={loc} onChange={(e) => setLoc(e.target.value)}>
        {data.locations.map((l) => <option key={l.id} value={l.id}>{l.name}{l.isDefault ? " (Hauptstandort)" : ""}</option>)}
      </select>
    </div>
  ) : null;
  return (
    <>
      <Tabs label="Einstellungsbereiche" value={tab} onChange={setTab} tabs={tabs} />
      <div className="mt-6">
        {!caps.settings && ["salon", "zeiten", "buchung", "datenschutz"].includes(tab) && (
          <p role="note" className="mb-4 rounded-lg border border-dashed border-dash-muted bg-dash-raised px-4 py-3 text-xs text-dash-muted">Nur lesen: Für Änderungen ist die Berechtigung „Salon-Einstellungen verwalten“ nötig.</p>
        )}
        {locPicker}
        {tab === "salon" && <SalonTab data={data} canEdit={caps.settings} />}
        {tab === "zeiten" && <HoursTab key={loc} data={data} loc={loc} canEdit={caps.settings} />}
        {tab === "buchung" && <BookingTab key={loc} data={data} loc={loc} canEdit={caps.settings} />}
        {tab === "personal" && <PeopleTab data={data} caps={caps} />}
        {tab === "regeln" && <RulesTab data={data} caps={caps} />}
        {tab === "datenschutz" && <PrivacyTab data={data} canEdit={caps.settings} />}
        {tab === "benutzer" && users && <UsersRoles data={users} canRoles={caps.roles} me={me} />}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ helpers */

export function Section({ title, description, children, action }: { title: string; description?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return <Card title={title} description={description} action={action} className="mb-4">{children}</Card>;
}
export function SaveBar({ busy, disabled, label = "Speichern", onSave }: { busy: boolean; disabled?: boolean; label?: string; onSave: () => void }) {
  return (
    <div className="mt-4 flex justify-end">
      <button type="button" className={btn("primary", "sm")} disabled={busy || disabled} onClick={onSave}>{busy ? "Speichert …" : label}</button>
    </div>
  );
}
export const nul = (v: string) => (v.trim() ? v.trim() : null);
export const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));
export function Check({ id, label, checked, onChange, disabled, hint }: { id: string; label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; hint?: string }) {
  return (
    <label htmlFor={id} className="flex items-start gap-2 text-sm">
      <input id={id} type="checkbox" className="mt-0.5 h-4 w-4 accent-current" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}{hint && <span className="block text-xs text-dash-muted">{hint}</span>}</span>
    </label>
  );
}

/* ------------------------------------------------------------------ Salon & locations */

function SalonTab({ data, canEdit }: { data: SettingsBundle; canEdit: boolean }) {
  const { run, busy, toastNode } = useApi();
  const b = data.business;
  const [f, setF] = useState({
    name: b.name, shortName: b.shortName, tagline: b.tagline ?? "", description: b.description ?? "", bookingsEnabled: b.bookingsEnabled,
    ownerName: b.ownerName ?? "", vatId: b.vatId ?? "", chamber: b.chamber ?? "", registrationNumber: b.registrationNumber ?? "",
    social: b.social.map((x) => ({ ...x })),
  });
  const set = (k: keyof typeof f, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const save = () => run(API("salon"), {
    ...f, tagline: nul(f.tagline), description: nul(f.description), ownerName: nul(f.ownerName), vatId: nul(f.vatId), chamber: nul(f.chamber),
    registrationNumber: nul(f.registrationNumber), social: f.social.filter((s) => s.label.trim() || s.href.trim()),
  }, "Salondaten gespeichert – die Website wird aktualisiert.", "salon");
  return (
    <>
      <Section title="Salon" description="Name und Beschreibung erscheinen auf der Website, im Kopfbereich und in den Rechtstexten.">
        <fieldset disabled={!canEdit} className="grid gap-4 md:grid-cols-2">
          <Field label="Name" htmlFor="s-name"><input id="s-name" className={inputCls} value={f.name} onChange={(e) => set("name", e.target.value)} /></Field>
          <Field label="Kurzname" htmlFor="s-short"><input id="s-short" className={inputCls} value={f.shortName} onChange={(e) => set("shortName", e.target.value)} /></Field>
          <Field label="Zusatz (Tagline)" htmlFor="s-tag"><input id="s-tag" className={inputCls} value={f.tagline} onChange={(e) => set("tagline", e.target.value)} /></Field>
          <Field label="Kurzbeschreibung" htmlFor="s-desc"><textarea id="s-desc" rows={2} className={textareaCls} value={f.description} onChange={(e) => set("description", e.target.value)} /></Field>
          <div className="md:col-span-2"><Check id="s-book" label="Terminanfragen und Buchungen insgesamt erlauben" hint="Aus = auf der Website keine Anfragen (Notschalter, z. B. bei Betriebsurlaub)." checked={f.bookingsEnabled} onChange={(v) => set("bookingsEnabled", v)} /></div>
        </fieldset>
      </Section>
      <Section title="Rechtliche Angaben (Impressum)" description="Leer = noch nicht angegeben. Die Website zeigt dann einen deutlichen Platzhalter – nichts wird erfunden.">
        <fieldset disabled={!canEdit} className="grid gap-4 md:grid-cols-2">
          <Field label="Inhaber/in" htmlFor="s-own"><input id="s-own" className={inputCls} value={f.ownerName} onChange={(e) => set("ownerName", e.target.value)} /></Field>
          <Field label="USt-IdNr." htmlFor="s-vat"><input id="s-vat" className={inputCls} value={f.vatId} onChange={(e) => set("vatId", e.target.value)} /></Field>
          <Field label="Kammer" htmlFor="s-ch"><input id="s-ch" className={inputCls} value={f.chamber} onChange={(e) => set("chamber", e.target.value)} /></Field>
          <Field label="Register-/Betriebsnummer" htmlFor="s-reg"><input id="s-reg" className={inputCls} value={f.registrationNumber} onChange={(e) => set("registrationNumber", e.target.value)} /></Field>
        </fieldset>
      </Section>
      <Section title="Social Media" description="Nur https-Links. Leere Zeilen werden ignoriert.">
        <fieldset disabled={!canEdit} className="space-y-2">
          {f.social.map((s, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[10rem_1fr_auto]">
              <input aria-label="Bezeichnung" className={inputCls} placeholder="z. B. Instagram" value={s.label} onChange={(e) => set("social", f.social.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
              <input aria-label="Link" className={inputCls} placeholder="https://…" value={s.href} onChange={(e) => set("social", f.social.map((x, j) => (j === i ? { ...x, href: e.target.value } : x)))} />
              <button type="button" className={btn("ghost", "sm")} onClick={() => set("social", f.social.filter((_, j) => j !== i))}>Entfernen</button>
            </div>
          ))}
          {f.social.length < 8 && <button type="button" className={btn("secondary", "sm")} onClick={() => set("social", [...f.social, { label: "", href: "" }])}>+ Link</button>}
        </fieldset>
        {canEdit && <SaveBar busy={busy === "salon"} onSave={save} />}
      </Section>
      <Locations data={data} canEdit={canEdit} />
      {toastNode}
    </>
  );
}

function Locations({ data, canEdit }: { data: SettingsBundle; canEdit: boolean }) {
  const [edit, setEdit] = useState<LocationRow | "neu" | null>(null);
  return (
    <Section title="Standorte" description={data.locations.length === 1 ? "Ein Standort – Mehrstandort-Funktionen bleiben ausgeblendet, bis ein weiterer Standort angelegt wird." : `${data.locations.length} Standorte`}
      action={canEdit ? <button type="button" className={btn("secondary", "sm")} onClick={() => setEdit("neu")}>+ Standort</button> : undefined}>
      <ul className="divide-y divide-dash-border">
        {data.locations.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center gap-3 py-3">
            <div className="mr-auto">
              <p className="text-sm font-medium">{l.name} {l.isDefault && <Badge tone="solid">Hauptstandort</Badge>} {!l.isActive && <Badge tone="strike">Inaktiv</Badge>}</p>
              <p className="text-xs text-dash-muted">{[l.street, [l.postalCode, l.city].filter(Boolean).join(" ")].filter(Boolean).join(", ") || "Adresse fehlt"} · {l.phoneDisplay ?? "Telefon fehlt"} · {l.email ?? "E-Mail fehlt"}</p>
              <p className="text-xs text-dash-muted">Feiertage: {data.regions.find((r) => r.code === l.holidayRegion)?.name ?? "Region fehlt"} · {l.closedOnPublicHolidays === null ? "Schließung an Feiertagen nicht bestätigt (gilt als geschlossen)" : l.closedOnPublicHolidays ? "an Feiertagen geschlossen" : "an Feiertagen geöffnet"}</p>
            </div>
            {canEdit && <button type="button" className={btn("ghost", "sm")} onClick={() => setEdit(l)}>Bearbeiten</button>}
          </li>
        ))}
      </ul>
      {edit && <LocationForm key={edit === "neu" ? "neu" : edit.id} loc={edit === "neu" ? null : edit} regions={data.regions} onDone={() => setEdit(null)} />}
    </Section>
  );
}

function LocationForm({ loc, regions, onDone }: { loc: LocationRow | null; regions: SettingsBundle["regions"]; onDone: () => void }) {
  const { run, busy, toastNode } = useApi();
  const [f, setF] = useState({
    slug: loc?.slug ?? "", name: loc?.name ?? "", street: loc?.street ?? "", postalCode: loc?.postalCode ?? "", city: loc?.city ?? "",
    phoneDisplay: loc?.phoneDisplay ?? "", phoneE164: loc?.phoneE164 ?? "", email: loc?.email ?? "", holidayRegion: loc?.holidayRegion ?? "DE-HE",
    closed: loc?.closedOnPublicHolidays === null || loc?.closedOnPublicHolidays === undefined ? "offen" : loc.closedOnPublicHolidays ? "ja" : "nein",
    isActive: loc?.isActive ?? true,
  });
  const set = (k: keyof typeof f, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  async function save() {
    const r = await run(API("standort"), {
      id: loc?.id, slug: loc ? undefined : f.slug.trim(), name: f.name, street: nul(f.street), postalCode: nul(f.postalCode), city: nul(f.city),
      phoneDisplay: nul(f.phoneDisplay), phoneE164: nul(f.phoneE164), email: nul(f.email), holidayRegion: nul(f.holidayRegion),
      closedOnPublicHolidays: f.closed === "offen" ? null : f.closed === "ja", isActive: f.isActive,
    }, loc ? "Standort gespeichert." : "Standort angelegt – Buchung startet mit „Nur Terminanfrage“.", "standort");
    if (r) onDone();
  }
  return (
    <div className="mt-4 rounded-lg border border-dash-border bg-dash-raised p-4">
      <p className="mb-3 text-sm font-semibold">{loc ? `Standort bearbeiten: ${loc.name}` : "Neuer Standort"}</p>
      <div className="grid gap-3 md:grid-cols-2">
        {!loc && <Field label="Kurzbezeichnung (URL)" htmlFor="l-slug" hint="z. B. wiesbaden-nord"><input id="l-slug" className={inputCls} value={f.slug} onChange={(e) => set("slug", e.target.value)} /></Field>}
        <Field label="Name" htmlFor="l-name"><input id="l-name" className={inputCls} value={f.name} onChange={(e) => set("name", e.target.value)} /></Field>
        <Field label="Straße und Hausnummer" htmlFor="l-street"><input id="l-street" className={inputCls} value={f.street} onChange={(e) => set("street", e.target.value)} /></Field>
        <div className="grid grid-cols-[7rem_1fr] gap-2">
          <Field label="PLZ" htmlFor="l-plz"><input id="l-plz" className={inputCls} value={f.postalCode} onChange={(e) => set("postalCode", e.target.value)} /></Field>
          <Field label="Ort" htmlFor="l-city"><input id="l-city" className={inputCls} value={f.city} onChange={(e) => set("city", e.target.value)} /></Field>
        </div>
        <Field label="Telefon (Anzeige)" htmlFor="l-ph"><input id="l-ph" className={inputCls} value={f.phoneDisplay} onChange={(e) => set("phoneDisplay", e.target.value)} /></Field>
        <Field label="Telefon (international, für Anruf-Links)" htmlFor="l-e164" hint="z. B. +49611…"><input id="l-e164" className={inputCls} value={f.phoneE164} onChange={(e) => set("phoneE164", e.target.value)} /></Field>
        <Field label="E-Mail" htmlFor="l-mail"><input id="l-mail" type="email" className={inputCls} value={f.email} onChange={(e) => set("email", e.target.value)} /></Field>
        <Field label="Feiertagsregion" htmlFor="l-reg"><select id="l-reg" className={inputCls} value={f.holidayRegion} onChange={(e) => set("holidayRegion", e.target.value)}>{regions.map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}</select></Field>
        <Field label="An gesetzlichen Feiertagen" htmlFor="l-cl" hint="Entscheidung der Inhaberin/des Inhabers. Offen = gilt als geschlossen.">
          <select id="l-cl" className={inputCls} value={f.closed} onChange={(e) => set("closed", e.target.value)}>
            <option value="offen">Noch nicht entschieden</option><option value="ja">Geschlossen</option><option value="nein">Geöffnet</option>
          </select>
        </Field>
        {loc && !loc.isDefault && <Check id="l-act" label="Standort aktiv" checked={f.isActive} onChange={(v) => set("isActive", v)} />}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className={btn("ghost", "sm")} onClick={onDone}>Abbrechen</button>
        <button type="button" className={btn("primary", "sm")} disabled={busy === "standort"} onClick={save}>Speichern</button>
      </div>
      {toastNode}
    </div>
  );
}

/* ------------------------------------------------------------------ opening hours, exceptions, holidays */

type Iv = { opens: string; closes: string };
function HoursTab({ data, loc, canEdit }: { data: SettingsBundle; loc: string; canEdit: boolean }) {
  const { run, busy, toastNode } = useApi();
  const initial = () => Array.from({ length: 7 }, (_, i) => data.hours.filter((h) => h.locationId === loc && h.weekday === i + 1).map((h) => ({ opens: h.opens, closes: h.closes })));
  const [days, setDays] = useState<Iv[][]>(initial);
  const [exc, setExc] = useState({ startsOn: "", endsOn: "", kind: "closed" as "closed" | "special_hours", label: "", note: "", opens: "10:00", closes: "14:00" });
  const [hol, setHol] = useState({ date: "", name: "" });
  const location = data.locations.find((l) => l.id === loc);
  const patch = (d: number, i: number, k: keyof Iv, v: string) => setDays((all) => all.map((list, j) => (j === d ? list.map((x, m) => (m === i ? { ...x, [k]: v } : x)) : list)));
  const exceptions = data.exceptions.filter((x) => x.locationId === loc);
  const holidays = data.holidays.filter((h) => h.regionCode === location?.holidayRegion);
  return (
    <>
      <Section title="Wöchentliche Öffnungszeiten" description="Mehrere Zeiten pro Tag = Mittagspause dazwischen. Kein Eintrag = geschlossen.">
        <fieldset disabled={!canEdit} className="divide-y divide-dash-border">
          {days.map((list, d) => (
            <div key={d} className="flex flex-wrap items-center gap-2 py-2">
              <span className="w-28 text-sm font-medium">{WEEKDAYS[d]}</span>
              {list.length === 0 && <span className="text-sm text-dash-muted">geschlossen</span>}
              {list.map((iv, i) => (
                <span key={i} className="flex items-center gap-1">
                  <input aria-label={`${WEEKDAYS[d]} öffnet`} type="time" className={cn(inputCls, "w-28")} value={iv.opens} onChange={(e) => patch(d, i, "opens", e.target.value)} />
                  <span aria-hidden="true">–</span>
                  <input aria-label={`${WEEKDAYS[d]} schließt`} type="time" className={cn(inputCls, "w-28")} value={iv.closes} onChange={(e) => patch(d, i, "closes", e.target.value)} />
                  <button type="button" className={btn("ghost", "sm")} aria-label="Zeit entfernen" onClick={() => setDays((all) => all.map((l, j) => (j === d ? l.filter((_, m) => m !== i) : l)))}>×</button>
                </span>
              ))}
              {list.length < 4 && <button type="button" className={btn("ghost", "sm")} onClick={() => setDays((all) => all.map((l, j) => (j === d ? [...l, { opens: "09:00", closes: "18:00" }] : l)))}>+ Zeit</button>}
            </div>
          ))}
        </fieldset>
        {canEdit && <SaveBar busy={busy === "zeiten"} onSave={() => run(API("oeffnungszeiten"), { locationId: loc, days: days.map((intervals, i) => ({ weekday: i + 1, intervals })) }, "Öffnungszeiten gespeichert – die Website wird aktualisiert.", "zeiten")} />}
      </Section>

      <Section title="Sonderöffnungszeiten, Betriebsurlaub und Schließtage" description="Ausnahmen haben Vorrang vor Feiertagen und den wöchentlichen Zeiten.">
        {exceptions.length === 0 ? <EmptyState title="Keine Ausnahmen eingetragen" /> : (
          <ul className="mb-4 divide-y divide-dash-border">
            {exceptions.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <span className="mr-auto">
                  <span className="font-medium">{x.label}</span> · {fmtDay(x.startsOn)}{x.endsOn !== x.startsOn ? ` – ${fmtDay(x.endsOn)}` : ""} · {x.kind === "closed" ? "geschlossen" : x.hours.map((h) => `${h.opens}–${h.closes}`).join(", ")}
                  {x.note && <span className="block text-xs text-dash-muted">Intern: {x.note}</span>}
                </span>
                {canEdit && <button type="button" className={btn("ghost", "sm")} disabled={busy === `x-${x.id}`} onClick={() => run(API("ausnahme-loeschen"), { id: x.id }, "Ausnahme entfernt.", `x-${x.id}`)}>Entfernen</button>}
              </li>
            ))}
          </ul>
        )}
        {canEdit && (
          <div className="grid gap-3 rounded-lg border border-dash-border bg-dash-raised p-4 md:grid-cols-3">
            <Field label="Art" htmlFor="x-kind"><select id="x-kind" className={inputCls} value={exc.kind} onChange={(e) => setExc({ ...exc, kind: e.target.value as typeof exc.kind })}><option value="closed">Geschlossen (Zeitraum)</option><option value="special_hours">Sonderöffnungszeit (ein Tag)</option></select></Field>
            <Field label="Von" htmlFor="x-from"><input id="x-from" type="date" className={inputCls} value={exc.startsOn} onChange={(e) => setExc({ ...exc, startsOn: e.target.value, endsOn: exc.endsOn || e.target.value })} /></Field>
            <Field label="Bis" htmlFor="x-to"><input id="x-to" type="date" className={inputCls} disabled={exc.kind === "special_hours"} value={exc.kind === "special_hours" ? exc.startsOn : exc.endsOn} onChange={(e) => setExc({ ...exc, endsOn: e.target.value })} /></Field>
            <Field label="Bezeichnung (öffentlich)" htmlFor="x-label"><input id="x-label" className={inputCls} placeholder="z. B. Betriebsurlaub" value={exc.label} onChange={(e) => setExc({ ...exc, label: e.target.value })} /></Field>
            <Field label="Interne Notiz" htmlFor="x-note"><input id="x-note" className={inputCls} value={exc.note} onChange={(e) => setExc({ ...exc, note: e.target.value })} /></Field>
            {exc.kind === "special_hours" && (
              <div className="flex items-end gap-1">
                <input aria-label="Öffnet" type="time" className={inputCls} value={exc.opens} onChange={(e) => setExc({ ...exc, opens: e.target.value })} />
                <input aria-label="Schließt" type="time" className={inputCls} value={exc.closes} onChange={(e) => setExc({ ...exc, closes: e.target.value })} />
              </div>
            )}
            <div className="md:col-span-3 flex justify-end">
              <button type="button" className={btn("primary", "sm")} disabled={busy === "ausnahme" || !exc.startsOn || exc.label.trim().length < 2}
                onClick={async () => {
                  const ok = await run(API("ausnahme"), {
                    locationId: loc, startsOn: exc.startsOn, endsOn: exc.kind === "special_hours" ? exc.startsOn : exc.endsOn || exc.startsOn, kind: exc.kind,
                    label: exc.label, note: nul(exc.note), hours: exc.kind === "special_hours" ? [{ opens: exc.opens, closes: exc.closes }] : [],
                  }, "Ausnahme gespeichert.", "ausnahme");
                  if (ok) setExc({ ...exc, startsOn: "", endsOn: "", label: "", note: "" });
                }}>Ausnahme hinzufügen</button>
            </div>
          </div>
        )}
      </Section>

      <Section title={`Feiertage ${location ? `(${data.regions.find((r) => r.code === location.holidayRegion)?.name ?? "keine Region"})` : ""}`}
        description="Gesetzliche Feiertage werden automatisch berechnet. Zusätzliche Schließtage können ergänzt werden.">
        {holidays.length === 0 ? <EmptyState title="Keine Feiertage für diese Region" text="Bitte beim Standort eine Feiertagsregion wählen." /> : (
          <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {holidays.map((h) => (
              <li key={h.date} className="flex items-center gap-2">
                <span className="w-24 tabular-nums text-dash-muted">{fmtDay(h.date)}</span><span className="mr-auto">{h.name}</span>
                {h.source === "manual" ? (canEdit && <button type="button" className={btn("ghost", "sm")} onClick={() => run(API("feiertag-loeschen"), { regionCode: h.regionCode, date: h.date }, "Eintrag entfernt.", `h-${h.date}`)}>Entfernen</button>) : <Badge tone="muted">gesetzlich</Badge>}
              </li>
            ))}
          </ul>
        )}
        {canEdit && location?.holidayRegion && (
          <div className="mt-4 flex flex-wrap items-end gap-2">
            <Field label="Datum" htmlFor="h-date"><input id="h-date" type="date" className={inputCls} value={hol.date} onChange={(e) => setHol({ ...hol, date: e.target.value })} /></Field>
            <Field label="Bezeichnung" htmlFor="h-name"><input id="h-name" className={inputCls} value={hol.name} onChange={(e) => setHol({ ...hol, name: e.target.value })} /></Field>
            <button type="button" className={btn("secondary", "sm")} disabled={!hol.date || hol.name.trim().length < 2} onClick={async () => { if (await run(API("feiertag"), { regionCode: location.holidayRegion, date: hol.date, name: hol.name }, "Feiertag ergänzt.", "feiertag")) setHol({ date: "", name: "" }); }}>Ergänzen</button>
          </div>
        )}
      </Section>
      {toastNode}
    </>
  );
}

/* ------------------------------------------------------------------ booking */

function BookingTab({ data, loc, canEdit }: { data: SettingsBundle; loc: string; canEdit: boolean }) {
  const { run, busy, toastNode } = useApi();
  const b = data.booking.find((x) => x.locationId === loc);
  const [f, setF] = useState(() => ({
    mode: b?.mode ?? "REQUEST_ONLY", approvalMode: b?.approvalMode ?? "", cancellationPolicy: b?.cancellationPolicy ?? "",
    requestMinLeadDays: String(b?.requestMinLeadDays ?? 0), requestMaxDaysAhead: String(b?.requestMaxDaysAhead ?? 90),
    requestMinMinutesBeforeClosing: String(b?.requestMinMinutesBeforeClosing ?? 30), walkInEnabled: b?.walkInEnabled ?? false,
    walkInTitle: b?.walkInTitle ?? "", walkInText: b?.walkInText ?? "", walkInBookingNotice: b?.walkInBookingNotice ?? "",
  }));
  const [rules, setRules] = useState(() => (["herren", "damen", "kinder"] as const).map((a) => ({ audience: a, requestsEnabled: data.audienceRules.find((r) => r.locationId === loc && r.audience === a)?.requestsEnabled ?? true })));
  const [walk, setWalk] = useState(() => new Set(data.walkIn.filter((w) => w.locationId === loc).map((w) => `${w.audience}:${w.weekday}`)));
  if (!b) return <EmptyState title="Keine Buchungseinstellungen" text="Für diesen Standort fehlen Buchungseinstellungen." />;
  const set = (k: keyof typeof f, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  return (
    <>
      <Section title="Buchungsmodus" description="Online-Buchung bleibt gesperrt, bis die Buchungslogik (Leistungsdauern, Verfügbarkeit) technisch freigegeben ist.">
        <fieldset disabled={!canEdit} className="grid gap-4 md:grid-cols-2">
          <Field label="Modus" htmlFor="b-mode">
            <select id="b-mode" className={inputCls} value={f.mode} onChange={(e) => set("mode", e.target.value)}>
              {(Object.keys(MODE_DE) as (keyof typeof MODE_DE)[]).map((m) => <option key={m} value={m} disabled={!b.onlineBookingActive && (m === "ONLINE_ONLY" || m === "BOTH")}>{MODE_DE[m]}{!b.onlineBookingActive && (m === "ONLINE_ONLY" || m === "BOTH") ? " – noch nicht verfügbar" : ""}</option>)}
            </select>
          </Field>
          <Field label="Freigabe von Anfragen" htmlFor="b-appr" hint="Entscheidung der Inhaberin/des Inhabers. Bis dahin: jede Anfrage wird manuell bestätigt.">
            <select id="b-appr" className={inputCls} value={f.approvalMode} onChange={(e) => set("approvalMode", e.target.value)}>
              <option value="">Noch nicht entschieden (manuell)</option><option value="manual">Immer manuell bestätigen</option><option value="auto">Automatisch (erst mit Online-Buchung)</option><option value="hybrid">Gemischt</option>
            </select>
          </Field>
          <Field label="Frühester Wunschtermin (Tage ab heute)" htmlFor="b-lead"><input id="b-lead" inputMode="numeric" className={inputCls} value={f.requestMinLeadDays} onChange={(e) => set("requestMinLeadDays", e.target.value)} /></Field>
          <Field label="Buchungshorizont (Tage im Voraus)" htmlFor="b-max"><input id="b-max" inputMode="numeric" className={inputCls} value={f.requestMaxDaysAhead} onChange={(e) => set("requestMaxDaysAhead", e.target.value)} /></Field>
          <Field label="Letzter Wunschtermin vor Ladenschluss (Minuten)" htmlFor="b-close"><input id="b-close" inputMode="numeric" className={inputCls} value={f.requestMinMinutesBeforeClosing} onChange={(e) => set("requestMinMinutesBeforeClosing", e.target.value)} /></Field>
          <Field label="Stornierungsregel (öffentlich)" htmlFor="b-cancel" hint="Leer = keine Regel veröffentlicht. Bitte nur eine vom Salon festgelegte Regel eintragen.">
            <textarea id="b-cancel" rows={3} className={textareaCls} value={f.cancellationPolicy} onChange={(e) => set("cancellationPolicy", e.target.value)} />
          </Field>
        </fieldset>
      </Section>
      <Section title="Hinweis „ohne Termin“" description="Text, der an den gewählten Tagen auf der Website statt freier Termine erscheint.">
        <fieldset disabled={!canEdit} className="grid gap-4 md:grid-cols-2">
          <div className="md:col-span-2"><Check id="b-walk" label="Hinweis „ohne Termin“ anzeigen" checked={f.walkInEnabled} onChange={(v) => set("walkInEnabled", v)} /></div>
          <Field label="Titel" htmlFor="b-wt"><input id="b-wt" className={inputCls} value={f.walkInTitle} onChange={(e) => set("walkInTitle", e.target.value)} /></Field>
          <Field label="Text" htmlFor="b-wx"><textarea id="b-wx" rows={2} className={textareaCls} value={f.walkInText} onChange={(e) => set("walkInText", e.target.value)} /></Field>
          <Field label="Hinweis im Anfrageformular" htmlFor="b-wn"><textarea id="b-wn" rows={2} className={textareaCls} value={f.walkInBookingNotice} onChange={(e) => set("walkInBookingNotice", e.target.value)} /></Field>
        </fieldset>
        {canEdit && <SaveBar busy={busy === "buchung"} onSave={() => run(API("buchung"), {
          locationId: loc, mode: f.mode, approvalMode: f.approvalMode || null, cancellationPolicy: nul(f.cancellationPolicy),
          requestMinLeadDays: Number(f.requestMinLeadDays), requestMaxDaysAhead: Number(f.requestMaxDaysAhead), requestMinMinutesBeforeClosing: Number(f.requestMinMinutesBeforeClosing),
          walkInEnabled: f.walkInEnabled, walkInTitle: nul(f.walkInTitle), walkInText: nul(f.walkInText), walkInBookingNotice: nul(f.walkInBookingNotice),
        }, "Buchungseinstellungen gespeichert.", "buchung")} />}
      </Section>
      <Section title="Bereiche und Tage ohne Termin" description="Pro Bereich: Terminanfragen erlauben, und an welchen Wochentagen nur ohne Termin bedient wird.">
        <fieldset disabled={!canEdit} className="space-y-4">
          {rules.map((r, i) => (
            <div key={r.audience} className="rounded-lg border border-dash-border p-3">
              <Check id={`b-r-${r.audience}`} label={`${AUDIENCE_DE[r.audience]}: Terminanfragen erlauben`} checked={r.requestsEnabled} onChange={(v) => setRules((l) => l.map((x, j) => (j === i ? { ...x, requestsEnabled: v } : x)))} />
              <div className="mt-2 flex flex-wrap gap-3 text-xs">
                <span className="text-dash-muted">Nur ohne Termin:</span>
                {WEEKDAYS.map((w, d) => {
                  const k = `${r.audience}:${d + 1}`;
                  return (
                    <label key={k} className="flex items-center gap-1">
                      <input type="checkbox" className="h-3.5 w-3.5 accent-current" checked={walk.has(k)} onChange={(e) => setWalk((s) => { const n = new Set(s); if (e.target.checked) n.add(k); else n.delete(k); return n; })} />{w.slice(0, 2)}
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </fieldset>
        {canEdit && <SaveBar busy={busy === "bereiche"} onSave={() => run(API("bereiche"), {
          locationId: loc, rules, walkIn: [...walk].map((k) => { const [audience, wd] = k.split(":"); return { audience, weekday: Number(wd) }; }),
        }, "Bereiche gespeichert.", "bereiche")} />}
      </Section>
      {toastNode}
    </>
  );
}
