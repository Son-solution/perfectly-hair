"use client";

import { useState } from "react";
import { Card, EmptyState, Field, Stat, btn, inputCls, textareaCls } from "@/components/dashboard/ui";
import { DAY_PART_LABEL, type AbsenceType, type Balance, type DayPart, type LeaveRequestView } from "@/features/staff/types";
import { LeaveTable } from "./EmployeeRecord";
import { fmtDays, useApi } from "./useApi";

/** Staff "Urlaub" with real data: balance, request form (server calculates days), history. */
export function MyLeaveLive({ balance, requests, types, today, year }: {
  balance: Balance | null; requests: LeaveRequestView[]; types: AbsenceType[]; today: string; year: number;
}) {
  const requestable = types.filter((t) => !t.isSick);
  const [d, setD] = useState({ type: requestable[0]?.key ?? "", from: today, to: today, dayPart: "ganztags" as DayPart, note: "" });
  const { run, busy, toastNode } = useApi();
  const t = types.find((x) => x.key === d.type);
  const single = d.from === d.to;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-4">
        <Stat label={`Anspruch ${year}`} value={balance?.hasEntitlement ? fmtDays((balance.baseDays ?? 0) + balance.carriedOverDays + balance.adjustmentDays) : "noch nicht hinterlegt"} />
        <Stat label="Genehmigt" value={fmtDays(balance?.approvedDays ?? 0)} />
        <Stat label="Beantragt" value={fmtDays(balance?.pendingDays ?? 0)} />
        <Stat label="Verbleibend" value={balance?.remainingDays === null || !balance ? "–" : fmtDays(balance.remainingDays)} emphasis />
      </div>
      <Card title="Neuer Antrag" description="Die Tage werden anhand deines Dienstplans berechnet – Feiertage und Betriebsruhe zählen nicht.">
        <div className="grid gap-4 sm:grid-cols-4">
          <Field label="Art" htmlFor="ml-type">
            <select id="ml-type" className={inputCls} value={d.type} onChange={(x) => setD({ ...d, type: x.target.value })}>
              {requestable.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
            </select>
          </Field>
          <Field label="Von" htmlFor="ml-from"><input id="ml-from" type="date" className={inputCls} min={today} value={d.from} onChange={(x) => setD({ ...d, from: x.target.value, to: x.target.value > d.to ? x.target.value : d.to })} /></Field>
          <Field label="Bis" htmlFor="ml-to"><input id="ml-to" type="date" className={inputCls} min={d.from} value={d.to} onChange={(x) => setD({ ...d, to: x.target.value })} /></Field>
          <Field label="Umfang" htmlFor="ml-part">
            <select id="ml-part" className={inputCls} value={single ? d.dayPart : "ganztags"} disabled={!single || !t?.allowsPartial} onChange={(x) => setD({ ...d, dayPart: x.target.value as DayPart })}>
              {(Object.keys(DAY_PART_LABEL) as DayPart[]).map((k) => <option key={k} value={k}>{DAY_PART_LABEL[k]}</option>)}
            </select>
          </Field>
          <div className="sm:col-span-3">
            <Field label="Anmerkung (optional)" htmlFor="ml-note"><textarea id="ml-note" rows={2} className={textareaCls} value={d.note} onChange={(x) => setD({ ...d, note: x.target.value })} /></Field>
          </div>
          <div className="flex items-end">
            <button type="button" className={btn("primary")} disabled={busy !== null || !d.type}
              onClick={async () => { if (await run("/api/personal/beantragen", { type: d.type, from: d.from, to: d.to, dayPart: single ? d.dayPart : "ganztags", note: d.note || undefined }, "Antrag gestellt.")) setD({ ...d, note: "" }); }}>
              {busy ? "Wird gesendet …" : "Beantragen"}
            </button>
          </div>
        </div>
        <p className="mt-3 text-xs text-dash-muted">Krankmeldungen bitte wie gewohnt telefonisch an die Salonleitung – sie werden dort erfasst, ohne Angaben zur Erkrankung.</p>
      </Card>
      <Card title="Meine Anträge" padded={false}>
        {requests.length === 0 ? <div className="p-5"><EmptyState title="Noch keine Anträge" /></div> : (
          <LeaveTable requests={requests} actions={(r) => r.status === "beantragt" ? (
            <button type="button" className={btn("ghost", "sm")} disabled={busy !== null} onClick={() => run("/api/personal/stornieren", { requestId: r.id }, "Antrag storniert.")}>Stornieren</button>
          ) : null} />
        )}
      </Card>
      {toastNode}
    </div>
  );
}
