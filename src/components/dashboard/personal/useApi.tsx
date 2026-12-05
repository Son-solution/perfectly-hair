"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/**
 * POST helper for the connected (real-data) dashboard views: JSON in/out, German messages
 * from the server, success/error toast, then a server refresh so the page shows saved data.
 */
export function useApi() {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => {
    if (!msg) return;
    const t = window.setTimeout(() => setMsg(null), 4200);
    return () => window.clearTimeout(t);
  }, [msg]);

  /** onFail: receives the error body; return true to handle it yourself (no toast). */
  async function run(path: string, body: unknown, success: string, key = path, onFail?: (data: Record<string, unknown>) => boolean): Promise<Record<string, unknown> | null> {
    setBusy(key);
    try {
      const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok || !data.ok) {
        if (onFail?.(data)) return null;
        setMsg({ text: (data.message as string) ?? "Die Aktion ist fehlgeschlagen.", error: true });
        return null;
      }
      setMsg({ text: (data.warning as string) ?? success, error: !!data.warning });
      router.refresh();
      return data;
    } catch {
      setMsg({ text: "Keine Verbindung. Bitte prüfen Sie Ihre Internetverbindung.", error: true });
      return null;
    } finally {
      setBusy(null);
    }
  }

  const toastNode = (
    <div aria-live="polite" className="pointer-events-none fixed bottom-20 right-4 z-50 max-w-sm lg:bottom-4">
      {msg && (
        <div role={msg.error ? "alert" : "status"} className={msg.error
          ? "pointer-events-auto rounded-lg border-2 border-dash-strong bg-dash-surface px-4 py-3 text-sm text-dash-text shadow-xl"
          : "pointer-events-auto rounded-lg bg-dash-strong px-4 py-3 text-sm text-dash-invert shadow-xl"}>
          {msg.error && <span className="mr-1 font-semibold">Hinweis:</span>}{msg.text}
        </div>
      )}
    </div>
  );

  return { run, busy, toastNode };
}

export const fmtDay = (d: string, opts: Intl.DateTimeFormatOptions = { day: "2-digit", month: "2-digit", year: "numeric" }) =>
  new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("de-DE", { timeZone: "UTC", ...opts });
export const fmtDays = (n: number | null | undefined) => (n === null || n === undefined ? "–" : `${n.toLocaleString("de-DE", { maximumFractionDigits: 1 })} ${n === 1 ? "Tag" : "Tage"}`);
