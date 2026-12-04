"use client";

import Link from "next/link";
import { useState } from "react";
import { ConfirmDialog, Tabs } from "@/components/dashboard/interactive";
import { Card, EmptyState, Table, Td, Th, btn } from "@/components/dashboard/ui";
import type { Balance, LeaveRequestView } from "@/features/staff/types";
import { LeaveTable } from "./EmployeeRecord";
import { fmtDays, useApi } from "./useApi";

/** Admin "Abwesenheiten" with real data: open requests, all absences, balances. */
export function LeaveAdmin({ requests, balances, year, today }: {
  requests: LeaveRequestView[]; balances: { employeeId: string; name: string; balance: Balance | null }[]; year: number; today: string;
}) {
  const [tab, setTab] = useState("offen");
  const [reject, setReject] = useState<string | null>(null);
  const { run, busy, toastNode } = useApi();
  const open = requests.filter((r) => r.status === "beantragt");
  const upcoming = requests.filter((r) => r.status === "genehmigt" && r.endsOn >= today);
  const shown = tab === "offen" ? open : tab === "geplant" ? upcoming : [...requests].reverse();

  return (
    <div className="space-y-6">
      <Tabs label="Abwesenheiten" value={tab} onChange={setTab} tabs={[
        { id: "offen", label: "Offene Anträge", count: open.length }, { id: "geplant", label: "Geplant", count: upcoming.length },
        { id: "alle", label: "Alle" }, { id: "salden", label: `Urlaubssalden ${year}` },
      ]} />
      {tab !== "salden" ? (
        <Card padded={false}>
          {shown.length === 0 ? <div className="p-5"><EmptyState title={tab === "offen" ? "Keine offenen Anträge" : "Keine Einträge"} /></div> : (
            <LeaveTable showEmployee requests={shown} actions={(r) => r.status === "beantragt" ? (
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btn("primary", "sm")} disabled={busy !== null} onClick={() => run("/api/personal/entscheiden", { requestId: r.id, approve: true }, "Antrag genehmigt.")}>Genehmigen</button>
                <button type="button" className={btn("secondary", "sm")} onClick={() => setReject(r.id)}>Ablehnen</button>
              </div>
            ) : <Link href={`/admin/employees/${r.employeeId}`} className="text-xs text-dash-muted underline-offset-4 hover:underline">Zum Mitarbeiter</Link>} />
          )}
        </Card>
      ) : (
        <Card padded={false}>
          {balances.length === 0 ? <div className="p-5"><EmptyState title="Noch keine Mitarbeiter" /></div> : (
            <Table label="Urlaubssalden">
              <thead><tr><Th>Mitarbeiter</Th><Th>Anspruch</Th><Th>Genehmigt</Th><Th>Beantragt</Th><Th>Verbleibend</Th></tr></thead>
              <tbody>
                {balances.map(({ employeeId, name, balance: b }) => (
                  <tr key={employeeId}>
                    <Td><Link href={`/admin/employees/${employeeId}`} className="font-medium underline-offset-4 hover:underline">{name}</Link></Td>
                    <Td>{b?.hasEntitlement ? fmtDays((b.baseDays ?? 0) + b.carriedOverDays + b.adjustmentDays) : <span className="text-dash-muted">nicht hinterlegt</span>}</Td>
                    <Td className="tabular-nums">{fmtDays(b?.approvedDays ?? 0)}</Td>
                    <Td className="tabular-nums">{fmtDays(b?.pendingDays ?? 0)}</Td>
                    <Td className="font-semibold tabular-nums">{b?.remainingDays === null || !b ? "–" : fmtDays(b.remainingDays)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      )}
      <ConfirmDialog open={reject !== null} onClose={() => setReject(null)} title="Antrag ablehnen" confirmLabel="Ablehnen" requireReason
        onConfirm={(reason) => { const id = reject; setReject(null); if (id) run("/api/personal/entscheiden", { requestId: id, approve: false, note: reason }, "Antrag abgelehnt."); }} />
      {toastNode}
    </div>
  );
}
