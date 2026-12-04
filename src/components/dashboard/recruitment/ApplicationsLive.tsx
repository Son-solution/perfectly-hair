"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmDialog, Dialog, Tabs } from "@/components/dashboard/interactive";
import { Badge, Card, EmptyState, Field, Stat, Table, Td, Th, btn, inputCls, textareaCls, type BadgeTone } from "@/components/dashboard/ui";
import { useApi } from "@/components/dashboard/personal/useApi";
import {
  APPLICATION_STATUS_DE, EVENT_DE, NEXT_STATUS, SCAN_DE, VACANCY_STATUS_DE,
  type ApplicationDetail, type ApplicationRow, type ApplicationStatus, type RecruitmentSettings, type RecruitmentStats,
  type RetentionCandidate, type VacancyRow, type VacancyStatus,
} from "@/features/recruitment/types";

const TONE: Record<ApplicationStatus, BadgeTone> = {
  neu: "solid", in_pruefung: "dashed", gespraech: "outline", angenommen: "outline", abgelehnt: "strike", zurueckgezogen: "muted", archiviert: "muted",
};
const A = (x: string) => `/api/bewerbungen/${x}`;
const berlin = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dt = (iso: string | null) => (iso ? berlin.format(new Date(iso)) : "–");
const day = (iso: string | null) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("de-DE", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" }) : "–");

type Overview = { vacancies: VacancyRow[]; settings: RecruitmentSettings; stats: RecruitmentStats; employmentTypes: { key: string; label: string }[]; retention: RetentionCandidate[] };
type Props = {
  tab: "bewerbungen" | "stellen" | "datenschutz";
  rows: ApplicationRow[]; total: number; page: number; pageSize: number; query: string; status: string; vacancy: string;
  detail: ApplicationDetail | null; overview: Overview; canConvert: boolean;
};

/** Recruitment with real data: applications, vacancies, privacy + retention. Admins with applications.manage only. */
export function ApplicationsLive(p: Props) {
  const router = useRouter();
  const st = p.overview.stats;
  const href = (o: Record<string, string | number | undefined>) => {
    const u = new URLSearchParams();
    const merged = { bereich: p.tab === "bewerbungen" ? undefined : p.tab, q: p.query || undefined, status: p.status || undefined, stelle: p.vacancy || undefined,
      seite: p.page > 1 ? p.page : undefined, bewerbung: p.detail?.id, ...o };
    for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "" && v !== 1) u.set(k, String(v));
    return `/admin/applications${u.size ? `?${u}` : ""}`;
  };
  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-5">
        <Stat label="Neu" value={st.byStatus.neu ?? 0} emphasis={(st.byStatus.neu ?? 0) > 0} />
        <Stat label="In Prüfung" value={st.byStatus.in_pruefung ?? 0} />
        <Stat label="Gespräche" value={st.byStatus.gespraech ?? 0} hint={`${st.interviewsUpcoming} geplant`} />
        <Stat label="Eingänge (30 Tage)" value={st.last30} />
        <Stat label="Offene Stellen" value={st.openVacancies} hint={p.overview.settings.unsolicited ? "Initiativbewerbungen erlaubt" : "keine Initiativbewerbungen"} />
      </div>
      {!p.overview.settings.privacyVersion && (
        <p role="note" className="mb-4 rounded-md border border-dashed border-dash-muted p-3 text-sm">
          Das öffentliche Bewerbungsformular ist <strong>deaktiviert</strong>, bis unter „Datenschutz & Fristen“ die Version der Datenschutzhinweise
          eingetragen ist (und die Turnstile-Schlüssel gesetzt sind).
        </p>
      )}
      <div className="mb-4">
        <Tabs label="Bereich" value={p.tab} onChange={(id) => router.push(href({ bereich: id === "bewerbungen" ? undefined : id, bewerbung: undefined, seite: undefined }))} tabs={[
          { id: "bewerbungen", label: "Bewerbungen", count: Object.values(st.byStatus).reduce((a, b) => a + (b ?? 0), 0) },
          { id: "stellen", label: "Stellen", count: p.overview.vacancies.length },
          { id: "datenschutz", label: "Datenschutz & Fristen", count: p.overview.retention.length || undefined },
        ]} />
      </div>
      {p.tab === "bewerbungen" && <ApplicationsTab {...p} href={href} />}
      {p.tab === "stellen" && <VacanciesTab vacancies={p.overview.vacancies} types={p.overview.employmentTypes} />}
      {p.tab === "datenschutz" && <PrivacyTab overview={p.overview} />}
    </>
  );
}

function ApplicationsTab(p: Props & { href: (o: Record<string, string | number | undefined>) => string }) {
  const router = useRouter();
  const [q, setQ] = useState(p.query);
  const pages = Math.max(1, Math.ceil(p.total / p.pageSize));
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
      <Card padded={false}>
        <form className="grid gap-2 border-b border-dash-border p-4 sm:grid-cols-[1fr_auto]" onSubmit={(e) => { e.preventDefault(); router.push(p.href({ q, seite: undefined, bewerbung: undefined })); }}>
          <input aria-label="Bewerbungen suchen" className={inputCls} placeholder="Name, E-Mail, Referenz" value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="submit" className={btn("secondary")}>Suchen</button>
          <div className="grid gap-2 sm:col-span-2 sm:grid-cols-2">
            <select aria-label="Status" className={inputCls} value={p.status} onChange={(e) => router.push(p.href({ status: e.target.value || undefined, seite: undefined, bewerbung: undefined }))}>
              <option value="">Alle Status</option>
              {(Object.keys(APPLICATION_STATUS_DE) as ApplicationStatus[]).map((s) => <option key={s} value={s}>{APPLICATION_STATUS_DE[s]}</option>)}
            </select>
            <select aria-label="Stelle" className={inputCls} value={p.vacancy} onChange={(e) => router.push(p.href({ stelle: e.target.value || undefined, seite: undefined, bewerbung: undefined }))}>
              <option value="">Alle Stellen</option>
              <option value="initiativ">Initiativbewerbungen</option>
              {p.overview.vacancies.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
            </select>
          </div>
        </form>
        {p.rows.length === 0 ? <div className="p-5"><EmptyState title={p.query || p.status || p.vacancy ? "Keine Treffer" : "Noch keine Bewerbungen"} text={p.query ? undefined : "Bewerbungen entstehen über das Karriere-Formular, sobald es aktiviert ist."} /></div> : (
          <Table label="Bewerbungen">
            <thead><tr><Th>Eingang</Th><Th>Name</Th><Th>Stelle</Th><Th>Status</Th></tr></thead>
            <tbody>
              {p.rows.map((x) => (
                <tr key={x.id} className={p.detail?.id === x.id ? "bg-dash-raised" : "hover:bg-dash-raised"}>
                  <Td className="whitespace-nowrap tabular-nums">{day(x.receivedAt)}</Td>
                  <Td><Link className="font-medium underline-offset-4 hover:underline" href={p.href({ bewerbung: x.id })}>{x.lastName}, {x.firstName}</Link>
                    <span className="block text-xs text-dash-muted">{x.reference}{x.hasCv ? " · PDF" : ""}{x.scan === "verdaechtig" ? " · Quarantäne" : ""}</span></Td>
                  <Td>{x.vacancyTitle}</Td>
                  <Td><Badge tone={TONE[x.status]}>{APPLICATION_STATUS_DE[x.status]}</Badge></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <div className="flex items-center justify-between border-t border-dash-border p-3 text-xs text-dash-muted">
          <span>{p.total} Bewerbung{p.total === 1 ? "" : "en"}</span>
          <span className="flex gap-2">
            {p.page > 1 && <Link className={btn("secondary", "sm")} href={p.href({ seite: p.page - 1, bewerbung: undefined })}>Zurück</Link>}
            <span className="self-center">Seite {p.page} / {pages}</span>
            {p.page < pages && <Link className={btn("secondary", "sm")} href={p.href({ seite: p.page + 1, bewerbung: undefined })}>Weiter</Link>}
          </span>
        </div>
      </Card>
      {p.detail ? <ApplicationDetailCard key={p.detail.id} d={p.detail} canConvert={p.canConvert} types={p.overview.employmentTypes} back={p.href({ bewerbung: undefined })} />
        : <Card><EmptyState title="Bewerbung auswählen" text="Angaben, Lebenslauf, Status, Gespräch und Notizen erscheinen hier." /></Card>}
    </div>
  );
}

function ApplicationDetailCard({ d, canConvert, types, back }: { d: ApplicationDetail; canConvert: boolean; types: { key: string; label: string }[]; back: string }) {
  const router = useRouter();
  const { run, busy, toastNode } = useApi();
  const [note, setNote] = useState("");
  const [interview, setInterview] = useState({ date: "", time: "", note: "" });
  const [confirmStatus, setConfirmStatus] = useState<ApplicationStatus | null>(null);
  const [release, setRelease] = useState(false);
  const [erase, setErase] = useState(false);
  const [convert, setConvert] = useState(false);
  const [conv, setConv] = useState({ position: d.vacancyId ? d.vacancyTitle : "", employmentType: "", employmentStart: "", confirmed: false });
  const locked = !!d.erasureRequestedAt;
  return (
    <Card title={`${d.firstName} ${d.lastName}`} description={`${d.vacancyTitle} · ${d.reference} · eingegangen ${dt(d.receivedAt)}`}
      action={<Link href={back} className={btn("ghost", "sm")}>Schließen</Link>}>
      <div className="space-y-5 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={TONE[d.status]}>{APPLICATION_STATUS_DE[d.status]}</Badge>
          <a href={`mailto:${d.email}`} className={btn("secondary", "sm")}>{d.email}</a>
          <a href={`tel:${d.phone.replace(/[^+0-9]/g, "")}`} className={btn("secondary", "sm")}>{d.phone}</a>
          {d.employeeId && <Link href={`/admin/employees/${d.employeeId}`} className={btn("secondary", "sm")}>Mitarbeiterprofil</Link>}
        </div>
        <dl className="grid grid-cols-2 gap-4">
          <div><dt className="text-xs text-dash-muted">Beschäftigungsart</dt><dd>{d.employment ?? "–"}</dd></div>
          <div><dt className="text-xs text-dash-muted">Berufserfahrung</dt><dd>{d.experience ?? "–"}</dd></div>
          <div className="col-span-2"><dt className="text-xs text-dash-muted">Nachricht</dt><dd className="whitespace-pre-line">{d.message ?? "–"}</dd></div>
        </dl>

        <section className="rounded-md border border-dashed border-dash-muted p-3">
          <p className="font-medium">Lebenslauf</p>
          {d.hasCv ? (
            <>
              <p className="mt-1 text-xs text-dash-muted">{d.scan ? SCAN_DE[d.scan] : ""}{d.cvSize ? ` · ${(d.cvSize / 1024).toLocaleString("de-DE", { maximumFractionDigits: 0 })} KB` : ""}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {d.scan !== "verdaechtig" && !locked && <a href={`/api/bewerbungen/lebenslauf?id=${d.id}`} className={btn("secondary", "sm")}>Herunterladen (protokolliert)</a>}
                {d.scan === "verdaechtig" && !locked && <button type="button" className={btn("secondary", "sm")} onClick={() => setRelease(true)}>Nach Prüfung freigeben …</button>}
              </div>
              <p className="mt-2 text-xs text-dash-muted">Privater Speicher, kein öffentlicher Link. Jeder Abruf wird protokolliert. Datei nur in einem PDF-Programm öffnen – sie stammt von außen.</p>
            </>
          ) : <p className="mt-1 text-dash-muted">Kein Lebenslauf beigefügt.</p>}
        </section>

        {!locked && NEXT_STATUS[d.status].length > 0 && (
          <Field label="Status ändern" htmlFor="ap-next">
            <div className="flex flex-wrap gap-2" id="ap-next">
              {NEXT_STATUS[d.status].filter((s) => !(s === "zurueckgezogen" && d.employeeId)).map((s) => (
                <button key={s} type="button" disabled={!!busy} className={btn(s === "abgelehnt" ? "secondary" : "secondary", "sm")}
                  onClick={() => (s === "abgelehnt" || s === "zurueckgezogen" ? setConfirmStatus(s) : run(A("status"), { id: d.id, status: s }, `Status: ${APPLICATION_STATUS_DE[s]}`))}>
                  {APPLICATION_STATUS_DE[s]}
                </button>
              ))}
            </div>
          </Field>
        )}
        <p className="text-xs text-dash-muted">Statusänderungen werden nicht automatisch an Bewerber gesendet (E-Mail-Versand folgt später).</p>

        {!locked && ["neu", "in_pruefung", "gespraech"].includes(d.status) && (
          <section>
            <p className="text-xs font-medium text-dash-muted">Vorstellungsgespräch</p>
            {d.interviewAt && (
              <p className="mt-1">Geplant: <strong>{dt(d.interviewAt)}</strong>{d.interviewNote ? ` · ${d.interviewNote}` : ""}{" "}
                <button type="button" className="underline underline-offset-4" onClick={() => run(A("gespraech-absagen"), { id: d.id }, "Gespräch abgesagt")}>absagen</button></p>
            )}
            <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_auto_1fr_auto]">
              <input aria-label="Datum" type="date" className={inputCls} value={interview.date} onChange={(e) => setInterview({ ...interview, date: e.target.value })} />
              <input aria-label="Uhrzeit" type="time" className={inputCls} value={interview.time} onChange={(e) => setInterview({ ...interview, time: e.target.value })} />
              <input aria-label="Ort / Hinweis" className={inputCls} placeholder="Ort / Hinweis" value={interview.note} onChange={(e) => setInterview({ ...interview, note: e.target.value })} />
              <button type="button" className={btn("secondary", "sm")} disabled={!interview.date || !interview.time || !!busy}
                onClick={async () => { if (await run(A("gespraech"), { id: d.id, ...interview }, "Gespräch geplant")) setInterview({ date: "", time: "", note: "" }); }}>Planen</button>
            </div>
          </section>
        )}

        {d.status === "angenommen" && !d.employeeId && !locked && (
          <section className="rounded-md bg-dash-raised p-3">
            <p className="font-medium">Als Mitarbeiter übernehmen</p>
            <p className="mt-1 text-xs text-dash-muted">Übernommen werden nur Name, E-Mail, Telefon und die Angaben unten. Notizen und der Lebenslauf werden nicht übertragen; ein Zugang wird nicht automatisch angelegt.</p>
            <button type="button" className={`${btn("primary", "sm")} mt-2`} disabled={!canConvert} title={canConvert ? undefined : "Erfordert die Berechtigung „Mitarbeiter anlegen“"} onClick={() => setConvert(true)}>Übernahme vorbereiten …</button>
          </section>
        )}

        <section>
          <p className="text-xs font-medium text-dash-muted">Interne Notizen (vertraulich)</p>
          <ul className="mt-2 space-y-2">
            {d.notes.map((n) => <li key={n.id} className="rounded-md bg-dash-raised p-2.5 whitespace-pre-line">{n.text}<span className="block text-xs text-dash-muted">{dt(n.at)}</span></li>)}
            {d.notes.length === 0 && <li className="text-dash-muted">Noch keine Notizen.</li>}
          </ul>
          {!locked && (
            <div className="mt-2 flex gap-2">
              <label htmlFor="ap-note" className="sr-only">Notiz</label>
              <textarea id="ap-note" rows={1} className={textareaCls} value={note} onChange={(e) => setNote(e.target.value)} />
              <button type="button" className={btn("secondary", "sm")} disabled={note.trim().length < 2 || !!busy}
                onClick={async () => { if (await run(A("notiz"), { id: d.id, text: note.trim() }, "Notiz gespeichert")) setNote(""); }}>Hinzufügen</button>
            </div>
          )}
        </section>

        <section>
          <p className="text-xs font-medium text-dash-muted">Verlauf</p>
          <ol className="mt-2 space-y-1 text-xs">
            {d.events.map((e, i) => (
              <li key={i}><span className="tabular-nums text-dash-muted">{dt(e.at)}</span> · {EVENT_DE[e.action] ?? e.action}
                {e.to ? `: ${e.from ? `${APPLICATION_STATUS_DE[e.from]} → ` : ""}${APPLICATION_STATUS_DE[e.to]}` : ""}{e.note ? ` – ${e.note}` : ""}</li>
            ))}
          </ol>
        </section>

        <section className="rounded-md border border-dash-border p-3">
          <p className="font-medium">Datenschutz</p>
          <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
            <div><dt className="text-dash-muted">Rechtsgrundlage</dt><dd>Bewerbungsverfahren (Art. 6 Abs. 1 lit. b DSGVO, § 26 BDSG)</dd></div>
            <div><dt className="text-dash-muted">Datenschutzhinweise</dt><dd>Version {d.privacyVersion} · bestätigt {dt(d.privacyAcceptedAt)}</dd></div>
            <div><dt className="text-dash-muted">Längere Aufbewahrung (Einwilligung)</dt>
              <dd>{d.keepOnFileConsentAt ? (d.keepOnFileWithdrawnAt ? `widerrufen am ${dt(d.keepOnFileWithdrawnAt)}` : `erteilt am ${dt(d.keepOnFileConsentAt)}`) : "nicht erteilt"}</dd></div>
            <div><dt className="text-dash-muted">Entscheidung</dt><dd>{dt(d.decidedAt)}</dd></div>
          </dl>
          <div className="mt-3 flex flex-wrap gap-2">
            {d.keepOnFileConsentAt && !d.keepOnFileWithdrawnAt && !locked && (
              <button type="button" className={btn("secondary", "sm")} onClick={() => run(A("einwilligung-widerruf"), { id: d.id }, "Einwilligung als widerrufen vermerkt")}>Widerruf vermerken</button>
            )}
            <button type="button" className={btn("secondary", "sm")} onClick={() => setErase(true)}>Bewerbung löschen …</button>
          </div>
        </section>
      </div>

      <ConfirmDialog open={!!confirmStatus} onClose={() => setConfirmStatus(null)} requireReason={false}
        title={confirmStatus === "abgelehnt" ? "Bewerbung absagen?" : "Als zurückgezogen markieren?"}
        description="Optional mit interner Begründung. Es wird keine Nachricht an die Person gesendet."
        reasonLabel="Interne Begründung (optional)" confirmLabel={confirmStatus ? APPLICATION_STATUS_DE[confirmStatus] : ""}
        onConfirm={(reason) => { const s = confirmStatus!; setConfirmStatus(null); void run(A("status"), { id: d.id, status: s, note: reason || undefined }, `Status: ${APPLICATION_STATUS_DE[s]}`); }} />
      <ConfirmDialog open={release} onClose={() => setRelease(false)} requireReason title="Lebenslauf freigeben?"
        description="Die Datei enthält aktive Inhalte (z. B. Skripte, eingebettete Dateien). Nur nach eigener Prüfung freigeben – die Freigabe wird protokolliert."
        confirmLabel="Freigeben" onConfirm={(reason) => { setRelease(false); void run(A("freigabe"), { id: d.id, note: reason }, "Lebenslauf freigegeben"); }} />
      <ConfirmDialog open={erase} onClose={() => setErase(false)} requireReason title="Bewerbung endgültig löschen?"
        description="Löscht Angaben, Lebenslauf, Notizen und Verlauf unwiderruflich (z. B. Löschfrist abgelaufen, Löschwunsch nach Art. 17 DSGVO). Ein bereits angelegtes Mitarbeiterprofil bleibt bestehen. Im Protokoll bleibt nur die Löschung mit Begründung – ohne personenbezogene Daten."
        confirmLabel="Endgültig löschen" onConfirm={async (reason) => { setErase(false); if (await run(A("loeschen"), { id: d.id, reason }, "Bewerbung gelöscht")) router.push(back); }} />
      <Dialog open={convert} onClose={() => setConvert(false)} title="Als Mitarbeiter übernehmen" description={`${d.firstName} ${d.lastName} · ${d.email}`}
        footer={<>
          <button type="button" className={btn("ghost")} onClick={() => setConvert(false)}>Abbrechen</button>
          <button type="button" className={btn("primary")} disabled={!conv.confirmed || !!busy} onClick={async () => {
            const r = await run(A("uebernehmen"), { id: d.id, confirm: true, position: conv.position || undefined, employmentType: conv.employmentType || undefined, employmentStart: conv.employmentStart || undefined }, "Mitarbeiterprofil angelegt");
            if (r) { setConvert(false); router.push(`/admin/employees/${r.employeeId as string}`); }
          }}>Mitarbeiter anlegen</button>
        </>}>
        <div className="space-y-3 text-sm">
          <Field label="Position (optional)" htmlFor="cv-pos"><input id="cv-pos" className={inputCls} value={conv.position} onChange={(e) => setConv({ ...conv, position: e.target.value })} /></Field>
          <Field label="Beschäftigungsart (optional)" htmlFor="cv-type">
            <select id="cv-type" className={inputCls} value={conv.employmentType} onChange={(e) => setConv({ ...conv, employmentType: e.target.value })}>
              <option value="">{d.vacancyId ? "wie in der Stelle" : "noch offen"}</option>
              {types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>
          </Field>
          <Field label="Eintrittsdatum (optional)" htmlFor="cv-start"><input id="cv-start" type="date" className={inputCls} value={conv.employmentStart} onChange={(e) => setConv({ ...conv, employmentStart: e.target.value })} /></Field>
          <p className="rounded-md bg-dash-raised p-3 text-xs">Nicht übernommen: Notizen, Lebenslauf, Verlauf. Vertragsdaten, Arbeitszeiten und ein Zugang werden danach im Mitarbeiterprofil erfasst – die Einladung nur auf ausdrücklichen Wunsch.</p>
          <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={conv.confirmed} onChange={(e) => setConv({ ...conv, confirmed: e.target.checked })} />
            <span>Ich bestätige die Übernahme von {d.firstName} {d.lastName} als Mitarbeiter.</span></label>
        </div>
      </Dialog>
      {toastNode}
    </Card>
  );
}

type VacancyForm = { id?: string; title: string; description: string; requirements: string; employmentType: string; status: VacancyStatus; isPublic: boolean; publishedAt: string; deadline: string; sortOrder: number };
const EMPTY_VACANCY: VacancyForm = { title: "", description: "", requirements: "", employmentType: "", status: "entwurf", isPublic: true, publishedAt: "", deadline: "", sortOrder: 0 };

function VacanciesTab({ vacancies, types }: { vacancies: VacancyRow[]; types: { key: string; label: string }[] }) {
  const { run, busy, toastNode } = useApi();
  const [edit, setEdit] = useState<VacancyForm | null>(null);
  const label = (k: string | null) => types.find((t) => t.key === k)?.label ?? "–";
  const save = async () => {
    if (!edit) return;
    const ok = await run(A("stelle-speichern"), { ...edit, employmentType: edit.employmentType || null, publishedAt: edit.publishedAt || null, deadline: edit.deadline || null }, "Stelle gespeichert");
    if (ok) setEdit(null);
  };
  return (
    <>
      <Card title="Stellenangebote" description="Nur veröffentlichte, öffentliche Stellen mit erreichtem Veröffentlichungsdatum und nicht abgelaufener Frist erscheinen auf der Karriere-Seite."
        action={<button type="button" className={btn("primary", "sm")} onClick={() => setEdit({ ...EMPTY_VACANCY })}>+ Neue Stelle</button>} padded={false}>
        {vacancies.length === 0 ? <div className="p-5"><EmptyState title="Noch keine Stellen" text="Stellen werden nur angelegt, wenn sie wirklich ausgeschrieben sind – es gibt keine Beispielstellen." /></div> : (
          <Table label="Stellen">
            <thead><tr><Th>Titel</Th><Th>Art</Th><Th>Veröffentlicht</Th><Th>Frist</Th><Th>Status</Th><Th>Bewerbungen</Th></tr></thead>
            <tbody>
              {vacancies.map((v) => (
                <tr key={v.id} className="hover:bg-dash-raised">
                  <Td><button type="button" className="text-left font-medium underline-offset-4 hover:underline" onClick={() => setEdit({
                    id: v.id, title: v.title, description: v.description, requirements: v.requirements, employmentType: v.employmentType ?? "", status: v.status,
                    isPublic: v.isPublic, publishedAt: v.publishedAt ?? "", deadline: v.deadline ?? "", sortOrder: v.sortOrder })}>{v.title}</button>
                    {!v.isPublic && <span className="block text-xs text-dash-muted">nicht öffentlich</span>}</Td>
                  <Td>{label(v.employmentType)}</Td>
                  <Td className="tabular-nums">{day(v.publishedAt)}</Td>
                  <Td className="tabular-nums">{day(v.deadline)}</Td>
                  <Td><Badge tone={v.status === "veroeffentlicht" ? "solid" : v.status === "entwurf" ? "dashed" : "muted"}>{VACANCY_STATUS_DE[v.status]}</Badge></Td>
                  <Td className="tabular-nums">{v.applications}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <Dialog open={!!edit} onClose={() => setEdit(null)} wide title={edit?.id ? "Stelle bearbeiten" : "Neue Stelle"}
        description="Bitte nur tatsächliche Angaben – keine Gehalts- oder Vertragsbedingungen, die nicht feststehen."
        footer={<>
          {edit?.id && edit.status === "entwurf" && <button type="button" className={btn("ghost")} disabled={!!busy} onClick={async () => { if (await run(A("stelle-loeschen"), { id: edit.id }, "Entwurf gelöscht")) setEdit(null); }}>Entwurf löschen</button>}
          <button type="button" className={btn("ghost")} onClick={() => setEdit(null)}>Abbrechen</button>
          <button type="button" className={btn("primary")} disabled={!edit || edit.title.trim().length < 2 || !!busy} onClick={save}>Speichern</button>
        </>}>
        {edit && (
          <div className="grid gap-3 text-sm sm:grid-cols-2">
            <div className="sm:col-span-2"><Field label="Titel" htmlFor="v-title"><input id="v-title" className={inputCls} value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field></div>
            <div className="sm:col-span-2"><Field label="Beschreibung" htmlFor="v-desc"><textarea id="v-desc" rows={4} className={textareaCls} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field></div>
            <div className="sm:col-span-2"><Field label="Anforderungen" htmlFor="v-req"><textarea id="v-req" rows={3} className={textareaCls} value={edit.requirements} onChange={(e) => setEdit({ ...edit, requirements: e.target.value })} /></Field></div>
            <Field label="Beschäftigungsart" htmlFor="v-type">
              <select id="v-type" className={inputCls} value={edit.employmentType} onChange={(e) => setEdit({ ...edit, employmentType: e.target.value })}>
                <option value="">Keine Angabe</option>
                {types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
            </Field>
            <Field label="Status" htmlFor="v-status">
              <select id="v-status" className={inputCls} value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value as VacancyStatus })}>
                {(Object.keys(VACANCY_STATUS_DE) as VacancyStatus[]).map((s) => <option key={s} value={s}>{VACANCY_STATUS_DE[s]}</option>)}
              </select>
            </Field>
            <Field label="Veröffentlichung ab" hint="leer = beim Veröffentlichen heute" htmlFor="v-pub"><input id="v-pub" type="date" className={inputCls} value={edit.publishedAt} onChange={(e) => setEdit({ ...edit, publishedAt: e.target.value })} /></Field>
            <Field label="Bewerbungsfrist (optional)" htmlFor="v-dl"><input id="v-dl" type="date" className={inputCls} value={edit.deadline} onChange={(e) => setEdit({ ...edit, deadline: e.target.value })} /></Field>
            <Field label="Reihenfolge" htmlFor="v-sort"><input id="v-sort" type="number" min={0} max={999} className={inputCls} value={edit.sortOrder} onChange={(e) => setEdit({ ...edit, sortOrder: Number(e.target.value) || 0 })} /></Field>
            <label className="flex items-center gap-2 self-end pb-2"><input type="checkbox" checked={edit.isPublic} onChange={(e) => setEdit({ ...edit, isPublic: e.target.checked })} /> Auf der Website anzeigen</label>
          </div>
        )}
      </Dialog>
      {toastNode}
    </>
  );
}

function PrivacyTab({ overview }: { overview: Overview }) {
  const s = overview.settings;
  const { run, busy, toastNode } = useApi();
  const [f, setF] = useState({ unsolicited: s.unsolicited, privacyVersion: s.privacyVersion ?? "", retentionMonths: s.retentionMonths?.toString() ?? "", keepOnFileMonths: s.keepOnFileMonths?.toString() ?? "" });
  const num = (v: string) => (v.trim() === "" ? null : Number(v));
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Formular & Aufbewahrung" description="Entscheidungen des Inhabers. Ohne Eintrag bleibt der jeweilige Teil deaktiviert bzw. nur ein Vorschlag.">
        <div className="space-y-3 text-sm">
          <Field label="Version der Datenschutzhinweise zur Bewerbung" hint="z. B. 2027-01. Erst eintragen, wenn der Text auf /datenschutz final ist – dann wird das Formular aktiv." htmlFor="rs-priv">
            <input id="rs-priv" className={inputCls} value={f.privacyVersion} onChange={(e) => setF({ ...f, privacyVersion: e.target.value })} />
          </Field>
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.unsolicited} onChange={(e) => setF({ ...f, unsolicited: e.target.checked })} /> Initiativbewerbungen annehmen</label>
          <Field label="Löschfrist nach Absage/Rückzug (Monate)" hint="Leer = nicht freigegeben (Bericht nutzt den Vorschlag 6 Monate). Rechtlich bestätigen lassen (AGG-Fristen)." htmlFor="rs-ret">
            <input id="rs-ret" type="number" min={1} max={60} className={inputCls} value={f.retentionMonths} onChange={(e) => setF({ ...f, retentionMonths: e.target.value })} />
          </Field>
          <Field label="Längere Aufbewahrung mit Einwilligung (Monate)" hint="Leer = wird im Formular nicht angeboten." htmlFor="rs-keep">
            <input id="rs-keep" type="number" min={1} max={60} className={inputCls} value={f.keepOnFileMonths} onChange={(e) => setF({ ...f, keepOnFileMonths: e.target.value })} />
          </Field>
          {s.retentionApprovedAt && <p className="text-xs text-dash-muted">Löschfrist freigegeben am {dt(s.retentionApprovedAt)}.</p>}
          <button type="button" className={btn("primary", "sm")} disabled={!!busy} onClick={() => run(A("einstellungen"), {
            unsolicited: f.unsolicited, privacyVersion: f.privacyVersion.trim() || null, retentionMonths: num(f.retentionMonths), keepOnFileMonths: num(f.keepOnFileMonths),
          }, "Einstellungen gespeichert")}>Speichern</button>
        </div>
      </Card>
      <Card title="Fällige Löschungen (Bericht)" description="Es wird nichts automatisch gelöscht. Löschen erfolgt einzeln in der Bewerbung – mit Begründung, protokolliert." padded={false}>
        {overview.retention.length === 0 ? <div className="p-5"><EmptyState title="Keine fälligen Bewerbungen" /></div> : (
          <Table label="Fällige Löschungen">
            <thead><tr><Th>Referenz</Th><Th>Status</Th><Th>Entschieden</Th><Th>Fällig seit</Th></tr></thead>
            <tbody>
              {overview.retention.map((r) => (
                <tr key={r.id}>
                  <Td><Link className="underline-offset-4 hover:underline" href={`/admin/applications?bewerbung=${r.id}`}>{r.reference}</Link>{r.keepOnFile && <span className="block text-xs text-dash-muted">mit Einwilligung</span>}</Td>
                  <Td>{APPLICATION_STATUS_DE[r.status]}</Td>
                  <Td className="tabular-nums">{day(r.decidedAt)}</Td>
                  <Td className="tabular-nums">{day(r.dueAt)}{!r.approved && <span className="block text-xs text-dash-muted">Vorschlag, nicht freigegeben</span>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <div className="border-t border-dash-border p-4 text-xs text-dash-muted">
          <p>Unvollständige Eingänge (Upload abgebrochen): <strong className="text-dash-text">{overview.stats.incomplete}</strong></p>
          <button type="button" className={`${btn("secondary", "sm")} mt-2`} disabled={!!busy} onClick={async () => {
            await run(A("aufraeumen"), {}, "Aufgeräumt: abgebrochene Eingänge und verwaiste Dateien entfernt");
          }}>Abgebrochene Eingänge aufräumen</button>
        </div>
      </Card>
      {toastNode}
    </div>
  );
}
