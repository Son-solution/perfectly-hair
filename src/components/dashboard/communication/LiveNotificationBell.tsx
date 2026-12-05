"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { CATEGORY_DE, when, type NotificationRow } from "@/features/communication/types";
import { cn } from "@/lib/utils";
import { useNotificationSync } from "./useNotificationSync";

/** Header bell with real data: counter from the shared sync, list loaded on open. */
export function LiveNotificationBell({ area }: { area: "admin" | "staff" }) {
  const { status, refresh } = useNotificationSync();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationRow[] | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const total = status.unread;

  async function post(path: string, body: unknown) {
    const res = await fetch(`/api/kommunikation/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
  }
  async function load() {
    const r = await post("liste", { limit: 15 });
    setItems((r?.items as NotificationRow[] | undefined) ?? []);
  }

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => { const v = !open; setOpen(v); if (v) void load(); }} aria-expanded={open} aria-haspopup="true"
        aria-label={`Benachrichtigungen${total ? ` – ${total} ungelesen` : ""}`} className="relative rounded-md p-2 text-dash-text hover:bg-dash-subtle">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]">
          <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0" />
        </svg>
        {total > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-dash-strong px-1 text-[0.5625rem] font-semibold tabular-nums text-dash-invert">
            {total > 99 ? "99+" : total}
          </span>
        )}
      </button>
      {open && (
        <div className="fixed inset-x-3 top-16 z-50 overflow-hidden rounded-xl border border-dash-border bg-dash-surface shadow-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-96">
          <div className="flex items-center justify-between border-b border-dash-border px-4 py-3">
            <p className="text-sm font-semibold">Benachrichtigungen</p>
            <button type="button" disabled={total === 0} className="text-xs text-dash-muted underline-offset-2 hover:text-dash-text hover:underline disabled:opacity-40"
              onClick={async () => { await post("gelesen", { ids: null }); await Promise.all([load(), refresh()]); }}>Alle als gelesen markieren</button>
          </div>
          {(status.unreadMessages > 0 || status.ackPending > 0) && (
            <div className="flex gap-3 border-b border-dash-border px-4 py-2 text-xs">
              {status.unreadMessages > 0 && <Link href={`/${area}/nachrichten?bereich=nachrichten`} onClick={() => setOpen(false)} className="underline underline-offset-2">{status.unreadMessages} ungelesene Nachricht(en)</Link>}
              {status.ackPending > 0 && <Link href={area === "staff" ? "/staff/ankuendigungen" : "/admin/nachrichten?bereich=ankuendigungen"} onClick={() => setOpen(false)} className="underline underline-offset-2">{status.ackPending} Bestätigung(en) offen</Link>}
            </div>
          )}
          <ul className="max-h-[60vh] overflow-y-auto">
            {items === null && <li className="px-4 py-6 text-center text-sm text-dash-muted">Wird geladen …</li>}
            {items?.length === 0 && <li className="px-4 py-6 text-center text-sm text-dash-muted">Keine Benachrichtigungen.</li>}
            {items?.map((n) => (
              <li key={n.id} className="border-b border-dash-border last:border-0">
                <Link href={n.link ?? `/${area}/nachrichten`} onClick={() => { if (!n.readAt) void post("gelesen", { ids: [n.id] }).then(() => refresh()); setOpen(false); }}
                  className={cn("flex gap-3 px-4 py-3 hover:bg-dash-subtle", !n.readAt && "bg-dash-raised")}>
                  <span aria-hidden="true" className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", n.readAt ? "border border-dash-border" : "bg-dash-strong")} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={cn("truncate text-sm", !n.readAt && "font-semibold")}>{n.priority === "hoch" ? "⚠ " : ""}{n.title}</span>
                      <span className="shrink-0 text-[0.6875rem] tabular-nums text-dash-muted">{when(n.createdAt)}</span>
                    </span>
                    <span className="block truncate text-xs text-dash-muted">{CATEGORY_DE[n.category]}{n.body ? ` · ${n.body}` : ""}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <Link href={`/${area}/nachrichten`} onClick={() => setOpen(false)} className="block border-t border-dash-border px-4 py-2.5 text-center text-xs font-medium hover:bg-dash-subtle">Alle Benachrichtigungen</Link>
        </div>
      )}
    </div>
  );
}
