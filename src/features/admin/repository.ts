import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type {
  AbsenceTypeRow, AudienceRule, BookingRow, ExceptionRow, HistoryRow, HolidayRow, HourRow, LocationRow, PermissionRow, PrivacyVersion,
  SettingsBundle, TypeRow, UserRow, WalkInRule,
} from "./types";

/**
 * Administration data for the connected dashboard (Step 11). Reads with the signed-in user's
 * session: RLS decides what is visible. Tables the user may not read come back empty, and
 * the page shows "Kein Zugriff" or a configuration-required state. Never mock data.
 */
type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : null);
const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const hm = (v: unknown) => (typeof v === "string" ? v.slice(0, 5) : "");

/** Throws on a database error: production never silently falls back to demo data. */
function rows<T = Row>(r: { data: unknown; error: { message: string } | null }, label: string): T[] {
  if (r.error) throw new Error(`Daten konnten nicht geladen werden (${label}).`);
  return (r.data ?? []) as T[];
}

export async function getSettingsBundle(): Promise<SettingsBundle> {
  const sb = await createSupabaseServerClient();
  const year = new Date().getUTCFullYear();
  const [biz, locs, hours, exc, hol, book, aud, walk, et, at, att, pay, rec, ret, priv, comm, reg] = await Promise.all([
    sb.from("business_settings").select("*").maybeSingle(),
    sb.from("locations").select("*").order("is_default", { ascending: false }).order("name"),
    sb.from("opening_hours").select("id, location_id, weekday, opens, closes").order("weekday").order("opens"),
    sb.from("opening_exceptions").select("id, location_id, starts_on, ends_on, kind, label, note, opening_exception_hours(opens, closes)").gte("ends_on", `${year - 1}-01-01`).order("starts_on"),
    sb.from("public_holidays").select("region_code, date, name, source").gte("date", `${year}-01-01`).lte("date", `${year + 1}-12-31`).order("date"),
    sb.from("booking_settings").select("*"),
    sb.from("audience_booking_rules").select("location_id, audience, requests_enabled"),
    sb.from("walk_in_rules").select("location_id, audience, weekday"),
    sb.from("employment_types").select("*").order("sort_order"),
    sb.from("absence_types").select("*").order("sort_order"),
    sb.from("attendance_settings").select("*").maybeSingle(),
    sb.from("payroll_settings").select("dual_approval_required, single_admin_mode, single_admin_reason").maybeSingle(),
    sb.from("recruitment_settings").select("*").maybeSingle(),
    sb.from("retention_settings").select("*").maybeSingle(),
    sb.from("privacy_notice_versions").select("*").order("created_at", { ascending: false }),
    sb.from("communication_settings").select("*").maybeSingle(),
    sb.from("holiday_regions").select("code, name").order("name"),
  ]);
  if (biz.error || !biz.data) throw new Error("Daten konnten nicht geladen werden (Salon).");
  const b = biz.data as Row;
  const a = att.data as Row | null;
  const p = pay.data as Row | null;
  const r = rec.data as Row | null;
  const t = ret.data as Row | null;
  const c = comm.data as Row | null;
  return {
    business: {
      name: b.name as string, shortName: b.short_name as string, tagline: s(b.tagline), description: s(b.description),
      social: (b.social as { label: string; href: string }[]) ?? [], bookingsEnabled: b.bookings_enabled === true,
      ownerName: s(b.owner_name), vatId: s(b.vat_id), chamber: s(b.chamber), registrationNumber: s(b.registration_number),
    },
    locations: rows(locs, "Standorte").map((l): LocationRow => ({
      id: l.id as string, slug: l.slug as string, name: l.name as string, isDefault: l.is_default === true, isActive: l.is_active === true,
      timezone: l.timezone as string, street: s(l.street), postalCode: s(l.postal_code), city: s(l.city), country: (l.country as string) ?? "DE",
      phoneDisplay: s(l.phone_display), phoneE164: s(l.phone_e164), email: s(l.email), holidayRegion: s(l.holiday_region),
      closedOnPublicHolidays: l.closed_on_public_holidays === null || l.closed_on_public_holidays === undefined ? null : l.closed_on_public_holidays === true,
    })),
    hours: rows(hours, "Öffnungszeiten").map((h): HourRow => ({ id: h.id as string, locationId: h.location_id as string, weekday: Number(h.weekday), opens: hm(h.opens), closes: hm(h.closes) })),
    exceptions: rows(exc, "Ausnahmen").map((x): ExceptionRow => ({
      id: x.id as string, locationId: x.location_id as string, startsOn: x.starts_on as string, endsOn: x.ends_on as string,
      kind: x.kind as ExceptionRow["kind"], label: x.label as string, note: s(x.note),
      hours: ((x.opening_exception_hours as Row[]) ?? []).map((h) => ({ opens: hm(h.opens), closes: hm(h.closes) })).sort((u, v) => u.opens.localeCompare(v.opens)),
    })),
    holidays: rows(hol, "Feiertage").map((h): HolidayRow => ({ regionCode: h.region_code as string, date: h.date as string, name: h.name as string, source: h.source as HolidayRow["source"] })),
    booking: rows(book, "Buchung").map((x): BookingRow => ({
      locationId: x.location_id as string, mode: x.mode as BookingRow["mode"], onlineBookingActive: x.online_booking_active === true,
      approvalMode: s(x.approval_mode), cancellationPolicy: s(x.cancellation_policy),
      requestMinLeadDays: Number(x.request_min_lead_days), requestMaxDaysAhead: Number(x.request_max_days_ahead),
      requestMinMinutesBeforeClosing: Number(x.request_min_minutes_before_closing),
      walkInEnabled: x.walk_in_enabled === true, walkInTitle: s(x.walk_in_title), walkInText: s(x.walk_in_text), walkInBookingNotice: s(x.walk_in_booking_notice),
      privacyNoticeVersion: s(x.privacy_notice_version),
    })),
    audienceRules: rows(aud, "Bereiche").map((x): AudienceRule => ({ locationId: x.location_id as string, audience: x.audience as AudienceRule["audience"], requestsEnabled: x.requests_enabled === true })),
    walkIn: rows(walk, "Ohne Termin").map((x): WalkInRule => ({ locationId: x.location_id as string, audience: x.audience as WalkInRule["audience"], weekday: Number(x.weekday) })),
    employmentTypes: rows(et, "Beschäftigungsarten").map((x): TypeRow => ({ key: x.key as string, label: x.label as string, sortOrder: Number(x.sort_order), isActive: x.is_active === true })),
    absenceTypes: rows(at, "Abwesenheitsarten").map((x): AbsenceTypeRow => ({
      key: x.key as string, label: x.label as string, sortOrder: Number(x.sort_order), isActive: x.is_active === true,
      deductsVacation: x.deducts_vacation === true, requiresApproval: x.requires_approval === true, isSick: x.is_sick === true,
      allowsPartial: x.allows_partial === true, creditsWorkingTime: x.credits_working_time === null || x.credits_working_time === undefined ? null : x.credits_working_time === true,
    })),
    attendance: a ? {
      lateToleranceMin: Number(a.late_tolerance_min), earlyToleranceMin: Number(a.early_tolerance_min), openSessionAlertMin: Number(a.open_session_alert_min),
      creditPublicHolidays: a.credit_public_holidays === true, creditSalonClosures: a.credit_salon_closures === true,
      dailyLimitMin: Number(a.daily_limit_min), dailyMaxMin: Number(a.daily_max_min), averagingWeeks: Number(a.averaging_weeks),
      breakAfter6hMin: Number(a.break_after_6h_min), breakAfter9hMin: Number(a.break_after_9h_min), restPeriodMin: Number(a.rest_period_min),
    } : null,
    payroll: p ? { dualApprovalRequired: p.dual_approval_required === true, singleAdminMode: p.single_admin_mode === true, singleAdminReason: s(p.single_admin_reason) } : null,
    recruitment: r ? { unsolicitedEnabled: r.unsolicited_enabled === true, privacyNoticeVersion: s(r.privacy_notice_version), retentionMonths: n(r.retention_months), retentionApprovedAt: s(r.retention_approved_at), keepOnFileMonths: n(r.keep_on_file_months) } : null,
    retention: t ? { customersMonths: n(t.customers_months), attendanceYears: n(t.attendance_years), payrollYears: n(t.payroll_years), documentsYears: n(t.documents_years), contentVersionsMonths: n(t.content_versions_months), note: s(t.note), approvedAt: s(t.approved_at) } : null,
    privacy: (priv.data ?? []).map((x: Row): PrivacyVersion => ({ id: x.id as string, scope: x.scope as PrivacyVersion["scope"], version: x.version as string, summary: s(x.summary), legalReviewed: x.legal_reviewed === true, createdAt: x.created_at as string, activatedAt: s(x.activated_at) })),
    communication: c ? { staffToStaff: c.staff_to_staff_messages === true, messageRetentionMonths: n(c.message_retention_months), notificationRetentionMonths: n(c.notification_retention_months) } : null,
    regions: rows(reg, "Regionen").map((x) => ({ code: x.code as string, name: x.name as string })),
  };
}

export async function getUsers(): Promise<{ users: UserRow[]; permissions: PermissionRow[] }> {
  const sb = await createSupabaseServerClient();
  const [u, p] = await Promise.all([sb.rpc("admin_user_overview"), sb.from("permissions").select("key, label, is_sensitive, super_admin_only").order("sort_order")]);
  return {
    users: rows(u, "Benutzer").map((x): UserRow => ({
      userId: x.user_id as string, email: x.email as string, role: x.role as UserRow["role"], isActive: x.is_active === true,
      deactivatedReason: s(x.deactivated_reason), employeeId: s(x.employee_id), employeeName: s(x.employee_name),
      invitationAccepted: x.invitation_accepted === true, lastSignInAt: s(x.last_sign_in_at), mfaEnrolled: x.mfa_enrolled === true,
      overrides: (x.overrides as UserRow["overrides"]) ?? null, createdAt: x.created_at as string,
    })),
    permissions: rows(p, "Berechtigungen").map((x): PermissionRow => ({ key: x.key as string, label: x.label as string, isSensitive: x.is_sensitive === true, superAdminOnly: x.super_admin_only === true })),
  };
}

export async function getAccountHistory(userId: string): Promise<HistoryRow[]> {
  const sb = await createSupabaseServerClient();
  const r = await sb.rpc("account_history", { p_user: userId, p_limit: 50 });
  return rows(r, "Verlauf").map((x): HistoryRow => ({
    occurredAt: x.occurred_at as string, actor: x.actor as string, action: x.action as string, table: x.table_name as string,
    fields: (x.changed_fields as string[]) ?? null, oldData: (x.old_data as Record<string, unknown>) ?? null,
    newData: (x.new_data as Record<string, unknown>) ?? null, reason: s(x.reason),
  }));
}
