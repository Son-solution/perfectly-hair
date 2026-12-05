"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SyncStatus } from "@/features/communication/types";

/**
 * ONE synchronisation per browser (not per component, not per tab):
 *  - polls the lightweight status endpoint every 60 s, only while a tab is visible and online;
 *  - tabs share results through a BroadcastChannel, so at most one tab polls per interval;
 *  - immediate resync on focus, visibility and reconnect (throttled to 10 s);
 *  - exponential backoff on errors (up to 5 min), reset on success.
 * The database stays authoritative; the session token never leaves the httpOnly cookies
 * (Supabase Realtime is prepared as an option, docs §24.4).
 */
const INTERVAL = 60_000, MIN_GAP = 10_000, MAX_BACKOFF = 300_000;
const EMPTY: SyncStatus = { unread: 0, unreadMessages: 0, ackPending: 0, latestId: 0 };

export function useNotificationSync(initial?: SyncStatus | null) {
  const [status, setStatus] = useState<SyncStatus>(initial ?? EMPTY);
  const last = useRef(0);
  const backoff = useRef(INTERVAL);
  const channel = useRef<BroadcastChannel | null>(null);
  const inflight = useRef(false);

  const sync = useCallback(async (force = false) => {
    if (inflight.current || typeof document === "undefined") return;
    if (!force && (document.hidden || !navigator.onLine)) return;
    if (!force && Date.now() - last.current < MIN_GAP) return;
    inflight.current = true;
    try {
      const res = await fetch("/api/kommunikation/status", { cache: "no-store", credentials: "same-origin" });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { status: SyncStatus };
      last.current = Date.now();
      backoff.current = INTERVAL;
      setStatus(data.status);
      channel.current?.postMessage({ type: "status", status: data.status, at: last.current });
    } catch {
      backoff.current = Math.min(backoff.current * 2, MAX_BACKOFF);
    } finally {
      inflight.current = false;
    }
  }, []);

  useEffect(() => {
    if ("BroadcastChannel" in window) {
      channel.current = new BroadcastChannel("ph-benachrichtigungen");
      channel.current.onmessage = (e: MessageEvent<{ type: string; status: SyncStatus; at: number }>) => {
        if (e.data?.type === "status") { last.current = e.data.at; setStatus(e.data.status); }
      };
    }
    let timer: number | undefined;
    const loop = () => {
      timer = window.setTimeout(async () => {
        if (Date.now() - last.current >= INTERVAL - 1000) await sync();
        loop();
      }, backoff.current);
    };
    const wake = () => { void sync(); };
    const first = window.setTimeout(() => { void sync(true); }, 0);
    loop();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("online", wake);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(first);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("online", wake);
      channel.current?.close();
      channel.current = null;
    };
  }, [sync]);

  return { status, refresh: () => sync(true) };
}
