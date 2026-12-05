"use client";

import Link from "next/link";
import { useState } from "react";
import { fmtDay, useApi } from "@/components/dashboard/personal/useApi";
import { Badge, Field, Table, Td, Th, btn, inputCls, textareaCls } from "@/components/dashboard/ui";
import type { AbsenceTypeRow, SettingsBundle, TypeRow } from "@/features/admin/types";
import { cn } from "@/lib/utils";
import { Check, SaveBar, Section, nul, numOrNull, type SettingsCaps } from "./SettingsLive";

const API = (a: string) => `/api/verwaltung/${a}`;
const yesNo = (v: boolean | null) => (v === null ? "nicht entschieden" : v ? "ja" : "nein");

/* ------------------------------------------------------------------ employment + absence types */

export function PeopleTab({ data, caps }: { data: SettingsBundle; caps: SettingsCaps }) {
  return (
    <>
      <EmploymentTypes rows={data.employmentTypes} canEdit={caps.employees} />
      <AbsenceTypes rows={data.absenceTypes} canEdit={caps.leave} />
    </>
  );
}

function EmploymentTypes({ rows, canEdit }: { rows: TypeRow[]; canEdit: boolean }) {
  const { run, busy, toastNode } = useApi();
  const [list, setList] = useState(rows.map((r) => ({ ...r, isNew: false })));
  return (
    <Section title="Beschäftigungsarten" description="Auswahl im Mitarbeiterprofil und im Bewerbungsformular. Inaktive Arten bleiben in der Historie erhalten.">
      <fieldset disabled={!canEdit}>
        <Table label="Beschäftigungsarten">
          <thead><tr><Th>Schlüssel</Th><Th>Bezeichnung</Th><Th>Reihenfolge</Th><Th>Aktiv</Th><Th /></tr></thead>
          <tbody>
            {list.map((r, i) => (
              <tr key={i}>
                <Td>{r.isNew ? <input aria-label="Schlüssel" className={inputCls} value={r.key} onChange={(e) => setList((l) => l.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} /> : <code className="text-xs">{r.key}</code>}</Td>
                <Td><input aria-label="Bezeichnung" className={inputCls} value={r.label} onChange={(e) => setList((l) => l.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} /></Td>
                <Td><input aria-label="Reihenfolge" inputMode="numeric" className={cn(inputCls, "w-20")} value={r.sortOrder} onChange={(e) => setList((l) => l.map((x, j) => (j === i ? { ...x, sortOrder: Number(e.target.value) || 0 } : x)))} /></Td>
                <Td><input aria-label="Aktiv" type="checkbox" className="h-4 w-4 accent-current" checked={r.isActive} onChange={(e) => setList((l) => l.map((x, j) => (j === i ? { ...x, isActive: e.target.checked } : x)))} /></Td>
                <Td className="text-right">{canEdit && <button type="button" className={btn("secondary", "sm")} disabled={busy === `et-${i}`} onClick={async () => { if (await run(API("beschaeftigungsart"), { key: r.key, isNew: r.isNew, label: r.label, sortOrder: r.sortOrder, isActive: r.isActive }, "Gespeichert.", `et-${i}`)) setList((l) => l.map((x, j) => (j === i ? { ...x, isNew: false } : x))); }}>Speichern</button>}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
        {canEdit && <button type="button" className={cn(btn("ghost", "sm"), "mt-3")} onClick={() => setList((l) => [...l, { key: "", label: "", sortOrder: (l.at(-1)?.sortOrder ?? 0) + 10, isActive: true, isNew: true }])}>+ Beschäftigungsart</button>}
      </fieldset>
      {toastNode}
    </Section>
  );
}

function AbsenceTypes({ rows, canEdit }: { rows: AbsenceTypeRow[]; canEdit: boolean }) {
  const { run, busy, toastNode } = useApi();
  const [list, setList] = useState(rows.map((r) => ({ ...r, isNew: false })));
  const patch = (i: number, c: Partial<AbsenceTypeRow>) => setList((l) => l.map((x, j) => (j === i ? { ...x, ...c } : x)));
  return (
    <Section title="Abwesenheitsarten" description="Ob eine Abwesenheit Arbeitszeit gutschreibt, ist teils gesetzlich (Urlaub, Krankheit) und sonst eine Entscheidung des Salons. „Nicht entschieden“ = keine Gutschrift.">
      <fieldset disabled={!canEdit} className="space-y-3">
        {list.map((r, i) => (
          <div key={i} className="grid gap-3 rounded-lg border border-dash-border p-3 md:grid-cols-[10rem_1fr_auto]">
            <div>{r.isNew ? <Field label="Schlüssel" htmlFor={`at-k-${i}`}><input id={`at-k-${i}`} className={inputCls} value={r.key} onChange={(e) => patch(i, { key: e.target.value })} /></Field> : <><code className="text-xs">{r.key}</code>{r.isSick && <Badge tone="muted" className="ml-1">Krankheit</Badge>}</>}</div>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Bezeichnung" htmlFor={`at-l-${i}`}><input id={`at-l-${i}`} className={inputCls} value={r.label} onChange={(e) => patch(i, { label: e.target.value })} /></Field>
              <Field label="Schreibt Arbeitszeit gut" htmlFor={`at-c-${i}`}>
                <select id={`at-c-${i}`} className={inputCls} value={r.creditsWorkingTime === null ? "" : r.creditsWorkingTime ? "ja" : "nein"} onChange={(e) => patch(i, { creditsWorkingTime: e.target.value === "" ? null : e.target.value === "ja" })}>
                  <option value="">Nicht entschieden</option><option value="ja">Ja</option><option value="nein">Nein</option>
                </select>
              </Field>
              <div className="flex flex-wrap gap-4 sm:col-span-2">
                {r.isNew && <Check id={`at-v-${i}`} label="Zieht Urlaubstage ab" checked={r.deductsVacation} onChange={(v) => patch(i, { deductsVacation: v })} />}
                {!r.isNew && <span className="text-xs text-dash-muted">Urlaubsabzug: {r.deductsVacation ? "ja" : "nein"} (nachträglich nicht änderbar)</span>}
                <Check id={`at-a-${i}`} label="Braucht Genehmigung" checked={r.requiresApproval} onChange={(v) => patch(i, { requiresApproval: v })} />
                <Check id={`at-p-${i}`} label="Halbe Tage möglich" checked={r.allowsPartial} onChange={(v) => patch(i, { allowsPartial: v })} />
                <Check id={`at-x-${i}`} label="Aktiv" checked={r.isActive} onChange={(v) => patch(i, { isActive: v })} />
              </div>
            </div>
            <div className="flex items-start justify-end">
              {canEdit && <button type="button" className={btn("secondary", "sm")} disabled={busy === `at-${i}`} onClick={async () => { if (await run(API("abwesenheitsart"), { ...r }, "Gespeichert.", `at-${i}`)) patch(i, { isNew: false } as Partial<AbsenceTypeRow>); }}>Speichern</button>}
            </div>
          </div>
        ))}
        {canEdit && <button type="button" className={btn("ghost", "sm")} onClick={() => setList((l) => [...l, { key: "", label: "", sortOrder: (l.at(-1)?.sortOrder ?? 0) + 10, isActive: true, deductsVacation: false, requiresApproval: true, isSick: false, allowsPartial: true, creditsWorkingTime: null, isNew: true }])}>+ Abwesenheitsart</button>}
      </fieldset>
      {toastNode}
    </Section>
  );
}

/* ------------------------------------------------------------------ business rules (summaries + links to their editors) */

const Row = ({ k, v }: { k: string; v: string }) => <div className="flex justify-between gap-4 py-1 text-sm"><dt className="text-dash-muted">{k}</dt><dd className="text-right">{v}</dd></div>;

export function RulesTab({ data, caps }: { data: SettingsBundle; caps: SettingsCaps }) {
  const a = data.attendance, p = data.payroll, r = data.recruitment, c = data.communication;
  const link = (href: string, ok: boolean) => ok ? <Link href={href} className={btn("secondary", "sm")}>Bearbeiten</Link> : <Badge tone="muted">Keine Berechtigung</Badge>;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="Zeiterfassung & Arbeitszeit" description="Toleranzen und Gutschriften sind Entscheidungen des Salons; die gesetzlichen Grenzen (ArbZG) sind nur nach rechtlicher Prüfung zu ändern." action={link("/admin/attendance?bereich=regeln", caps.attendance)}>
        {a ? <dl>
          <Row k="Toleranz Verspätung" v={`${a.lateToleranceMin} Min.`} /><Row k="Toleranz früher Feierabend" v={`${a.earlyToleranceMin} Min.`} />
          <Row k="Hinweis bei offener Stempelung nach" v={`${Math.round(a.openSessionAlertMin / 60)} Std.`} />
          <Row k="Feiertage gutschreiben" v={yesNo(a.creditPublicHolidays)} /><Row k="Betriebsschließung gutschreiben" v={yesNo(a.creditSalonClosures)} />
          <Row k="Tageshöchstarbeitszeit (gesetzlich)" v={`${a.dailyLimitMin / 60} Std. (bis ${a.dailyMaxMin / 60} Std. mit Ausgleich)`} />
          <Row k="Pausen (gesetzlich)" v={`${a.breakAfter6hMin} Min. ab 6 Std., ${a.breakAfter9hMin} Min. ab 9 Std.`} /><Row k="Ruhezeit" v={`${a.restPeriodMin / 60} Std.`} />
        </dl> : <p className="text-sm text-dash-muted">Keine Leseberechtigung.</p>}
      </Section>
      <Section title="Lohnvorbereitung" description="Freigabe durch zwei Personen ist Standard; der Einzelfreigabe-Modus braucht eine Begründung." action={link("/admin/payroll?bereich=einstellungen", caps.payroll)}>
        {p ? <dl><Row k="Vier-Augen-Freigabe" v={p.dualApprovalRequired ? "erforderlich" : "nicht erforderlich"} /><Row k="Einzelfreigabe-Modus" v={p.singleAdminMode ? `aktiv – ${p.singleAdminReason ?? ""}` : "aus"} /></dl> : <p className="text-sm text-dash-muted">Keine Leseberechtigung.</p>}
      </Section>
      <Section title="Bewerbungen" description="Formular, Initiativbewerbungen und Aufbewahrungsfristen." action={link("/admin/applications?bereich=datenschutz", caps.applications)}>
        {r ? <dl>
          <Row k="Initiativbewerbungen" v={r.unsolicitedEnabled ? "erlaubt" : "nicht erlaubt"} /><Row k="Datenschutzhinweis-Version" v={r.privacyNoticeVersion ?? "fehlt – Formular bleibt geschlossen"} />
          <Row k="Löschfrist" v={r.retentionMonths ? `${r.retentionMonths} Monate${r.retentionApprovedAt ? " (bestätigt)" : " (nicht bestätigt)"}` : "nicht entschieden"} />
          <Row k="Längere Aufbewahrung mit Einwilligung" v={r.keepOnFileMonths ? `${r.keepOnFileMonths} Monate` : "nicht angeboten"} />
        </dl> : <p className="text-sm text-dash-muted">Keine Leseberechtigung.</p>}
      </Section>
      <Section title="Kommunikation & Benachrichtigungen" description="Nachrichten zwischen Mitarbeitern, Aufbewahrung und die persönlichen Benachrichtigungseinstellungen." action={<Link href="/admin/nachrichten?bereich=einstellungen" className={btn("secondary", "sm")}>Öffnen</Link>}>
        {c ? <dl><Row k="Nachrichten zwischen Mitarbeitern" v={c.staffToStaff ? "erlaubt" : "nicht erlaubt"} /><Row k="Aufbewahrung Nachrichten" v={c.messageRetentionMonths ? `${c.messageRetentionMonths} Monate` : "nicht entschieden"} /><Row k="Aufbewahrung Benachrichtigungen" v={c.notificationRetentionMonths ? `${c.notificationRetentionMonths} Monate` : "nicht entschieden"} /></dl> : <p className="text-sm text-dash-muted">Persönliche Einstellungen unter „Nachrichten“.</p>}
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------------ privacy notices + retention */

export function PrivacyTab({ data, canEdit }: { data: SettingsBundle; canEdit: boolean }) {
  const { run, busy, toastNode } = useApi();
  const [nv, setNv] = useState({ scope: "anfrage" as "anfrage" | "bewerbung", version: "", summary: "" });
  const r = data.retention;
  const [ret, setRet] = useState({
    customersMonths: String(r?.customersMonths ?? ""), attendanceYears: String(r?.attendanceYears ?? ""), payrollYears: String(r?.payrollYears ?? ""),
    documentsYears: String(r?.documentsYears ?? ""), contentVersionsMonths: String(r?.contentVersionsMonths ?? ""), note: r?.note ?? "", approve: !!r?.approvedAt,
  });
  const active = { anfrage: data.booking[0]?.privacyNoticeVersion ?? null, bewerbung: data.recruitment?.privacyNoticeVersion ?? null };
  return (
    <>
      <Section title="Datenschutzhinweise (Versionen)" description="Jede Anfrage und Bewerbung speichert, welche Version angezeigt wurde. Nur rechtlich geprüfte Versionen können aktiviert werden; ohne aktive Version bleiben die Formulare geschlossen.">
        <dl className="mb-4 grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-dash-muted">Aktiv: Terminanfrage</dt><dd>{active.anfrage ?? <Badge tone="dashed">keine – Formular geschlossen</Badge>}</dd></div>
          <div><dt className="text-xs text-dash-muted">Aktiv: Bewerbung</dt><dd>{active.bewerbung ?? <Badge tone="dashed">keine – Formular geschlossen</Badge>}</dd></div>
        </dl>
        {data.privacy.length > 0 && (
          <Table label="Versionen">
            <thead><tr><Th>Bereich</Th><Th>Version</Th><Th>Status</Th><Th /></tr></thead>
            <tbody>
              {data.privacy.map((v) => (
                <tr key={v.id}>
                  <Td>{v.scope === "anfrage" ? "Terminanfrage" : "Bewerbung"}</Td>
                  <Td>{v.version}{v.summary && <span className="block text-xs text-dash-muted">{v.summary}</span>}</Td>
                  <Td>{v.activatedAt ? <Badge tone="solid">aktiviert {fmtDay(v.activatedAt)}</Badge> : v.legalReviewed ? <Badge tone="outline">geprüft</Badge> : <Badge tone="dashed">Entwurf – nicht geprüft</Badge>}</Td>
                  <Td className="text-right">
                    {canEdit && !v.activatedAt && !v.legalReviewed && <button type="button" className={btn("secondary", "sm")} onClick={() => { if (window.confirm("Bestätigen Sie, dass der Text dieser Version rechtlich geprüft wurde?")) run(API("datenschutz-geprueft"), { id: v.id, confirm: true }, "Als geprüft markiert.", `pv-${v.id}`); }}>Als geprüft markieren</button>}
                    {canEdit && v.legalReviewed && (active[v.scope] !== v.version) && <button type="button" className={btn("primary", "sm")} disabled={busy === `pa-${v.id}`} onClick={() => run(API("datenschutz-aktivieren"), { id: v.id }, "Version aktiviert.", `pa-${v.id}`)}>Aktivieren</button>}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {canEdit && (
          <div className="mt-4 grid gap-3 rounded-lg border border-dash-border bg-dash-raised p-4 md:grid-cols-[10rem_10rem_1fr_auto] md:items-end">
            <Field label="Bereich" htmlFor="pv-s"><select id="pv-s" className={inputCls} value={nv.scope} onChange={(e) => setNv({ ...nv, scope: e.target.value as typeof nv.scope })}><option value="anfrage">Terminanfrage</option><option value="bewerbung">Bewerbung</option></select></Field>
            <Field label="Version" htmlFor="pv-v"><input id="pv-v" className={inputCls} placeholder="z. B. 2027-01" value={nv.version} onChange={(e) => setNv({ ...nv, version: e.target.value })} /></Field>
            <Field label="Kurzbeschreibung (intern)" htmlFor="pv-x"><input id="pv-x" className={inputCls} value={nv.summary} onChange={(e) => setNv({ ...nv, summary: e.target.value })} /></Field>
            <button type="button" className={btn("secondary", "sm")} disabled={!nv.version.trim()} onClick={async () => { if (await run(API("datenschutz-neu"), { ...nv, summary: nul(nv.summary) }, "Version angelegt.", "pv-neu")) setNv({ ...nv, version: "", summary: "" }); }}>Anlegen</button>
          </div>
        )}
      </Section>
      <Section title="Aufbewahrungsfristen" description="Leer = noch nicht entschieden. Die Fristen werden erst nach Freigabe durch die Inhaberin/den Inhaber und rechtlicher Prüfung angewendet; bis dahin wird nichts automatisch gelöscht.">
        <fieldset disabled={!canEdit} className="grid gap-4 md:grid-cols-3">
          <Field label="Kundendaten (Monate nach letztem Termin)" htmlFor="rt-c"><input id="rt-c" inputMode="numeric" className={inputCls} value={ret.customersMonths} onChange={(e) => setRet({ ...ret, customersMonths: e.target.value })} /></Field>
          <Field label="Zeiterfassung (Jahre)" htmlFor="rt-a"><input id="rt-a" inputMode="numeric" className={inputCls} value={ret.attendanceYears} onChange={(e) => setRet({ ...ret, attendanceYears: e.target.value })} /></Field>
          <Field label="Lohnunterlagen (Jahre)" htmlFor="rt-p"><input id="rt-p" inputMode="numeric" className={inputCls} value={ret.payrollYears} onChange={(e) => setRet({ ...ret, payrollYears: e.target.value })} /></Field>
          <Field label="Personaldokumente (Jahre nach Austritt)" htmlFor="rt-d"><input id="rt-d" inputMode="numeric" className={inputCls} value={ret.documentsYears} onChange={(e) => setRet({ ...ret, documentsYears: e.target.value })} /></Field>
          <Field label="Website-Versionen (Monate)" htmlFor="rt-w"><input id="rt-w" inputMode="numeric" className={inputCls} value={ret.contentVersionsMonths} onChange={(e) => setRet({ ...ret, contentVersionsMonths: e.target.value })} /></Field>
          <Field label="Notiz (z. B. Quelle der Entscheidung)" htmlFor="rt-n"><textarea id="rt-n" rows={2} className={textareaCls} value={ret.note} onChange={(e) => setRet({ ...ret, note: e.target.value })} /></Field>
          <div className="md:col-span-3"><Check id="rt-ok" label="Diese Fristen sind von der Inhaberin/dem Inhaber freigegeben und rechtlich geprüft" checked={ret.approve} onChange={(v) => setRet({ ...ret, approve: v })} /></div>
        </fieldset>
        <p className="mt-2 text-xs text-dash-muted">Bewerbungen: Frist unter Bewerbungen → Einstellungen. Nachrichten/Benachrichtigungen: unter Nachrichten → Einstellungen.{r?.approvedAt ? ` Zuletzt freigegeben am ${fmtDay(r.approvedAt)}.` : ""}</p>
        {canEdit && <SaveBar busy={busy === "ret"} onSave={() => run(API("aufbewahrung"), {
          customersMonths: numOrNull(ret.customersMonths), attendanceYears: numOrNull(ret.attendanceYears), payrollYears: numOrNull(ret.payrollYears),
          documentsYears: numOrNull(ret.documentsYears), contentVersionsMonths: numOrNull(ret.contentVersionsMonths), note: nul(ret.note), approve: ret.approve,
        }, "Aufbewahrungsfristen gespeichert.", "ret")} />}
      </Section>
      {toastNode}
    </>
  );
}
