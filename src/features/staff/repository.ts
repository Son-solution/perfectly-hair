import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type {
  AbsenceType, Account, Balance, HistoryEntry, LeaveRequestView, NoteEntry, Option, PlannedDay, ScheduleException,
  ScheduleVersion, StaffEmployee,
} from "./types";

/**
 * Employee / schedule / leave data for the CONNECTED dashboard pages (auth mode).
 * Always queries with the signed-in user's session: RLS decides what is visible (staff: own
 * records only; admins: with permission + MFA). No secret key, no mock data.
 */

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : null);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

function toEmployee(r: Row, account: Account | null): StaffEmployee {
  return {
    id: r.id as string,
    firstName: r.first_name as string,
    lastName: r.last_name as string,
    email: str(r.email),
    phone: str(r.phone),
    position: str(r.position),
    employmentType: str(r.employment_type),
    employmentStart: str(r.employment_start),
    employmentEnd: str(r.employment_end),
    status: (r.employment_status as StaffEmployee["status"]) ?? "active",
    terminationReason: str(r.termination_reason),
    archivedAt: str(r.archived_at),
    contractHoursWeek: num(r.contract_hours_week),
    vacationDaysYear: num(r.vacation_days_year),
    audiences: (r.audiences as string[]) ?? [],
    account,
  };
}

function toBalance(raw: unknown, year: number): Balance {
  const b = (raw ?? {}) as Row;
  return {
    year,
    hasEntitlement: b.has_entitlement === true,
    baseDays: num(b.base_days),
    carriedOverDays: num(b.carried_over_days) ?? 0,
    adjustmentDays: num(b.adjustment_days) ?? 0,
    approvedDays: num(b.approved_days) ?? 0,
    pendingDays: num(b.pending_days) ?? 0,
    remainingDays: num(b.remaining_days),
  };
}

const EMPLOYEE_COLUMNS =
  "id, first_name, last_name, email, phone, position, employment_type, employment_start, employment_end, employment_status, termination_reason, archived_at, contract_hours_week, vacation_days_year, audiences";

async function accountsByEmployee(supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>) {
  const { data } = await supabase.rpc("employee_accounts");
  const map = new Map<string, Account>();
  for (const a of (data ?? []) as Row[]) {
    map.set(a.employee_id as string, {
      userId: a.user_id as string,
      role: a.role as Account["role"],
      active: a.account_active === true,
      invitationAccepted: a.invitation_accepted === true,
      lastSignInAt: str(a.last_sign_in_at),
    });
  }
  return map;
}

export async function getOptions() {
  const supabase = await createSupabaseServerClient();
  const [types, absence, services] = await Promise.all([
    supabase.from("employment_types").select("key, label").eq("is_active", true).order("sort_order"),
    supabase.from("absence_types").select("key, label, deducts_vacation, requires_approval, is_sick, allows_partial").eq("is_active", true).order("sort_order"),
    supabase.from("services").select("id, name").neq("status", "archived").order("sort_order"),
  ]);
  return {
    employmentTypes: (types.data ?? []).map((t) => ({ key: t.key as string, label: t.label as string })) as Option[],
    absenceTypes: (absence.data ?? []).map((t) => ({
      key: t.key as string, label: t.label as string, deductsVacation: t.deducts_vacation as boolean,
      requiresApproval: t.requires_approval as boolean, isSick: t.is_sick as boolean, allowsPartial: t.allows_partial as boolean,
    })) as AbsenceType[],
    services: (services.data ?? []).map((s) => ({ key: s.id as string, label: s.name as string })) as Option[],
  };
}

/** Admin directory (employees.view). */
export async function listStaffEmployees(): Promise<StaffEmployee[]> {
  const supabase = await createSupabaseServerClient();
  const [{ data }, accounts] = await Promise.all([
    supabase.from("employees").select(EMPLOYEE_COLUMNS).order("last_name"),
    accountsByEmployee(supabase),
  ]);
  return ((data ?? []) as Row[]).map((r) => toEmployee(r, accounts.get(r.id as string) ?? null));
}

function mapRequests(rows: Row[], labels: Map<string, string>, names?: Map<string, string>): LeaveRequestView[] {
  return rows.map((r) => ({
    id: r.id as string,
    employeeId: r.employee_id as string,
    employeeName: names?.get(r.employee_id as string),
    type: r.absence_type as string,
    typeLabel: labels.get(r.absence_type as string) ?? (r.absence_type as string),
    startsOn: r.starts_on as string,
    endsOn: r.ends_on as string,
    dayPart: r.day_part as LeaveRequestView["dayPart"],
    days: Number(r.days),
    status: r.status as LeaveRequestView["status"],
    note: str(r.note),
    decisionNote: str(r.decision_note),
    createdAt: r.created_at as string,
  }));
}

/** Full record for the admin employee page. */
export async function getStaffEmployee(id: string, year: number) {
  const supabase = await createSupabaseServerClient();
  const { data: emp } = await supabase.from("employees").select(EMPLOYEE_COLUMNS).eq("id", id).maybeSingle();
  if (!emp) return null;
  const [accounts, services, schedules, exceptions, history, notes, entitlement, balance, requests, absence] = await Promise.all([
    accountsByEmployee(supabase),
    supabase.from("employee_services").select("service_id").eq("employee_id", id),
    supabase.from("work_schedules").select("id, valid_from, valid_to, note, work_schedule_shifts(weekday, starts, ends, break_minutes, location_id, work_schedule_breaks(starts, ends))").eq("employee_id", id).order("valid_from", { ascending: false }),
    supabase.from("schedule_exceptions").select("id, date, is_day_off, note, schedule_exception_shifts(starts, ends, schedule_exception_breaks(starts, ends))").eq("employee_id", id).gte("date", `${year - 1}-12-01`).order("date"),
    supabase.from("employment_history").select("changed_at, changes, reason").eq("employee_id", id).order("changed_at", { ascending: false }).limit(50),
    supabase.from("employee_notes").select("id, created_at, text").eq("employee_id", id).order("created_at", { ascending: false }),
    supabase.from("leave_entitlements").select("base_days, carried_over_days, carryover_expires_on, note").eq("employee_id", id).eq("year", year).maybeSingle(),
    supabase.rpc("leave_balance", { p_employee: id, p_year: year }),
    supabase.from("leave_requests").select("*").eq("employee_id", id).order("starts_on", { ascending: false }).limit(100),
    supabase.from("absence_types").select("key, label"),
  ]);
  const labels = new Map(((absence.data ?? []) as Row[]).map((t) => [t.key as string, t.label as string]));
  return {
    employee: toEmployee(emp as Row, accounts.get(id) ?? null),
    serviceIds: ((services.data ?? []) as Row[]).map((s) => s.service_id as string),
    schedules: ((schedules.data ?? []) as Row[]).map((s): ScheduleVersion => ({
      id: s.id as string, validFrom: s.valid_from as string, validTo: str(s.valid_to), note: str(s.note),
      shifts: ((s.work_schedule_shifts ?? []) as Row[])
        .map((x) => ({
          weekday: Number(x.weekday), starts: x.starts as string, ends: x.ends as string, breakMinutes: Number(x.break_minutes), locationId: str(x.location_id),
          breaks: ((x.work_schedule_breaks ?? []) as Row[]).map((b) => ({ starts: (b.starts as string).slice(0, 5), ends: (b.ends as string).slice(0, 5) })).sort((a, b) => a.starts.localeCompare(b.starts)),
        }))
        .sort((a, b) => a.weekday - b.weekday || a.starts.localeCompare(b.starts)),
    })),
    exceptions: ((exceptions.data ?? []) as Row[]).map((x): ScheduleException => ({
      id: x.id as string, date: x.date as string, isDayOff: x.is_day_off as boolean, note: str(x.note),
      shifts: ((x.schedule_exception_shifts ?? []) as Row[]).map((s) => ({
        starts: (s.starts as string).slice(0, 5), ends: (s.ends as string).slice(0, 5),
        breaks: ((s.schedule_exception_breaks ?? []) as Row[]).map((b) => ({ starts: (b.starts as string).slice(0, 5), ends: (b.ends as string).slice(0, 5) })),
      })).sort((a, b) => a.starts.localeCompare(b.starts)),
    })),
    history: ((history.data ?? []) as Row[]).map((h): HistoryEntry => ({ at: h.changed_at as string, changes: h.changes as HistoryEntry["changes"], reason: str(h.reason) })),
    notes: ((notes.data ?? []) as Row[]).map((n): NoteEntry => ({ id: n.id as string, at: n.created_at as string, text: n.text as string })),
    entitlement: entitlement.data
      ? { baseDays: Number(entitlement.data.base_days), carriedOverDays: Number(entitlement.data.carried_over_days), carryoverExpiresOn: str(entitlement.data.carryover_expires_on), note: str(entitlement.data.note) }
      : null,
    balance: balance.error ? null : toBalance(balance.data, year),
    requests: mapRequests((requests.data ?? []) as Row[], labels),
  };
}

/** Admin leave board (leave.manage). */
export async function listLeaveOverview(year: number) {
  const supabase = await createSupabaseServerClient();
  const [{ data: reqs }, { data: emps }, { data: types }] = await Promise.all([
    supabase.from("leave_requests").select("*").gte("ends_on", `${year - 1}-01-01`).order("starts_on", { ascending: true }).limit(500),
    supabase.from("employees").select("id, first_name, last_name, is_active").order("last_name"),
    supabase.from("absence_types").select("key, label"),
  ]);
  const names = new Map(((emps ?? []) as Row[]).map((e) => [e.id as string, `${e.first_name} ${e.last_name}`]));
  const labels = new Map(((types ?? []) as Row[]).map((t) => [t.key as string, t.label as string]));
  const active = ((emps ?? []) as Row[]).filter((e) => e.is_active);
  const balances = await Promise.all(active.map(async (e) => {
    const { data, error } = await supabase.rpc("leave_balance", { p_employee: e.id as string, p_year: year });
    return { employeeId: e.id as string, name: names.get(e.id as string) ?? "", balance: error ? null : toBalance(data, year) };
  }));
  return { requests: mapRequests((reqs ?? []) as Row[], labels, names), balances };
}

/** Planned days of one employee (own, or employees.view). */
export async function getPlannedDays(employeeId: string, from: string, to: string): Promise<PlannedDay[]> {
  const supabase = await createSupabaseServerClient();
  const [{ data, error }, brk] = await Promise.all([
    supabase.rpc("employee_schedule", { p_employee: employeeId, p_from: from, p_to: to }),
    supabase.rpc("employee_planned_breaks", { p_employee: employeeId, p_from: from, p_to: to }),
  ]);
  if (error) return [];
  const breaks = ((brk.data ?? []) as Row[]);
  const byDay = new Map<string, PlannedDay>();
  for (const r of (data ?? []) as Row[]) {
    const day = r.day as string;
    const entry = byDay.get(day) ?? { day, shifts: [], breaks: breaks.filter((b) => b.day === day).map((b) => ({ starts: (b.starts as string).slice(0, 5), ends: (b.ends as string).slice(0, 5) })), salonClosed: r.salon_closed === true, absence: str(r.absence), absenceStatus: (r.absence_status as PlannedDay["absenceStatus"]) ?? null };
    if (r.starts) entry.shifts.push({ starts: r.starts as string, ends: r.ends as string, breakMinutes: Number(r.break_minutes ?? 0) });
    byDay.set(day, entry);
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/** The signed-in employee's own data (staff pages). */
export async function getMyStaffData(employeeId: string, year: number) {
  const supabase = await createSupabaseServerClient();
  const [{ data: emp }, balance, { data: reqs }, { data: types }, { data: services }] = await Promise.all([
    supabase.from("employees").select(EMPLOYEE_COLUMNS).eq("id", employeeId).maybeSingle(),
    supabase.rpc("leave_balance", { p_employee: employeeId, p_year: year }),
    supabase.from("leave_requests").select("*").eq("employee_id", employeeId).order("starts_on", { ascending: false }).limit(100),
    supabase.from("absence_types").select("key, label"),
    supabase.from("employee_services").select("services(name)").eq("employee_id", employeeId),
  ]);
  const labels = new Map(((types ?? []) as Row[]).map((t) => [t.key as string, t.label as string]));
  return {
    employee: emp ? toEmployee(emp as Row, null) : null,
    balance: balance.error ? null : toBalance(balance.data, year),
    requests: mapRequests((reqs ?? []) as Row[], labels),
    serviceNames: ((services ?? []) as Row[]).map((s) => ((s.services as Row | null)?.name as string) ?? "").filter(Boolean),
  };
}
