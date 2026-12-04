"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/dashboard/interactive";
import { Card, EmptyState, btn } from "@/components/dashboard/ui";
import { useApi } from "@/components/dashboard/personal/useApi";
import type { ApptView } from "@/features/appointments/repository";
import { AUDIENCE_DE, StatusPill, dayLabel, when } from "./shared";

/**
 * Staff: own appointments only (RLS). Shows what is needed for the work — name, phone,
 * services, time, note. Accept/decline own requests if the salon allows it.
 */
export function StaffAppointmentsLive({ appointments, today, mayDecide, mayCancel, now }: { appointments: ApptView[]; today: string; mayDecide: boolean; mayCancel: boolean; now: number }) {
  const [reason, setReason] = useState<null | { id: string; kind: "reject" | "cancel" }>(null);
  const { run, busy, toastNode } = useApi();
  const requests = appointments.filter((a) => a.status === "requested");
  const upcoming = appointments.filter((a) => a.status === "confirmed" && when(a).date >= today);
  const days = [...new Set(upcoming.map((a) => when(a).date))].sort();
  const act = (id: string, action: string, extra: Record<string, unknown>, msg: string) => run("/api/termine/aktion", { id, action, ...extra }, msg);

  const item = (a: ApptView) => {
    const w = when(a);
    const started = a.startsAt ? new Date(a.startsAt).getTime() <= now : false;
    return (
      <li key={a.id} className="space-y-2 px-5 py-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold tabular-nums">{w.wish ? "Wunsch: " : ""}{w.date ? dayLabel(w.date) : ""} {w.time}{w.end ? `–${w.end}` : ""}</span>
          <StatusPill status={a.status} />
        </div>
        <p>{a.customerName} · {AUDIENCE_DE[a.audience]}{a.customerPhone && <> · <a className="underline" href={`tel:${a.customerPhone.replace(/[^+0-9]/g, "")}`}>{a.customerPhone}</a></>}</p>
        <p className="text-dash-muted">{a.services.map((s) => s.name).join(", ")}{a.customerNote ? ` · „${a.customerNote}“` : ""}</p>
        <div className="flex flex-wrap gap-2">
          {a.status === "requested" && mayDecide && <>
            <button type="button" className={btn("primary", "sm")} disabled={busy !== null || !a.startsAt} title={a.startsAt ? undefined : "Zeit und Dauer legt die Salonleitung fest"} onClick={() => act(a.id, "confirm", {}, "Termin angenommen.")}>Annehmen</button>
            <button type="button" className={btn("secondary", "sm")} onClick={() => setReason({ id: a.id, kind: "reject" })}>Ablehnen</button>
          </>}
          {a.status === "confirmed" && started && <>
            <button type="button" className={btn("secondary", "sm")} disabled={busy !== null} onClick={() => act(a.id, "complete", {}, "Erledigt.")}>Erledigt</button>
            <button type="button" className={btn("ghost", "sm")} disabled={busy !== null} onClick={() => act(a.id, "no_show", {}, "Als nicht erschienen markiert.")}>Nicht erschienen</button>
          </>}
          {a.status === "confirmed" && !started && mayCancel && <button type="button" className={btn("ghost", "sm")} onClick={() => setReason({ id: a.id, kind: "cancel" })}>Stornieren</button>}
        </div>
      </li>
    );
  };

  return (
    <div className="space-y-6">
      {requests.length > 0 && (
        <Card title="Offene Anfragen für dich" description={mayDecide ? "Du kannst eigene Anfragen annehmen oder ablehnen." : "Die Salonleitung entscheidet über Anfragen."} padded={false}>
          <ul className="divide-y divide-dash-border">{requests.map(item)}</ul>
        </Card>
      )}
      {days.length === 0 ? <Card><EmptyState title="Keine anstehenden Termine" /></Card> : days.map((d) => (
        <Card key={d} title={dayLabel(d, { weekday: "long", day: "numeric", month: "long" }) + (d === today ? " · heute" : "")} padded={false}>
          <ul className="divide-y divide-dash-border">{upcoming.filter((a) => when(a).date === d).sort((x, y) => when(x).time.localeCompare(when(y).time)).map(item)}</ul>
        </Card>
      ))}
      <ConfirmDialog open={reason !== null} onClose={() => setReason(null)} requireReason title={reason?.kind === "reject" ? "Anfrage ablehnen" : "Termin stornieren"} confirmLabel={reason?.kind === "reject" ? "Ablehnen" : "Stornieren"}
        onConfirm={(r) => { const x = reason; setReason(null); if (x) act(x.id, x.kind, { reason: r }, x.kind === "reject" ? "Anfrage abgelehnt." : "Termin storniert."); }} />
      {toastNode}
    </div>
  );
}
