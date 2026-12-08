"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { ConfirmDialog, Dialog } from "@/components/dashboard/interactive";
import { Badge, Card, EmptyState, Field, Table, Td, Th, btn, inputCls, textareaCls } from "@/components/dashboard/ui";
import { DOCUMENT_KIND_DE, fmtSize, type EmployeeExtras } from "@/features/staff/extras-types";
import { fmtDay, useApi } from "./useApi";

const API = (a: string) => `/api/personal/${a}`;

/** Multipart upload with the same toast/refresh behaviour as useApi. */
function useUpload() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(url: string, form: FormData, method = "POST") {
    setBusy(true); setError(null);
    try {
      const res = await fetch(url, { method, body: method === "POST" ? form : undefined });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      if (!res.ok || !data.ok) { setError(data.message ?? "Der Upload ist fehlgeschlagen."); return false; }
      router.refresh();
      return true;
    } catch { setError("Keine Verbindung."); return false; } finally { setBusy(false); }
  }
  return { send, busy, error };
}

/* ------------------------------------------------------------------ documents */

export function DocumentsTab({ employeeId, extras, canManage }: { employeeId: string; extras: EmployeeExtras; canManage: boolean }) {
  const { run, busy, toastNode } = useApi();
  const up = useUpload();
  const fileRef = useRef<HTMLInputElement>(null);
  const [meta, setMeta] = useState({ kind: "vertrag", title: "", shared: false });
  const [del, setDel] = useState<string | null>(null);
  const [log, setLog] = useState<{ occurred_at: string; actor: string; action: string; title: string | null }[] | null>(null);
  const active = extras.documents.filter((d) => !d.archivedAt);
  const archived = extras.documents.filter((d) => d.archivedAt);

  async function upload() {
    const f = fileRef.current?.files?.[0];
    if (!f) return;
    const form = new FormData();
    form.set("employeeId", employeeId); form.set("kind", meta.kind); form.set("title", meta.title); form.set("shared", meta.shared ? "1" : "0"); form.set("file", f);
    if (await up.send(API("dokument"), form)) { setMeta({ kind: "vertrag", title: "", shared: false }); if (fileRef.current) fileRef.current.value = ""; }
  }
  const row = (d: EmployeeExtras["documents"][number]) => (
    <tr key={d.id}>
      <Td className="font-medium">{d.title}<span className="block text-xs font-normal text-dash-muted">{DOCUMENT_KIND_DE[d.kind] ?? d.kind} · {fmtSize(d.sizeBytes)} · {fmtDay(d.createdAt)}</span></Td>
      <Td>{d.shared ? <Badge tone="outline">für Mitarbeiter sichtbar</Badge> : <Badge tone="muted">nur Verwaltung</Badge>}{d.retainUntil && <span className="block text-xs text-dash-muted">aufbewahren bis {fmtDay(d.retainUntil)}</span>}</Td>
      <Td className="text-right">
        <div className="flex flex-wrap justify-end gap-1">
          <a className={btn("ghost", "sm")} href={`${API("dokument")}?id=${d.id}`}>Herunterladen</a>
          {canManage && !d.archivedAt && <button type="button" className={btn("ghost", "sm")} disabled={!!busy} onClick={() => run(API("dokument-teilen"), { documentId: d.id, shared: !d.shared }, d.shared ? "Freigabe entfernt." : "Für den Mitarbeiter freigegeben.", `s-${d.id}`)}>{d.shared ? "Freigabe entfernen" : "Freigeben"}</button>}
          {canManage && <button type="button" className={btn("ghost", "sm")} disabled={!!busy} onClick={() => run(API("dokument-archivieren"), { documentId: d.id, archived: !d.archivedAt }, d.archivedAt ? "Wiederhergestellt." : "Archiviert.", `a-${d.id}`)}>{d.archivedAt ? "Wiederherstellen" : "Archivieren"}</button>}
          {canManage && d.archivedAt && <RetainButton id={d.id} value={d.retainUntil} />}
          {canManage && d.archivedAt && <button type="button" className={btn("ghost", "sm")} onClick={() => setDel(d.id)}>Endgültig löschen</button>}
        </div>
      </Td>
    </tr>
  );
  return (
    <div className="space-y-6">
      <Card title="Dokumente" description="Verträge, Vereinbarungen und Bescheinigungen – privat gespeichert. Mitarbeiter sehen nur ausdrücklich freigegebene Dokumente. Jeder Abruf wird protokolliert."
        action={canManage ? <button type="button" className={btn("ghost", "sm")} onClick={async () => { const r = await run(API("dokument-protokoll"), { id: employeeId }, "Protokoll geladen.", "log"); if (r) setLog(r.rows as typeof log); }}>Zugriffsprotokoll</button> : undefined}>
        {active.length === 0 ? <EmptyState title="Keine Dokumente" /> : <Table label="Dokumente"><thead><tr><Th>Dokument</Th><Th>Sichtbarkeit</Th><Th /></tr></thead><tbody>{active.map(row)}</tbody></Table>}
        {canManage && (
          <div className="mt-4 grid gap-3 rounded-lg border border-dash-border bg-dash-raised p-4 md:grid-cols-[10rem_1fr_1fr_auto] md:items-end">
            <Field label="Art" htmlFor="doc-kind"><select id="doc-kind" className={inputCls} value={meta.kind} onChange={(e) => setMeta({ ...meta, kind: e.target.value })}>{Object.entries(DOCUMENT_KIND_DE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Titel" htmlFor="doc-title"><input id="doc-title" className={inputCls} value={meta.title} onChange={(e) => setMeta({ ...meta, title: e.target.value })} placeholder="z. B. Arbeitsvertrag 2027" /></Field>
            <Field label="Datei (PDF, JPG, PNG – max. 10 MB)" htmlFor="doc-file"><input id="doc-file" ref={fileRef} type="file" accept="application/pdf,image/jpeg,image/png" className="block w-full text-sm" /></Field>
            <button type="button" className={btn("primary", "sm")} disabled={up.busy || meta.title.trim().length < 2} onClick={upload}>{up.busy ? "Lädt …" : "Hochladen"}</button>
            <label className="flex items-center gap-2 text-sm md:col-span-4"><input type="checkbox" className="h-4 w-4 accent-current" checked={meta.shared} onChange={(e) => setMeta({ ...meta, shared: e.target.checked })} />Sofort für den Mitarbeiter freigeben</label>
            {up.error && <p role="alert" className="text-xs font-medium md:col-span-4">— {up.error}</p>}
          </div>
        )}
      </Card>
      {archived.length > 0 && (
        <Card title="Archiv" description="Archivierte Dokumente sind für Mitarbeiter unsichtbar. Endgültiges Löschen nur nach Ablauf der Aufbewahrungsfrist und mit Begründung.">
          <Table label="Archiv"><thead><tr><Th>Dokument</Th><Th>Aufbewahrung</Th><Th /></tr></thead><tbody>{archived.map(row)}</tbody></Table>
        </Card>
      )}
      <ConfirmDialog open={!!del} onClose={() => setDel(null)} title="Dokument endgültig löschen" confirmLabel="Löschen" requireReason
        description="Datei und Eintrag werden gelöscht. Der Vorgang wird mit Begründung protokolliert und kann nicht rückgängig gemacht werden."
        onConfirm={async (reason) => { if (del) await run(API("dokument-loeschen"), { documentId: del, reason }, "Dokument gelöscht.", "del"); setDel(null); }} />
      <Dialog open={!!log} onClose={() => setLog(null)} wide title="Zugriffsprotokoll Dokumente">
        {log && (log.length === 0 ? <EmptyState title="Noch keine Zugriffe" /> : (
          <ul className="space-y-1 text-sm">{log.map((l, i) => <li key={i} className="flex flex-wrap justify-between gap-2 border-b border-dash-border py-1"><span>{l.action === "document_deleted" ? "Gelöscht" : "Abgerufen"}: {l.title ?? "–"}</span><span className="text-xs text-dash-muted">{new Date(l.occurred_at).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })} · {l.actor}</span></li>)}</ul>
        ))}
      </Dialog>
      {toastNode}
    </div>
  );
}

function RetainButton({ id, value }: { id: string; value: string | null }) {
  const { run, busy, toastNode } = useApi();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(value ?? "");
  return (
    <>
      <button type="button" className={btn("ghost", "sm")} onClick={() => setOpen(true)}>Aufbewahrung</button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Aufbewahren bis" description="Bis zu diesem Datum kann das Dokument nicht gelöscht werden. Leer = keine Frist eingetragen (Fristen bitte rechtlich prüfen)."
        footer={<><button type="button" className={btn("ghost")} onClick={() => setOpen(false)}>Abbrechen</button><button type="button" className={btn("primary")} disabled={!!busy}
          onClick={async () => { if (await run(API("dokument-aufbewahrung"), { documentId: id, retainUntil: v }, "Gespeichert.", "ret")) setOpen(false); }}>Speichern</button></>}>
        <input aria-label="Datum" type="date" className={inputCls} value={v} onChange={(e) => setV(e.target.value)} />
      </Dialog>
      {toastNode}
    </>
  );
}

/* ------------------------------------------------------------------ photo + public team profile */

export function WebProfileTab({ employeeId, name, extras, canManage }: { employeeId: string; name: string; extras: EmployeeExtras; canManage: boolean }) {
  const { run, busy, toastNode } = useApi();
  const up = useUpload();
  const fileRef = useRef<HTMLInputElement>(null);
  const p = extras.profile;
  const slugify = (v: string) => v.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const [f, setF] = useState({
    slug: p?.slug ?? slugify(name), displayName: p?.displayName ?? name.split(" ")[0] ?? name, roleLabel: p?.roleLabel ?? "", bio: p?.bio ?? "",
    specializations: (p?.specializations ?? []).join(", "), photoMediaId: p?.photoMediaId ?? "", sortOrder: String(p?.sortOrder ?? 0),
    isVisible: p?.isVisible ?? false, isBookable: p?.isBookable ?? false, consentAt: p?.consentAt?.slice(0, 10) ?? "", consentNote: p?.consentNote ?? "",
  });
  const set = (k: keyof typeof f, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  return (
    <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
      <Card title="Internes Foto" description="Nur im Dashboard sichtbar. Wird nie automatisch veröffentlicht.">
        {extras.photoPath
          // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL from a private bucket
          ? <img src={`${API("foto")}?employeeId=${employeeId}&v=${encodeURIComponent(extras.photoPath)}`} alt={`Foto ${name}`} className="aspect-square w-full rounded-lg object-cover grayscale" />
          : <div className="flex aspect-square w-full items-center justify-center rounded-lg border border-dashed border-dash-border text-xs text-dash-muted">Kein Foto</div>}
        {canManage && (
          <div className="mt-3 space-y-2">
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" aria-label="Foto auswählen" className="block w-full text-xs" />
            <div className="flex gap-2">
              <button type="button" className={btn("secondary", "sm")} disabled={up.busy} onClick={async () => { const file = fileRef.current?.files?.[0]; if (!file) return; const form = new FormData(); form.set("employeeId", employeeId); form.set("file", file); await up.send(API("foto"), form); }}>{up.busy ? "Lädt …" : "Hochladen"}</button>
              {extras.photoPath && <button type="button" className={btn("ghost", "sm")} disabled={up.busy} onClick={() => up.send(`${API("foto")}?employeeId=${employeeId}`, new FormData(), "DELETE")}>Entfernen</button>}
            </div>
            <p className="text-xs text-dash-muted">JPG, PNG oder WebP, max. 8 MB. Wird quadratisch zugeschnitten und ohne Metadaten gespeichert.</p>
            {up.error && <p role="alert" className="text-xs font-medium">— {up.error}</p>}
          </div>
        )}
      </Card>
      <Card title="Profil auf der Website (Team-Seite)" description="Veröffentlichung nur mit dokumentierter Einwilligung der Person. Ein Widerruf (Datum leeren) nimmt das Profil sofort offline. Die Team-Seite selbst wird unter Website → Einstellungen eingeschaltet.">
        {p?.consentWithdrawnAt && <p className="mb-3 text-xs"><Badge tone="dashed">Einwilligung am {fmtDay(p.consentWithdrawnAt)} widerrufen</Badge></p>}
        <fieldset disabled={!canManage} className="grid gap-3 md:grid-cols-2">
          <Field label="Angezeigter Name" htmlFor="wp-name"><input id="wp-name" className={inputCls} value={f.displayName} onChange={(e) => set("displayName", e.target.value)} /></Field>
          <Field label="Profil-Adresse" htmlFor="wp-slug"><input id="wp-slug" className={inputCls} value={f.slug} onChange={(e) => set("slug", e.target.value)} /></Field>
          <Field label="Rolle (öffentlich)" htmlFor="wp-role"><input id="wp-role" className={inputCls} value={f.roleLabel} onChange={(e) => set("roleLabel", e.target.value)} placeholder="z. B. Friseurmeisterin" /></Field>
          <Field label="Schwerpunkte (Komma-getrennt)" htmlFor="wp-spec"><input id="wp-spec" className={inputCls} value={f.specializations} onChange={(e) => set("specializations", e.target.value)} /></Field>
          <div className="md:col-span-2"><Field label="Kurzvorstellung" htmlFor="wp-bio"><textarea id="wp-bio" rows={3} className={textareaCls} value={f.bio} onChange={(e) => set("bio", e.target.value)} /></Field></div>
          <Field label="Website-Foto (aus der Medienbibliothek)" htmlFor="wp-photo" hint="Nur ausdrücklich für die Website hochgeladene Bilder.">
            <select id="wp-photo" className={inputCls} value={f.photoMediaId} onChange={(e) => set("photoMediaId", e.target.value)}>
              <option value="">Kein Foto</option>{extras.media.map((m) => <option key={m.id} value={m.id}>{m.alt} ({m.id})</option>)}
            </select>
          </Field>
          <Field label="Reihenfolge" htmlFor="wp-order"><input id="wp-order" inputMode="numeric" className={inputCls} value={f.sortOrder} onChange={(e) => set("sortOrder", e.target.value)} /></Field>
          <Field label="Einwilligung erteilt am" htmlFor="wp-consent" hint="Leer = keine Einwilligung (Profil bleibt offline)."><input id="wp-consent" type="date" className={inputCls} value={f.consentAt} onChange={(e) => set("consentAt", e.target.value)} /></Field>
          <Field label="Nachweis der Einwilligung" htmlFor="wp-cnote"><input id="wp-cnote" className={inputCls} value={f.consentNote} onChange={(e) => set("consentNote", e.target.value)} placeholder="z. B. schriftlich, Personalakte" /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-current" disabled={!f.consentAt} checked={f.isVisible && !!f.consentAt} onChange={(e) => set("isVisible", e.target.checked)} />Auf der Website veröffentlichen</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-current" checked={f.isBookable} onChange={(e) => set("isBookable", e.target.checked)} />Als buchbar kennzeichnen</label>
        </fieldset>
        {canManage && <div className="mt-4 flex justify-end"><button type="button" className={btn("primary", "sm")} disabled={!!busy} onClick={() => run(API("profil-speichern"), {
          id: employeeId, slug: f.slug, displayName: f.displayName, roleLabel: f.roleLabel || null, bio: f.bio || null,
          specializations: f.specializations.split(",").map((x) => x.trim()).filter(Boolean), photoMediaId: f.photoMediaId || null, sortOrder: Number(f.sortOrder) || 0,
          isVisible: f.isVisible && !!f.consentAt, isBookable: f.isBookable, consentAt: f.consentAt, consentNote: f.consentNote || null,
        }, "Profil gespeichert.", "profil")}>Speichern</button></div>}
      </Card>
      {toastNode}
    </div>
  );
}

/* ------------------------------------------------------------------ locations (shown only with several locations) */

export function LocationsTab({ employeeId, extras, canManage }: { employeeId: string; extras: EmployeeExtras; canManage: boolean }) {
  const { run, busy, toastNode } = useApi();
  const [sel, setSel] = useState(new Set(extras.assigned));
  return (
    <Card title="Standorte" description="An welchen Standorten diese Person arbeitet. Der Stammstandort bleibt immer zugeordnet. Termine und Dienstplanschichten sind nur an zugeordneten Standorten möglich.">
      <fieldset disabled={!canManage} className="space-y-2">
        {extras.locations.map((l) => (
          <label key={l.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4 accent-current" disabled={l.id === extras.homeLocationId} checked={sel.has(l.id) || l.id === extras.homeLocationId}
              onChange={(e) => setSel((s) => { const n = new Set(s); if (e.target.checked) n.add(l.id); else n.delete(l.id); return n; })} />
            {l.name}{l.id === extras.homeLocationId && <Badge tone="muted">Stammstandort</Badge>}
          </label>
        ))}
      </fieldset>
      {canManage && <div className="mt-4 flex justify-end"><button type="button" className={btn("primary", "sm")} disabled={!!busy} onClick={() => run(API("standorte"), { id: employeeId, locationIds: [...new Set([...sel, extras.homeLocationId])] }, "Standorte gespeichert.", "loc")}>Speichern</button></div>}
      {toastNode}
    </Card>
  );
}
