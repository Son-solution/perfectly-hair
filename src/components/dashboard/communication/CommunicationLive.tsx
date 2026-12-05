"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog, Dialog, Tabs } from "@/components/dashboard/interactive";
import { Badge, Card, EmptyState, Field, Stat, btn, inputCls, textareaCls } from "@/components/dashboard/ui";
import { useApi } from "@/components/dashboard/personal/useApi";
import {
  CATEGORY_DE, STAFF_CATEGORIES, when,
  type AnnouncementRow, type Contact, type ConversationRow, type MessageRow, type NotificationCategory, type NotificationRow,
} from "@/features/communication/types";
import { cn } from "@/lib/utils";

type Tab = "benachrichtigungen" | "nachrichten" | "ankuendigungen" | "email" | "einstellungen";
type Props = {
  area: "admin" | "staff"; tab: Tab; isCommAdmin: boolean; isOwner: boolean;
  notifications: NotificationRow[]; conversations: ConversationRow[]; archived: boolean; selected: string | null; thread: MessageRow[];
  contacts: Contact[]; preferences: Record<string, { inApp: boolean; email: boolean }>;
  admin: null | {
    announcements: AnnouncementRow[]; settings: { staffToStaff: boolean; messageRetentionMonths: number | null; notificationRetentionMonths: number | null };
    email: Record<string, unknown> | null; locations: { id: string; name: string }[];
  };
};
const A = (x: string) => `/api/kommunikation/${x}`;
async function post(path: string, body: unknown) {
  const res = await fetch(A(path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { ok: res.ok, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/** Notifications, internal messages, announcements, preferences (+ admin areas). Plain text only. */
export function CommunicationLive(p: Props) {
  const router = useRouter();
  const base = `/${p.area}/nachrichten`;
  const tabs: { id: Tab; label: string }[] = [
    { id: "benachrichtigungen", label: "Benachrichtigungen" }, { id: "nachrichten", label: "Nachrichten" },
    ...(p.isCommAdmin ? [{ id: "ankuendigungen" as Tab, label: "Ankündigungen" }, { id: "email" as Tab, label: "E-Mail-Versand" }] : []),
    { id: "einstellungen", label: "Einstellungen" },
  ];
  return (
    <>
      <div className="mb-4"><Tabs label="Bereich" value={p.tab} onChange={(id) => router.push(id === "benachrichtigungen" ? base : `${base}?bereich=${id}`)} tabs={tabs} /></div>
      {p.tab === "benachrichtigungen" && <NotificationsPanel initial={p.notifications} area={p.area} />}
      {p.tab === "nachrichten" && <MessagesPanel {...p} base={base} />}
      {p.tab === "ankuendigungen" && p.admin && <AnnouncementsAdmin admin={p.admin} contacts={p.contacts} />}
      {p.tab === "email" && p.admin && <EmailPanel email={p.admin.email} />}
      {p.tab === "einstellungen" && <PreferencesPanel prefs={p.preferences} area={p.area} admin={p.admin} />}
    </>
  );
}

function NotificationsPanel({ initial, area }: { initial: NotificationRow[]; area: "admin" | "staff" }) {
  const [items, setItems] = useState(initial);
  const [cat, setCat] = useState<string>("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [more, setMore] = useState(initial.length >= 30);
  const reload = async (c = cat, u = unreadOnly) => {
    const r = await post("liste", { limit: 30, category: c || null, unreadOnly: u });
    const list = (r.data.items as NotificationRow[]) ?? []; setItems(list); setMore(list.length >= 30);
  };
  return (
    <Card padded={false} title="Benachrichtigungen" description="Hinweise zu Terminen, Anträgen und Freigaben. Inhalte sind bewusst knapp – Details nur nach Prüfung der Berechtigung im verlinkten Bereich."
      action={<button type="button" className={btn("secondary", "sm")} onClick={async () => { await post("gelesen", { ids: null }); await reload(); }}>Alle gelesen</button>}>
      <div className="flex flex-wrap gap-2 border-b border-dash-border p-4">
        <select aria-label="Kategorie" className={`${inputCls} w-56`} value={cat} onChange={(e) => { setCat(e.target.value); void reload(e.target.value, unreadOnly); }}>
          <option value="">Alle Kategorien</option>
          {(area === "staff" ? STAFF_CATEGORIES : (Object.keys(CATEGORY_DE) as NotificationCategory[])).map((c) => <option key={c} value={c}>{CATEGORY_DE[c]}</option>)}
        </select>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={unreadOnly} onChange={(e) => { setUnreadOnly(e.target.checked); void reload(cat, e.target.checked); }} /> Nur ungelesene</label>
      </div>
      {items.length === 0 ? <div className="p-5"><EmptyState title="Keine Benachrichtigungen" /></div> : (
        <ul className="divide-y divide-dash-border">
          {items.map((n) => (
            <li key={n.id} className={cn("flex items-start gap-3 px-5 py-3", !n.readAt && "bg-dash-raised")}>
              <span aria-hidden="true" className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", n.readAt ? "border border-dash-border" : "bg-dash-strong")} />
              <div className="min-w-0 flex-1">
                <p className={cn("text-sm", !n.readAt && "font-semibold")}>{n.priority === "hoch" ? "⚠ " : ""}{n.title}</p>
                <p className="text-xs text-dash-muted">{CATEGORY_DE[n.category]} · {when(n.createdAt)}{n.body ? ` · ${n.body}` : ""}</p>
              </div>
              <div className="flex shrink-0 gap-2">
                {n.link && <Link className={btn("ghost", "sm")} href={n.link} onClick={() => { if (!n.readAt) void post("gelesen", { ids: [n.id] }); }}>Öffnen</Link>}
                {!n.readAt && <button type="button" className={btn("ghost", "sm")} onClick={async () => { await post("gelesen", { ids: [n.id] }); setItems((l) => l.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x))); }}>Gelesen</button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {more && <div className="border-t border-dash-border p-3 text-center"><button type="button" className={btn("ghost", "sm")} onClick={async () => {
        const r = await post("liste", { limit: 30, before: items[items.length - 1]?.id ?? null, category: cat || null, unreadOnly });
        const list = (r.data.items as NotificationRow[]) ?? []; setItems((l) => [...l, ...list]); setMore(list.length >= 30);
      }}>Ältere laden</button></div>}
    </Card>
  );
}

function MessagesPanel(p: Props & { base: string }) {
  const router = useRouter();
  const [thread, setThread] = useState(p.thread);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<{ message_id: number; conversation_id: string; body: string; created_at: string; from_me: boolean }[] | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const conv = p.conversations.find((c) => c.id === p.selected) ?? null;

  // while a conversation is open and visible: light refresh every 20 s (no subscription)
  useEffect(() => {
    if (!p.selected) return;
    void post("gespraech-gelesen", { conversationId: p.selected });
    const id = window.setInterval(async () => {
      if (document.hidden || !navigator.onLine) return;
      const r = await post("verlauf", { conversationId: p.selected });
      if (r.ok) { setThread((r.data.messages as MessageRow[]) ?? []); void post("gespraech-gelesen", { conversationId: p.selected }); }
    }, 20_000);
    return () => window.clearInterval(id);
  }, [p.selected]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [thread.length]);

  async function send() {
    if (!p.selected || !text.trim()) return;
    setBusy(true); setError(null);
    const r = await post("senden", { conversationId: p.selected, body: text });
    setBusy(false);
    if (!r.ok) { setError((r.data.message as string) ?? "Nicht gesendet."); return; }
    setText("");
    const t = await post("verlauf", { conversationId: p.selected });
    setThread((t.data.messages as MessageRow[]) ?? []);
    router.refresh();
  }
  const link = (o: Record<string, string | undefined>) => {
    const u = new URLSearchParams({ bereich: "nachrichten" });
    for (const [k, v] of Object.entries({ archiv: p.archived ? "1" : undefined, gespraech: p.selected ?? undefined, ...o })) if (v) u.set(k, v);
    return `${p.base}?${u}`;
  };
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
      <Card padded={false} title={p.archived ? "Archiv" : "Gespräche"}
        action={<div className="flex gap-2">
          <Link className={btn("ghost", "sm")} href={link({ archiv: p.archived ? undefined : "1", gespraech: undefined })}>{p.archived ? "Aktive" : "Archiv"}</Link>
          <button type="button" className={btn("primary", "sm")} onClick={() => setNewOpen(true)}>+ Neu</button>
        </div>}>
        <form className="flex gap-2 border-b border-dash-border p-3" onSubmit={async (e) => { e.preventDefault(); if (q.trim().length < 2) return; const r = await post("suche", { query: q }); setResults((r.data.results as typeof results) ?? []); }}>
          <input aria-label="Nachrichten durchsuchen" className={inputCls} placeholder="Nachrichten durchsuchen" value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="submit" className={btn("secondary", "sm")}>Suchen</button>
        </form>
        {results && (
          <ul className="border-b border-dash-border text-sm">
            {results.length === 0 && <li className="px-4 py-2 text-dash-muted">Keine Treffer.</li>}
            {results.map((r) => <li key={r.message_id}><Link href={link({ gespraech: r.conversation_id })} className="block px-4 py-2 hover:bg-dash-subtle">
              <span className="block truncate">{r.from_me ? "Du: " : ""}{r.body}</span><span className="text-xs text-dash-muted">{when(r.created_at)}</span></Link></li>)}
          </ul>
        )}
        {p.conversations.length === 0 ? <div className="p-5"><EmptyState title={p.archived ? "Kein Archiv" : "Noch keine Gespräche"} /></div> : (
          <ul className="divide-y divide-dash-border">
            {p.conversations.map((c) => (
              <li key={c.id}>
                <Link href={link({ gespraech: c.id })} className={cn("flex items-start gap-3 px-4 py-3 hover:bg-dash-subtle", c.id === p.selected && "bg-dash-raised")}>
                  <div className="min-w-0 flex-1">
                    <p className={cn("truncate text-sm", c.unread > 0 && "font-semibold")}>{c.otherName}</p>
                    <p className="truncate text-xs text-dash-muted">{c.lastFromMe ? "Du: " : ""}{c.lastBody ?? "–"}</p>
                  </div>
                  <div className="shrink-0 text-right text-[0.6875rem] text-dash-muted">{when(c.lastMessageAt)}{c.unread > 0 && <span className="mt-1 block"><Badge tone="solid">{c.unread}</Badge></span>}</div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card padded={false} title={conv ? conv.otherName : "Gespräch"} description={conv && !conv.maySend ? "Nachrichten an diese Person sind derzeit nicht möglich." : undefined}
        action={conv && <button type="button" className={btn("ghost", "sm")} onClick={async () => { await post("archivieren", { conversationId: conv.id, archived: !conv.archived }); router.push(`${p.base}?bereich=nachrichten`); router.refresh(); }}>{conv.archived ? "Wiederherstellen" : "Archivieren"}</button>}>
        {!conv ? <div className="p-5"><EmptyState title="Gespräch auswählen" text="Nur Text – keine Anhänge. Nachrichten sind nur für die beiden Beteiligten sichtbar." /></div> : (
          <>
            <div className="max-h-[55vh] min-h-[240px] space-y-2 overflow-y-auto p-4">
              {thread.length === 0 && <p className="text-center text-sm text-dash-muted">Noch keine Nachrichten.</p>}
              {thread.map((m) => (
                <div key={m.id} className={cn("max-w-[85%] rounded-xl px-3 py-2 text-sm", m.fromMe ? "ml-auto bg-dash-strong text-dash-invert" : "bg-dash-raised")}>
                  {/* plain text: React escapes, line breaks preserved, never rendered as HTML */}
                  <p className="whitespace-pre-wrap break-words">{m.body}</p>
                  <p className={cn("mt-1 text-[0.625rem]", m.fromMe ? "text-dash-invert/70" : "text-dash-muted")}>{when(m.createdAt)}</p>
                </div>
              ))}
              {conv.otherLastReadAt && thread.length > 0 && thread[thread.length - 1].fromMe && new Date(conv.otherLastReadAt) >= new Date(thread[thread.length - 1].createdAt) &&
                <p className="text-right text-[0.625rem] text-dash-muted">Gelesen {when(conv.otherLastReadAt)}</p>}
              <div ref={end} />
            </div>
            {conv.maySend && (
              <form className="flex gap-2 border-t border-dash-border p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
                <label htmlFor="msg" className="sr-only">Nachricht</label>
                <textarea id="msg" rows={2} maxLength={4000} className={textareaCls} value={text} onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }} />
                <button type="submit" className={btn("primary")} disabled={busy || !text.trim()}>Senden</button>
              </form>
            )}
            {error && <p role="alert" className="px-4 pb-3 text-xs">{error}</p>}
          </>
        )}
      </Card>
      <Dialog open={newOpen} onClose={() => setNewOpen(false)} title="Neues Gespräch" description="Nur Personen, mit denen Nachrichten erlaubt sind.">
        {p.contacts.length === 0 ? <p className="text-sm text-dash-muted">Keine Kontakte verfügbar.</p> : (
          <ul className="max-h-80 divide-y divide-dash-border overflow-y-auto text-sm">
            {p.contacts.map((c) => (
              <li key={c.userId}><button type="button" className="flex w-full items-center justify-between px-2 py-2.5 text-left hover:bg-dash-subtle" onClick={async () => {
                const r = await post("starten", { userId: c.userId });
                if (r.ok) { setNewOpen(false); router.push(`${p.base}?bereich=nachrichten&gespraech=${r.data.conversationId as string}`); }
              }}><span>{c.name}</span><span className="text-xs text-dash-muted">{c.role === "staff" ? "Mitarbeiter" : "Leitung"}</span></button></li>
            ))}
          </ul>
        )}
      </Dialog>
    </div>
  );
}

type AnnForm = { id?: string; title: string; body: string; audience: "alle" | "ausgewaehlt" | "standort"; locationId: string; selected: string[]; publishAt: string; expiresAt: string; requiresAck: boolean };
const EMPTY_ANN: AnnForm = { title: "", body: "", audience: "alle", locationId: "", selected: [], publishAt: "", expiresAt: "", requiresAck: false };

function AnnouncementsAdmin({ admin, contacts }: { admin: NonNullable<Props["admin"]>; contacts: Contact[] }) {
  const { run, busy, toastNode } = useApi();
  const [edit, setEdit] = useState<AnnForm | null>(null);
  const [publish, setPublish] = useState<string | null>(null);
  const [overview, setOverview] = useState<{ title: string; rows: { name: string; readAt: string | null; acknowledgedAt: string | null }[] } | null>(null);
  const toIso = (v: string) => (v ? new Date(v).toISOString() : null);
  return (
    <>
      <Card title="Ankündigungen" description="An alle, ausgewählte Personen oder einen Standort. Lesen und ausdrückliches Bestätigen werden getrennt erfasst."
        action={<button type="button" className={btn("primary", "sm")} onClick={() => setEdit({ ...EMPTY_ANN })}>+ Neue Ankündigung</button>} padded={false}>
        {admin.announcements.length === 0 ? <div className="p-5"><EmptyState title="Noch keine Ankündigungen" /></div> : (
          <ul className="divide-y divide-dash-border text-sm">
            {admin.announcements.map((a) => (
              <li key={a.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="font-medium">{a.title} <Badge tone={a.status === "veroeffentlicht" ? "solid" : a.status === "entwurf" ? "dashed" : "muted"}>{a.status === "veroeffentlicht" ? "Veröffentlicht" : a.status === "entwurf" ? "Entwurf" : "Archiviert"}</Badge></p>
                  <p className="text-xs text-dash-muted">{a.audience === "alle" ? "Alle" : a.audience === "standort" ? "Standort" : `${a.selected.length} Person(en)`}
                    {a.publishedAt ? ` · veröffentlicht ${when(a.publishedAt)}` : ""}{a.expiresAt ? ` · bis ${when(a.expiresAt)}` : ""}
                    {a.status !== "entwurf" ? ` · gelesen ${a.read}/${a.recipients}${a.requiresAck ? ` · bestätigt ${a.acknowledged}/${a.recipients}` : ""}` : ""}</p>
                </div>
                <div className="flex shrink-0 gap-2">
                  {a.status === "entwurf" && <button type="button" className={btn("secondary", "sm")} onClick={() => setEdit({ id: a.id, title: a.title, body: a.body, audience: a.audience, locationId: "", selected: a.selected,
                    publishAt: a.publishAt?.slice(0, 16) ?? "", expiresAt: a.expiresAt?.slice(0, 16) ?? "", requiresAck: a.requiresAck })}>Bearbeiten</button>}
                  {a.status === "entwurf" && <button type="button" className={btn("primary", "sm")} onClick={() => setPublish(a.id)}>Veröffentlichen</button>}
                  {a.status !== "entwurf" && <button type="button" className={btn("ghost", "sm")} onClick={async () => {
                    const r = await post("ankuendigung-empfaenger", { id: a.id }); setOverview({ title: a.title, rows: (r.data.rows as { name: string; readAt: string | null; acknowledgedAt: string | null }[]) ?? [] });
                  }}>Übersicht</button>}
                  {a.status === "veroeffentlicht" && <button type="button" className={btn("ghost", "sm")} onClick={() => run(A("ankuendigung-archivieren"), { id: a.id }, "Archiviert")}>Archivieren</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Dialog open={!!edit} onClose={() => setEdit(null)} wide title={edit?.id ? "Ankündigung bearbeiten" : "Neue Ankündigung"} description="Nur Text. Nach der Veröffentlichung nicht mehr änderbar."
        footer={<>
          <button type="button" className={btn("ghost")} onClick={() => setEdit(null)}>Abbrechen</button>
          <button type="button" className={btn("primary")} disabled={!edit || edit.title.trim().length < 2 || edit.body.trim().length < 2 || (edit.audience === "standort" && !edit.locationId) || (edit.audience === "ausgewaehlt" && edit.selected.length === 0) || !!busy}
            onClick={async () => { if (!edit) return; const ok = await run(A("ankuendigung-speichern"), { id: edit.id, title: edit.title, body: edit.body, audience: edit.audience,
              locationId: edit.audience === "standort" ? edit.locationId : null, selected: edit.audience === "ausgewaehlt" ? edit.selected : [], publishAt: toIso(edit.publishAt), expiresAt: toIso(edit.expiresAt),
              requiresAck: edit.requiresAck }, "Entwurf gespeichert"); if (ok) setEdit(null); }}>Als Entwurf speichern</button>
        </>}>
        {edit && (
          <div className="grid gap-3 text-sm sm:grid-cols-2">
            <div className="sm:col-span-2"><Field label="Titel" htmlFor="an-t"><input id="an-t" className={inputCls} value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field></div>
            <div className="sm:col-span-2"><Field label="Nachricht" htmlFor="an-b"><textarea id="an-b" rows={5} className={textareaCls} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></Field></div>
            <Field label="Empfänger" htmlFor="an-a"><select id="an-a" className={inputCls} value={edit.audience} onChange={(e) => setEdit({ ...edit, audience: e.target.value as AnnForm["audience"] })}>
              <option value="alle">Alle</option><option value="ausgewaehlt">Ausgewählte Personen</option>{admin.locations.length > 0 && <option value="standort">Standort</option>}</select></Field>
            {edit.audience === "standort" && <Field label="Standort" htmlFor="an-l"><select id="an-l" className={inputCls} value={edit.locationId} onChange={(e) => setEdit({ ...edit, locationId: e.target.value })}>
              <option value="">Bitte wählen</option>{admin.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>}
            {edit.audience === "ausgewaehlt" && (
              <div className="sm:col-span-2"><p className="mb-1 text-xs text-dash-muted">Personen</p>
                <div className="grid max-h-40 gap-1 overflow-y-auto sm:grid-cols-2">{contacts.map((c) => (
                  <label key={c.userId} className="flex items-center gap-2"><input type="checkbox" checked={edit.selected.includes(c.userId)}
                    onChange={(e) => setEdit({ ...edit, selected: e.target.checked ? [...edit.selected, c.userId] : edit.selected.filter((x) => x !== c.userId) })} /> {c.name}</label>))}</div></div>
            )}
            <Field label="Sichtbar ab (optional)" htmlFor="an-p"><input id="an-p" type="datetime-local" className={inputCls} value={edit.publishAt} onChange={(e) => setEdit({ ...edit, publishAt: e.target.value })} /></Field>
            <Field label="Sichtbar bis (optional)" htmlFor="an-e"><input id="an-e" type="datetime-local" className={inputCls} value={edit.expiresAt} onChange={(e) => setEdit({ ...edit, expiresAt: e.target.value })} /></Field>
            <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" checked={edit.requiresAck} onChange={(e) => setEdit({ ...edit, requiresAck: e.target.checked })} /> Ausdrückliche Bestätigung erforderlich</label>
          </div>
        )}
      </Dialog>
      <ConfirmDialog open={!!publish} onClose={() => setPublish(null)} title="Jetzt veröffentlichen?" description="Die Empfänger werden jetzt festgelegt und benachrichtigt. Danach keine Änderungen mehr." confirmLabel="Veröffentlichen"
        onConfirm={() => { const id = publish!; setPublish(null); void run(A("ankuendigung-veroeffentlichen"), { id }, "Veröffentlicht"); }} />
      <Dialog open={!!overview} onClose={() => setOverview(null)} title={overview ? `Übersicht: ${overview.title}` : ""}>
        <ul className="max-h-80 divide-y divide-dash-border overflow-y-auto text-sm">
          {overview?.rows.map((r, i) => <li key={i} className="flex justify-between gap-3 py-2"><span>{r.name}</span>
            <span className="text-xs text-dash-muted">{r.acknowledgedAt ? `bestätigt ${when(r.acknowledgedAt)}` : r.readAt ? `gelesen ${when(r.readAt)}` : "ungelesen"}</span></li>)}
        </ul>
      </Dialog>
      {toastNode}
    </>
  );
}

function EmailPanel({ email }: { email: Record<string, unknown> | null }) {
  const s = (email?.settings ?? {}) as Record<string, unknown>;
  const counts = (email?.counts ?? {}) as Record<string, number>;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="E-Mail-Versand" description="Vorbereitet, aber deaktiviert. Es werden keine E-Mails versendet und bei deaktiviertem Versand auch keine gesammelt.">
        <div className="mb-3 grid grid-cols-2 gap-3">
          <Stat label="Status" value={s.enabled ? "Aktiv" : "Deaktiviert"} emphasis />
          <Stat label="Anbieter" value={String(s.provider ?? "resend")} hint="Free-Plan: 100/Tag, 3.000/Monat" />
          <Stat label="Heute gesendet" value={Number(email?.sent_today ?? 0)} hint={`Limit ${String(s.daily_limit ?? 100)}`} />
          <Stat label="Diesen Monat" value={Number(email?.sent_month ?? 0)} hint={`Limit ${String(s.monthly_limit ?? 3000)}`} />
        </div>
        <p className="text-xs text-dash-muted">Aktivierung nur durch den Inhaber nach Freigabe: Absenderdomain (SPF/DKIM), aktuelle Free-Plan-Limits prüfen, API-Schlüssel als Server-Variable. Anmelde-E-Mails (Einladung, Passwort) laufen getrennt über Supabase Auth.</p>
      </Card>
      <Card title="Warteschlange" padded={false}>
        <div className="flex flex-wrap gap-2 p-4 text-xs">{["pending", "processing", "sent", "failed", "cancelled"].map((k) => <Badge key={k} tone="muted">{k}: {counts[k] ?? 0}</Badge>)}</div>
        {((email?.recent as Record<string, unknown>[] | undefined) ?? []).length === 0 ? <div className="px-5 pb-5"><EmptyState title="Leer" /></div> : (
          <ul className="divide-y divide-dash-border text-sm">{((email?.recent as Record<string, unknown>[]) ?? []).map((r, i) => (
            <li key={i} className="px-5 py-2">{String(r.template)} · {String(r.status)} · {when(String(r.created_at))}{r.last_error ? ` · ${String(r.last_error)}` : ""}</li>))}</ul>
        )}
      </Card>
    </div>
  );
}

function PreferencesPanel({ prefs, area, admin }: { prefs: Props["preferences"]; area: "admin" | "staff"; admin: Props["admin"] }) {
  const { run, busy, toastNode } = useApi();
  const cats = area === "staff" ? STAFF_CATEGORIES : (Object.keys(CATEGORY_DE) as NotificationCategory[]);
  const [f, setF] = useState(admin?.settings ?? null);
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Meine Benachrichtigungen" description="Wichtige Hinweise (z. B. „Ausstempeln fehlt“) kommen immer an. E-Mail erst nach Aktivierung des Versands." padded={false}>
        <ul className="divide-y divide-dash-border text-sm">
          {cats.map((c) => {
            const v = prefs[c] ?? { inApp: true, email: false };
            return (
              <li key={c} className="flex items-center justify-between gap-3 px-5 py-2.5">
                <span>{CATEGORY_DE[c]}</span>
                <span className="flex gap-4">
                  <label className="flex items-center gap-1.5"><input type="checkbox" defaultChecked={v.inApp} disabled={!!busy} onChange={(e) => run(A("einstellung"), { category: c, inApp: e.target.checked, email: v.email }, "Gespeichert")} /> In der App</label>
                  <label className="flex items-center gap-1.5"><input type="checkbox" defaultChecked={v.email} disabled={!!busy} onChange={(e) => run(A("einstellung"), { category: c, inApp: v.inApp, email: e.target.checked }, "Gespeichert")} /> E-Mail</label>
                </span>
              </li>
            );
          })}
        </ul>
      </Card>
      {f && (
        <Card title="Kommunikationsregeln" description="Für alle Konten. Aufbewahrungsfristen: Entscheidung des Inhabers – es wird nichts automatisch gelöscht.">
          <div className="space-y-3 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={f.staffToStaff} onChange={(e) => setF({ ...f, staffToStaff: e.target.checked })} /> Mitarbeiter dürfen einander schreiben</label>
            <Field label="Aufbewahrung Nachrichten (Monate, optional)" htmlFor="cr-m"><input id="cr-m" type="number" min={1} max={120} className={inputCls} value={f.messageRetentionMonths ?? ""} onChange={(e) => setF({ ...f, messageRetentionMonths: e.target.value ? Number(e.target.value) : null })} /></Field>
            <Field label="Aufbewahrung Benachrichtigungen (Monate, optional)" htmlFor="cr-n"><input id="cr-n" type="number" min={1} max={120} className={inputCls} value={f.notificationRetentionMonths ?? ""} onChange={(e) => setF({ ...f, notificationRetentionMonths: e.target.value ? Number(e.target.value) : null })} /></Field>
            <button type="button" className={btn("primary", "sm")} disabled={!!busy} onClick={() => run(A("kommunikation-einstellungen"), f, "Regeln gespeichert")}>Speichern</button>
          </div>
        </Card>
      )}
      {toastNode}
    </div>
  );
}
