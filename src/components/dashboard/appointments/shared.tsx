"use client";

import { Badge } from "@/components/dashboard/ui";
import type { ApptStatus, ApptView } from "@/features/appointments/repository";

export const STATUS_DE: Record<ApptStatus, string> = {
  requested: "Angefragt", confirmed: "Bestätigt", rejected: "Abgelehnt", cancelled: "Storniert", completed: "Abgeschlossen", no_show: "Nicht erschienen",
};
export const SOURCE_DE: Record<string, string> = { online: "Online-Anfrage", telefon: "Telefonisch", walk_in: "Laufkundschaft", rueckruf: "Aus Rückruf" };
export const AUDIENCE_DE: Record<string, string> = { herren: "Herren", damen: "Damen", kinder: "Kinder" };

const fmt = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** ISO instant → Berlin local {date: YYYY-MM-DD, time: HH:MM} (DST-correct). */
export function local(iso: string | null): { date: string; time: string } | null {
  if (!iso) return null;
  const p = Object.fromEntries(fmt.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
export const dayLabel = (d: string, opts: Intl.DateTimeFormatOptions = { weekday: "short", day: "2-digit", month: "2-digit" }) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE", { timeZone: "UTC", ...opts });
export { addDays, isoWeekday } from "@/features/appointments/dates";

/** Date + time shown for an appointment (confirmed time, else the customer's wish). */
export function when(a: ApptView) {
  const l = local(a.startsAt);
  if (l) return { date: l.date, time: l.time, end: local(a.endsAt)?.time ?? null, wish: false };
  return { date: a.preferredDate ?? "", time: (a.preferredTime ?? "").slice(0, 5), end: null, wish: true };
}
export const durationOf = (a: ApptView) =>
  a.startsAt && a.endsAt ? Math.round((new Date(a.endsAt).getTime() - new Date(a.startsAt).getTime()) / 60000)
    : a.services.every((s) => s.durationMin !== null) ? a.services.reduce((n, s) => n + (s.durationMin ?? 0), 0) : null;
export const price = (c: number | null, from: boolean) => (c === null ? "auf Anfrage" : `${from ? "ab " : ""}${(c / 100).toLocaleString("de-DE", { minimumFractionDigits: 0 })} €`);

export function StatusPill({ status }: { status: ApptStatus }) {
  const tone = status === "confirmed" ? "solid" : status === "requested" ? "outline" : status === "completed" ? "muted" : status === "no_show" ? "dashed" : "strike";
  return <Badge tone={tone}>{STATUS_DE[status]}</Badge>;
}
