import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Appointment + customer data for the connected dashboard pages (auth mode). Always the
 * signed-in user's session: RLS decides (admins: all; staff: only appointments assigned to
 * them, no customer profiles).
 */
type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : null);

export type ApptStatus = "requested" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show";
export type ApptView = {
  id: string; reference: string; status: ApptStatus; source: string; audience: string;
  customerId: string | null; customerName: string; customerPhone: string | null;
  employeeId: string | null; employeeName: string | null;
  startsAt: string | null; endsAt: string | null; preferredDate: string | null; preferredTime: string | null; alternativeTime: string | null;
  customerNote: string | null; internalNote: string | null; decisionReason: string | null; createdAt: string;
  services: { serviceId: string; name: string; priceCents: number | null; priceIsFrom: boolean; durationMin: number | null }[];
  events: { at: string; action: string; note: string | null }[];
};
export type EmployeeOption = { id: string; name: string; serviceIds: string[] };
export type ServiceOption = { id: string; name: string; audiences: string[] };

function toAppt(r: Row, names: Map<string, string>): ApptView {
  return {
    id: r.id as string, reference: r.reference as string, status: r.status as ApptStatus, source: r.source as string, audience: r.audience as string,
    customerId: s(r.customer_id), customerName: r.customer_name as string, customerPhone: s(r.customer_phone),
    employeeId: s(r.employee_id), employeeName: r.employee_id ? names.get(r.employee_id as string) ?? null : null,
    startsAt: s(r.starts_at), endsAt: s(r.ends_at), preferredDate: s(r.preferred_date), preferredTime: s(r.preferred_time), alternativeTime: s(r.alternative_time),
    customerNote: s(r.customer_note), internalNote: s(r.internal_note), decisionReason: s(r.decision_reason), createdAt: r.created_at as string,
    services: ((r.appointment_services ?? []) as Row[]).sort((a, b) => Number(a.position) - Number(b.position)).map((x) => ({
      serviceId: x.service_id as string, name: x.service_name as string, priceCents: x.price_cents === null ? null : Number(x.price_cents),
      priceIsFrom: x.price_is_from === true, durationMin: x.duration_min === null ? null : Number(x.duration_min),
    })),
    events: ((r.appointment_events ?? []) as Row[]).sort((a, b) => String(a.at).localeCompare(String(b.at))).map((e) => ({ at: e.at as string, action: e.action as string, note: s(e.note) })),
  };
}

/** UTC bounds widened by one day; the UI filters by the exact Berlin date (DST-safe). */
const utcBounds = (from: string, to: string) => {
  const d = (x: string, n: number) => { const v = new Date(`${x}T12:00:00Z`); v.setUTCDate(v.getUTCDate() + n); return v.toISOString().slice(0, 10); };
  return { lo: `${d(from, -1)}T00:00:00Z`, hi: `${d(to, 1)}T23:59:59Z` };
};

const SELECT = "*, appointment_services(service_id, service_name, price_cents, price_is_from, duration_min, position), appointment_events(at, action, note)";

/** Appointments touching [from, to] (local dates) plus all open requests. */
export async function listAppointmentsLive(from: string, to: string) {
  const supabase = await createSupabaseServerClient();
  const b = utcBounds(from, to);
  const [inRange, requests, emps, empSvc, prices, services] = await Promise.all([
    supabase.from("appointments").select(SELECT).gte("starts_at", b.lo).lte("starts_at", b.hi).order("starts_at").limit(800),
    supabase.from("appointments").select(SELECT).eq("status", "requested").order("created_at").limit(200),
    supabase.from("employees").select("id, first_name, last_name, is_active, employment_status").order("last_name"),
    supabase.from("employee_services").select("employee_id, service_id"),
    supabase.from("service_prices").select("service_id, audience").is("location_id", null),
    supabase.from("services").select("id, name, status, is_bookable").order("sort_order"),
  ]);
  const names = new Map(((emps.data ?? []) as Row[]).map((e) => [e.id as string, `${e.first_name} ${e.last_name}`]));
  const byId = new Map<string, ApptView>();
  for (const r of [...((inRange.data ?? []) as Row[]), ...((requests.data ?? []) as Row[])]) byId.set(r.id as string, toAppt(r, names));
  const audiences = new Map<string, string[]>();
  for (const p of (prices.data ?? []) as Row[]) audiences.set(p.service_id as string, [...(audiences.get(p.service_id as string) ?? []), p.audience as string]);
  return {
    appointments: [...byId.values()],
    employees: ((emps.data ?? []) as Row[]).filter((e) => e.is_active && e.employment_status === "active").map((e): EmployeeOption => ({
      id: e.id as string, name: names.get(e.id as string) ?? "",
      serviceIds: ((empSvc.data ?? []) as Row[]).filter((x) => x.employee_id === e.id).map((x) => x.service_id as string),
    })),
    services: ((services.data ?? []) as Row[]).filter((x) => x.status === "active" && x.is_bookable)
      .map((x): ServiceOption => ({ id: x.id as string, name: x.name as string, audiences: audiences.get(x.id as string) ?? [] })),
  };
}

/** Own appointments of the signed-in employee (RLS restricts to assigned ones). */
export async function listMyAppointments(from: string, to: string) {
  const supabase = await createSupabaseServerClient();
  const b = utcBounds(from, to);
  const [{ data }, { data: settings }] = await Promise.all([
    supabase.from("appointments").select(SELECT).or(`status.eq.requested,and(starts_at.gte.${b.lo},starts_at.lte.${b.hi})`).order("starts_at").limit(300),
    supabase.from("booking_settings").select("staff_may_decide_own, staff_may_cancel_own").limit(1).maybeSingle(),
  ]);
  return {
    appointments: ((data ?? []) as Row[]).map((r) => toAppt(r, new Map())),
    mayDecide: settings?.staff_may_decide_own === true,
    mayCancel: settings?.staff_may_cancel_own === true,
  };
}

export type CustomerRow = {
  id: string; firstName: string; lastName: string; phone: string | null; email: string | null; audience: string | null;
  marketingConsentAt: string | null; anonymizedAt: string | null; lastVisit: string | null; appointmentCount: number;
};

export async function searchCustomers(query: string, page: number, pageSize = 25) {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.rpc("search_customers", { p_query: query || null, p_limit: pageSize, p_offset: (page - 1) * pageSize });
  const rows = (data ?? []) as Row[];
  return {
    total: rows.length ? Number(rows[0].total) : 0,
    customers: rows.map((r): CustomerRow => ({
      id: r.id as string, firstName: r.first_name as string, lastName: r.last_name as string, phone: s(r.phone_display), email: s(r.email),
      audience: s(r.audience), marketingConsentAt: s(r.marketing_consent_at), anonymizedAt: s(r.anonymized_at), lastVisit: s(r.last_visit),
      appointmentCount: Number(r.appointment_count ?? 0),
    })),
  };
}

export async function getCustomer(id: string, withNotes: boolean) {
  const supabase = await createSupabaseServerClient();
  const { data: c } = await supabase.from("customers").select("*").eq("id", id).maybeSingle();
  if (!c) return null;
  const [appts, notes, dups, emps] = await Promise.all([
    supabase.from("appointments").select(SELECT).eq("customer_id", id).order("created_at", { ascending: false }).limit(100),
    withNotes ? supabase.from("customer_notes").select("id, text, created_at").eq("customer_id", id).order("created_at", { ascending: false }) : Promise.resolve({ data: [] }),
    supabase.rpc("customer_duplicates", { p_customer: id }),
    supabase.from("employees").select("id, first_name, last_name"),
  ]);
  const names = new Map(((emps.data ?? []) as Row[]).map((e) => [e.id as string, `${e.first_name} ${e.last_name}`]));
  const r = c as Row;
  return {
    customer: {
      id, firstName: r.first_name as string, lastName: r.last_name as string, phone: s(r.phone_display), email: s(r.email), audience: s(r.audience),
      source: r.source as string, legalBasis: r.legal_basis as string, privacyVersion: s(r.privacy_notice_version), legalRecordedAt: r.legal_basis_recorded_at as string,
      marketingConsentAt: s(r.marketing_consent_at), marketingSource: s(r.marketing_consent_source), marketingWithdrawnAt: s(r.marketing_withdrawn_at),
      anonymizedAt: s(r.anonymized_at), createdAt: r.created_at as string,
    },
    appointments: ((appts.data ?? []) as Row[]).map((a) => toAppt(a, names)),
    notes: ((notes.data ?? []) as Row[]).map((n) => ({ id: n.id as string, text: n.text as string, at: n.created_at as string })),
    duplicates: ((dups.data ?? []) as Row[]).map((d) => ({ id: d.id as string, name: `${d.first_name} ${d.last_name}`, phone: s(d.phone_display), reason: d.reason as string })),
  };
}
