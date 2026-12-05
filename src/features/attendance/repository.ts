import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type {
  Adjustment, AttendanceSettings, AttendanceState, BoardRow, CorrectionRow, DayRow, MonthSummary, SessionRow,
} from "./types";

/**
 * Attendance data for the connected dashboards. Always the signed-in user's session: the
 * database decides (staff: own records only; admins: attendance.view_all + MFA).
 */
type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : null);
const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

export const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
export const monthEnd = (d: string) => { const x = new Date(`${d.slice(0, 7)}-01T12:00:00Z`); x.setUTCMonth(x.getUTCMonth() + 1); x.setUTCDate(0); return x.toISOString().slice(0, 10); };

const toDay = (r: Row): DayRow => ({
  day: r.day as string, scheduledSec: n(r.scheduled_sec), shiftStart: s(r.shift_start), shiftEnd: s(r.shift_end), grossSec: n(r.worked_gross_sec),
  breakSec: n(r.break_sec), netSec: n(r.net_sec), creditedSec: n(r.credited_sec), creditReason: s(r.credit_reason), firstIn: s(r.first_in), lastOut: s(r.last_out),
  lateSec: n(r.late_sec), earlySec: n(r.early_sec), openSession: r.open_session === true, warnings: (r.warnings as string[] | null) ?? [],
});
const toMonth = (j: Row | null): MonthSummary | null => j && ({
  month: j.month as string, status: (j.status as MonthSummary["status"]) ?? "offen", scheduledSec: n(j.scheduled_sec), workedSec: n(j.worked_sec),
  breakSec: n(j.break_sec), creditedSec: n(j.credited_sec), adjustmentsSec: n(j.adjustments_sec), approvedOvertimeSec: n(j.approved_overtime_sec),
  balanceSec: n(j.balance_sec), carriedInSec: n(j.carried_in_sec), cumulativeSec: n(j.cumulative_sec), payableBasisSec: n(j.payable_basis_sec),
  lateDays: n(j.late_days), openSessions: n(j.open_sessions), warnings: (j.warnings as string[] | null) ?? [], closedAt: s((j.closed as Row | null)?.at),
});
const toState = (j: Row | null): AttendanceState => ({
  state: ((j?.state as AttendanceState["state"]) ?? "aus"), sessionStartedAt: s(j?.session_started_at), breakStartedAt: s(j?.break_started_at),
  serverNow: s(j?.server_now) ?? new Date(0).toISOString(),
});
const toCorrection = (r: Row, names: Map<string, string>): CorrectionRow => ({
  id: r.id as string, employeeId: r.employee_id as string, employeeName: names.get(r.employee_id as string) ?? null, kind: r.kind as CorrectionRow["kind"],
  workDate: r.work_date as string, proposedStart: s(r.proposed_start), proposedEnd: s(r.proposed_end), reason: r.reason as string,
  status: r.status as CorrectionRow["status"], requestedAt: r.requested_at as string, decidedAt: s(r.decided_at), decisionNote: s(r.decision_note),
  sessionId: s(r.session_id), breakId: s(r.break_id),
});

async function sessions(employeeId: string, from: string, to: string): Promise<SessionRow[]> {
  const supabase = await createSupabaseServerClient();
  // UTC bounds widened by a day; the page groups by the Berlin day of the effective start
  const lo = new Date(`${from}T00:00:00Z`); lo.setUTCDate(lo.getUTCDate() - 1);
  const hi = new Date(`${to}T23:59:59Z`); hi.setUTCDate(hi.getUTCDate() + 1);
  const { data } = await supabase.from("attendance_sessions")
    .select("id, employee_id, started_at, ended_at, corrected_started_at, corrected_ended_at, voided_at, source, attendance_breaks(id, started_at, ended_at, corrected_started_at, corrected_ended_at, voided_at)")
    .eq("employee_id", employeeId).gte("started_at", lo.toISOString()).lte("started_at", hi.toISOString()).order("started_at");
  return ((data ?? []) as Row[]).map((r) => ({
    id: r.id as string, employeeId: r.employee_id as string,
    start: (r.corrected_started_at ?? r.started_at) as string, end: s(r.corrected_ended_at ?? r.ended_at),
    originalStart: r.started_at as string, originalEnd: s(r.ended_at), corrected: !!(r.corrected_started_at || r.corrected_ended_at),
    source: r.source as SessionRow["source"], voided: !!r.voided_at,
    breaks: ((r.attendance_breaks ?? []) as Row[]).map((b) => ({
      id: b.id as string, start: (b.corrected_started_at ?? b.started_at) as string, end: s(b.corrected_ended_at ?? b.ended_at),
      corrected: !!(b.corrected_started_at || b.corrected_ended_at), voided: !!b.voided_at,
    })).sort((a, b) => a.start.localeCompare(b.start)),
  }));
}

/** Staff: own state, today, the month (days + totals), sessions of the month, corrections. */
export async function getMyAttendance(employeeId: string, today: string) {
  const supabase = await createSupabaseServerClient();
  const from = monthStart(today), to = monthEnd(today);
  const [state, days, month, sess, corr] = await Promise.all([
    supabase.rpc("attendance_state", { p_employee: employeeId }),
    supabase.rpc("attendance_days", { p_employee: employeeId, p_from: from, p_to: to }),
    supabase.rpc("working_time_month", { p_employee: employeeId, p_month: from }),
    sessions(employeeId, from, to),
    supabase.from("attendance_corrections").select("*").eq("employee_id", employeeId).order("requested_at", { ascending: false }).limit(50),
  ]);
  return {
    state: toState(state.data as Row | null),
    days: ((days.data ?? []) as Row[]).map(toDay),
    month: toMonth(month.data as Row | null),
    sessions: sess,
    corrections: ((corr.data ?? []) as Row[]).map((r) => toCorrection(r, new Map())),
  };
}

/** Admin: board for a day, open corrections, employees; detail (days, month, adjustments) for one employee. */
export async function getAdminAttendance(day: string, employeeId: string | null, month: string) {
  const supabase = await createSupabaseServerClient();
  const from = monthStart(month), to = monthEnd(month);
  const [board, corr, emps, settings, profiles, locations] = await Promise.all([
    supabase.rpc("attendance_board", { p_day: day }),
    supabase.from("attendance_corrections").select("*").eq("status", "offen").order("requested_at").limit(200),
    supabase.from("employees").select("id, first_name, last_name, home_location_id, is_active, employment_status").order("last_name"),
    supabase.from("attendance_settings").select("*").maybeSingle(),
    supabase.from("employee_time_profiles").select("employee_id, profile, note"),
    supabase.from("locations").select("id, name"),
  ]);
  const names = new Map(((emps.data ?? []) as Row[]).map((e) => [e.id as string, `${e.first_name} ${e.last_name}`]));
  let detail = null;
  if (employeeId) {
    const [days, mon, adj, sess, hist, events] = await Promise.all([
      supabase.rpc("attendance_days", { p_employee: employeeId, p_from: from, p_to: to }),
      supabase.rpc("working_time_month", { p_employee: employeeId, p_month: from }),
      supabase.from("working_time_adjustments").select("id, kind, seconds, reason, created_at").eq("employee_id", employeeId).eq("month", from).order("created_at"),
      sessions(employeeId, from, to),
      supabase.from("attendance_corrections").select("*").eq("employee_id", employeeId).gte("work_date", from).lte("work_date", to).order("requested_at", { ascending: false }),
      supabase.from("working_time_account_events").select("action, at, note").eq("employee_id", employeeId).eq("month", from).order("at"),
    ]);
    detail = {
      employeeId, days: ((days.data ?? []) as Row[]).map(toDay), month: toMonth(mon.data as Row | null),
      adjustments: ((adj.data ?? []) as Row[]).map((a): Adjustment => ({ id: a.id as string, kind: a.kind as Adjustment["kind"], seconds: n(a.seconds), reason: a.reason as string, createdAt: a.created_at as string })),
      sessions: sess, corrections: ((hist.data ?? []) as Row[]).map((r) => toCorrection(r, names)),
      events: ((events.data ?? []) as Row[]).map((e) => ({ action: e.action as string, at: e.at as string, note: s(e.note) })),
    };
  }
  const st = (settings.data ?? {}) as Row;
  return {
    board: ((board.data ?? []) as Row[]).map((b): BoardRow => ({
      employeeId: b.employee_id as string, name: b.name as string, state: (b.state as BoardRow["state"]) ?? "aus", sessionStartedAt: s(b.session_started_at),
      breakStartedAt: s(b.break_started_at), shiftStart: s(b.shift_start), late: b.late === true, missingCheckout: b.missing_checkout === true,
      workedTodaySec: n(b.worked_today_sec), locationId: s(b.location_id),
    })),
    corrections: ((corr.data ?? []) as Row[]).map((r) => toCorrection(r, names)),
    employees: ((emps.data ?? []) as Row[]).filter((e) => e.is_active || e.employment_status !== "terminated")
      .map((e) => ({ id: e.id as string, name: names.get(e.id as string) ?? "", locationId: s(e.home_location_id) })),
    locations: ((locations.data ?? []) as Row[]).map((l) => ({ id: l.id as string, name: l.name as string })),
    profiles: ((profiles.data ?? []) as Row[]).map((p) => ({ employeeId: p.employee_id as string, profile: p.profile as string, note: s(p.note) })),
    settings: {
      dailyLimitMin: n(st.daily_limit_min), dailyMaxMin: n(st.daily_max_min), averagingWeeks: n(st.averaging_weeks), breakAfter6hMin: n(st.break_after_6h_min),
      breakAfter9hMin: n(st.break_after_9h_min), breakMinSegmentMin: n(st.break_min_segment_min), maxContinuousMin: n(st.max_continuous_min),
      restPeriodMin: n(st.rest_period_min), lateToleranceMin: n(st.late_tolerance_min), earlyToleranceMin: n(st.early_tolerance_min),
      openSessionAlertMin: n(st.open_session_alert_min), creditPublicHolidays: st.credit_public_holidays === true, creditSalonClosures: st.credit_salon_closures === true,
    } satisfies AttendanceSettings,
    detail,
  };
}
