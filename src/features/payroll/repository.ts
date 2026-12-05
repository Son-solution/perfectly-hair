import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Compensation, MySummary, PayrollItem, PayrollRecord } from "./types";

/**
 * Payroll preparation data. Always the signed-in user's session: payroll tables are visible
 * only with payroll.view (+MFA); staff get their released summaries through an RPC.
 */
type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : null);
const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const ni = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export const toRecord = (r: Row, names: Map<string, string>): PayrollRecord => ({
  id: r.id as string, employeeId: r.employee_id as string, employeeName: names.get(r.employee_id as string) ?? "", month: r.month as string,
  version: n(r.version), status: r.status as PayrollRecord["status"], payType: (r.pay_type as PayrollRecord["payType"]) ?? null,
  hourlyRateCents: ni(r.hourly_rate_cents), monthlySalaryCents: ni(r.monthly_salary_cents), overtimeRateCents: ni(r.overtime_rate_cents),
  contractSecondsMonth: ni(r.contract_seconds_month), scheduledSec: n(r.scheduled_sec), workedSec: n(r.worked_sec), creditedSec: n(r.credited_sec),
  payableSec: n(r.payable_sec), approvedOvertimeSec: n(r.approved_overtime_sec), overtimePaidSec: n(r.overtime_paid_sec), balanceSec: n(r.balance_sec),
  baseCents: n(r.base_cents), overtimeCents: n(r.overtime_cents), grossItemsCents: n(r.gross_items_cents), preliminaryGrossCents: n(r.preliminary_gross_cents),
  advancesCents: n(r.advances_cents), deductionsCents: n(r.deductions_cents), otherNetCents: n(r.other_net_cents),
  groups: (((r.calc_detail as Row | null)?.gruppen as Row[] | undefined) ?? []), warnings: (r.warnings as string[] | null) ?? [],
  reviewRequired: r.review_required === true, reviewReason: s(r.review_reason), preparedBy: s(r.prepared_by), approvedBy: s(r.approved_by),
  secondApprovedBy: s(r.second_approved_by), approvalNote: s(r.approval_note), finalizedAt: s(r.finalized_at), exportedAt: s(r.exported_at),
  releasedAt: s(r.released_at), supersededAt: s(r.superseded_at), reopenReason: s(r.reopen_reason), calculatedAt: s(r.calculated_at),
});
const toItem = (i: Row): PayrollItem => ({
  id: i.id as string, employeeId: i.employee_id as string, month: i.month as string, kind: i.kind as PayrollItem["kind"], amountCents: n(i.amount_cents),
  reason: i.reason as string, legalBasis: s(i.legal_basis), needsReview: i.needs_professional_review === true, visible: i.visible_to_employee === true,
  internalNote: s(i.internal_note), createdBy: s(i.created_by), approvedAt: s(i.approved_at), approvedBy: s(i.approved_by), voidedAt: s(i.voided_at), voidReason: s(i.void_reason),
});
const toComp = (c: Row): Compensation => ({
  id: c.id as string, validFrom: c.valid_from as string, validTo: s(c.valid_to), payType: c.pay_type as Compensation["payType"],
  hourlyRateCents: ni(c.hourly_rate_cents), monthlySalaryCents: ni(c.monthly_salary_cents), overtimeRateCents: ni(c.overtime_rate_cents),
  contractSecondsMonth: ni(c.contract_seconds_month), reference: s(c.agreement_reference), note: s(c.note),
});

export async function employeeNames() {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from("employees").select("id, first_name, last_name, home_location_id, employment_status, employment_end").order("last_name");
  const rows = (data ?? []) as Row[];
  return {
    names: new Map(rows.map((e) => [e.id as string, `${e.first_name} ${e.last_name}`])),
    list: rows.map((e) => ({ id: e.id as string, name: `${e.first_name} ${e.last_name}`, locationId: s(e.home_location_id), status: e.employment_status as string })),
  };
}

/** Month overview: current records of all employees + account status. */
export async function getPayrollMonth(month: string) {
  const supabase = await createSupabaseServerClient();
  const [{ names, list }, recs, accounts, settings, locations] = await Promise.all([
    employeeNames(),
    supabase.from("payroll_records").select("*").eq("month", month).is("superseded_at", null),
    supabase.from("working_time_accounts").select("employee_id, status").eq("month", month),
    supabase.from("payroll_settings").select("*").maybeSingle(),
    supabase.from("locations").select("id, name"),
  ]);
  const st = (settings.data ?? {}) as Row;
  return {
    employees: list, records: ((recs.data ?? []) as Row[]).map((r) => toRecord(r, names)),
    accountClosed: Object.fromEntries(((accounts.data ?? []) as Row[]).map((a) => [a.employee_id as string, a.status === "abgeschlossen"])),
    locations: ((locations.data ?? []) as Row[]).map((l) => ({ id: l.id as string, name: l.name as string })),
    settings: {
      dualApproval: st.dual_approval_required === true, singleAdminMode: st.single_admin_mode === true, singleAdminReason: s(st.single_admin_reason),
      hourlyPayCredited: st.hourly_pay_credited === true, csvMapping: (st.csv_mapping as { spalte: string; feld: string }[] | null) ?? [],
    },
  };
}

/** Employee detail: versions, items, events, compensation history, agreements, commission preview. */
export async function getPayrollDetail(employeeId: string, month: string) {
  const supabase = await createSupabaseServerClient();
  const [{ names }, versions, items, comps, agreements, preview, minWage] = await Promise.all([
    employeeNames(),
    supabase.from("payroll_records").select("*").eq("employee_id", employeeId).eq("month", month).order("version", { ascending: false }),
    supabase.from("payroll_items").select("*").eq("employee_id", employeeId).eq("month", month).order("created_at"),
    supabase.from("employee_compensation").select("*").eq("employee_id", employeeId).order("valid_from", { ascending: false }),
    supabase.from("commission_agreements").select("*").eq("employee_id", employeeId).order("valid_from", { ascending: false }),
    supabase.rpc("commission_preview", { p_employee: employeeId, p_month: month }),
    supabase.from("minimum_wage_rates").select("*").order("valid_from", { ascending: false }),
  ]);
  const recs = ((versions.data ?? []) as Row[]).map((r) => toRecord(r, names));
  const ids = recs.map((r) => r.id);
  const { data: events } = ids.length
    ? await supabase.from("payroll_events").select("record_id, action, at, note").in("record_id", ids).order("at")
    : { data: [] };
  return {
    employeeId, employeeName: names.get(employeeId) ?? "", current: recs.find((r) => !r.supersededAt) ?? null, versions: recs,
    items: ((items.data ?? []) as Row[]).map(toItem), compensation: ((comps.data ?? []) as Row[]).map(toComp),
    agreements: ((agreements.data ?? []) as Row[]).map((a) => ({ id: a.id as string, validFrom: a.valid_from as string, validTo: s(a.valid_to), rateBp: n(a.rate_bp),
      approvedAt: s(a.approved_at), note: s(a.note) })),
    commissionPreview: (preview.data as Row | null) ?? null,
    minimumWage: ((minWage.data ?? []) as Row[]).map((m) => ({ validFrom: m.valid_from as string, hourlyCents: n(m.hourly_cents), note: m.source_note as string })),
    events: ((events ?? []) as Row[]).map((e) => ({ recordId: e.record_id as string, action: e.action as string, at: e.at as string, note: s(e.note) })),
  };
}

/** Staff: own released summaries (RPC filters: own, finalized, released, approved visible items). */
export async function getMySummaries(): Promise<MySummary[]> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.rpc("my_payroll_summaries");
  return ((data ?? []) as Row[]).map((r) => ({
    id: r.id as string, month: r.month as string, version: n(r.version), payType: s(r.pay_type), hourlyRateCents: ni(r.hourly_rate_cents),
    monthlySalaryCents: ni(r.monthly_salary_cents), scheduledSec: n(r.scheduled_sec), workedSec: n(r.worked_sec), creditedSec: n(r.credited_sec),
    payableSec: n(r.payable_sec), overtimePaidSec: n(r.overtime_paid_sec), overtimeCents: n(r.overtime_cents), baseCents: n(r.base_cents),
    grossItemsCents: n(r.gross_items_cents), preliminaryGrossCents: n(r.preliminary_gross_cents), advancesCents: n(r.advances_cents),
    deductionsCents: n(r.deductions_cents), releasedAt: s(r.released_at), items: (r.items as MySummary["items"]) ?? [],
  }));
}

/** Own released versions incl. corrected (superseded) ones – never notes, never other employees. */
export type MyHistoryRow = { id: string; month: string; version: number; superseded: boolean; supersededAt: string | null; releasedAt: string | null; payableSec: number; preliminaryGrossCents: number };
export async function getMyHistory(): Promise<MyHistoryRow[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("my_payroll_history");
  if (error) throw new Error("Verlauf konnte nicht geladen werden.");
  return ((data ?? []) as Row[]).map((r) => ({
    id: r.id as string, month: r.month as string, version: n(r.version), superseded: r.superseded === true, supersededAt: s(r.superseded_at),
    releasedAt: s(r.released_at), payableSec: n(r.payable_sec), preliminaryGrossCents: n(r.preliminary_gross_cents),
  }));
}
