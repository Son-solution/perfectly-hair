import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Real counts and lists for the admin frame (navigation badges, notification centre) and the
 * overview pages. The signed-in user's session decides what is visible (RLS): a user without
 * applications.manage simply gets no applications, staff only their own appointments.
 */
type Row = Record<string, unknown>;
const berlinDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" });
const shift = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

export type LiveRequest = { id: string; reference: string; customerName: string; preferredDate: string | null; preferredTime: string | null; createdAt: string; services: string };
export type LiveApplication = { id: string; name: string; title: string; at: string };
export type LiveLeave = { id: string; name: string; from: string; to: string; status: string; type: string; at: string };

export async function getAdminLiveData(today: string) {
  const supabase = await createSupabaseServerClient();
  const [requests, apps, leave, emps, todays, upcoming, board, corrections] = await Promise.all([
    supabase.from("appointments").select("id, reference, customer_name, preferred_date, preferred_time, created_at, appointment_services(service_name)")
      .eq("status", "requested").order("created_at", { ascending: false }).limit(50),
    supabase.from("job_applications").select("id, first_name, last_name, vacancy_title, received_at").eq("status", "neu").order("received_at", { ascending: false }).limit(20),
    supabase.from("leave_requests").select("id, employee_id, absence_type, starts_on, ends_on, status, created_at")
      .in("status", ["beantragt", "genehmigt"]).gte("ends_on", today).order("starts_on").limit(30),
    supabase.from("employees").select("id, first_name, last_name"),
    supabase.from("appointments").select("id, status, starts_at, customer_name, employee_id, appointment_services(service_name)")
      .gte("starts_at", `${shift(today, -1)}T00:00:00Z`).lte("starts_at", `${shift(today, 1)}T23:59:59Z`).order("starts_at"),
    supabase.from("appointments").select("id", { count: "exact", head: true }).eq("status", "confirmed").gte("starts_at", new Date().toISOString()),
    supabase.rpc("attendance_board", { p_day: today }),   // error without attendance.view_all → treated as empty
    supabase.from("attendance_corrections").select("id", { count: "exact", head: true }).eq("status", "offen"),
  ]);
  const names = new Map(((emps.data ?? []) as Row[]).map((e) => [e.id as string, `${e.first_name} ${e.last_name}`]));
  const svc = (r: Row) => ((r.appointment_services ?? []) as Row[]).map((x) => x.service_name as string).join(", ");
  return {
    requests: ((requests.data ?? []) as Row[]).map((r): LiveRequest => ({
      id: r.id as string, reference: r.reference as string, customerName: r.customer_name as string, preferredDate: (r.preferred_date as string | null) ?? null,
      preferredTime: ((r.preferred_time as string | null) ?? "").slice(0, 5) || null, createdAt: r.created_at as string, services: svc(r),
    })),
    applications: ((apps.data ?? []) as Row[]).map((a): LiveApplication => ({
      id: a.id as string, name: `${a.first_name} ${a.last_name}`, title: a.vacancy_title as string, at: a.received_at as string,
    })),
    leave: ((leave.data ?? []) as Row[]).map((l): LiveLeave => ({
      id: l.id as string, name: names.get(l.employee_id as string) ?? "Mitarbeiter", from: l.starts_on as string, to: l.ends_on as string,
      status: l.status as string, type: l.absence_type as string, at: l.created_at as string,
    })),
    // UTC bounds widened by a day; exact Berlin date filtered here (DST-safe)
    today: ((todays.data ?? []) as Row[]).filter((a) => berlinDate.format(new Date(a.starts_at as string)) === today).map((a) => ({
      id: a.id as string, status: a.status as string, startsAt: a.starts_at as string, customerName: a.customer_name as string,
      employee: a.employee_id ? names.get(a.employee_id as string) ?? null : null, services: svc(a),
    })),
    confirmedUpcoming: upcoming.count ?? 0,
    attendance: board.error ? null : ((board.data ?? []) as Row[]).map((b) => ({
      id: b.employee_id as string, name: b.name as string, state: b.state as string, since: (b.session_started_at as string | null) ?? null,
      late: b.late === true, missingCheckout: b.missing_checkout === true, shiftStart: (b.shift_start as string | null) ?? null,
    })),
    openCorrections: corrections.count ?? 0,
  };
}
