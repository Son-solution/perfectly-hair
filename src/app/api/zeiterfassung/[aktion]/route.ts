import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { PostgrestError } from "@supabase/supabase-js";
import { authEnabled } from "@/features/auth/config";
import { requireApi } from "@/features/auth/guards";
import { forbiddenOrigin, json, sameOrigin } from "@/features/auth/http";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { loadAuthContext } from "@/features/auth/session";
import type { Permission } from "@/features/dashboard/permissions";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Attendance actions (JSON POST). Timestamps are NEVER taken from the request for stamping:
 * the database uses its own clock. Authorization twice: here (permission, MFA for admin
 * actions) and in the database (RPCs: own record only, no self-approval, closed months locked).
 */
const uuid = z.string().regex(/^[0-9a-f-]{36}$/);
const iso = z.string().datetime({ offset: true });
const month = z.string().regex(/^\d{4}-\d{2}-01$/);
const reason = z.string().trim().min(5).max(500);

const SCHEMAS = {
  stempeln: z.object({ action: z.enum(["kommen", "gehen", "pause_start", "pause_ende"]) }),
  korrektur: z.object({
    employeeId: uuid.optional(), kind: z.enum(["sitzung_aendern", "sitzung_neu", "sitzung_entfernen", "pause_aendern", "pause_neu", "pause_entfernen"]),
    sessionId: uuid.optional(), breakId: uuid.optional(), start: iso.optional(), end: iso.optional(), reason, apply: z.boolean().optional(),
  }),
  zurueckziehen: z.object({ id: uuid }),
  entscheiden: z.object({ id: uuid, approve: z.boolean(), note: z.string().trim().max(500).optional() }),
  "monat-abschliessen": z.object({ employeeId: uuid, month, note: z.string().trim().max(500).optional() }),
  "monat-oeffnen": z.object({ employeeId: uuid, month, reason }),
  buchung: z.object({ employeeId: uuid, month, kind: z.enum(["korrektur", "freizeitausgleich", "ueberstunden_freigabe"]), minutes: z.number().int().min(-12000).max(12000), reason }),
  einstellungen: z.object({
    dailyLimitMin: z.number().int().min(60).max(720), dailyMaxMin: z.number().int().min(60).max(720), averagingWeeks: z.number().int().min(1).max(52),
    breakAfter6hMin: z.number().int().min(0).max(120), breakAfter9hMin: z.number().int().min(0).max(120), breakMinSegmentMin: z.number().int().min(1).max(60),
    maxContinuousMin: z.number().int().min(60).max(720), restPeriodMin: z.number().int().min(0).max(1440), lateToleranceMin: z.number().int().min(0).max(120),
    earlyToleranceMin: z.number().int().min(0).max(120), openSessionAlertMin: z.number().int().min(60).max(1440),
    creditPublicHolidays: z.boolean(), creditSalonClosures: z.boolean(),
  }),
  profil: z.object({ employeeId: uuid, profile: z.enum(["standard", "jugendarbeitsschutz", "individuell"]), note: z.string().trim().max(300).optional() }),
} as const;
type Action = keyof typeof SCHEMAS;

// staff actions: own record (DB checks track_own); admin actions: permission + MFA
const PERMISSION: Record<Action, { permissions: Permission[]; mfa: boolean }> = {
  stempeln: { permissions: ["attendance.track_own"], mfa: false },
  korrektur: { permissions: [], mfa: false },
  zurueckziehen: { permissions: ["attendance.track_own"], mfa: false },
  entscheiden: { permissions: ["attendance.correct"], mfa: true },
  "monat-abschliessen": { permissions: ["attendance.correct"], mfa: true },
  "monat-oeffnen": { permissions: ["attendance.correct"], mfa: true },
  buchung: { permissions: ["attendance.correct"], mfa: true },
  einstellungen: { permissions: ["attendance.correct"], mfa: true },
  profil: { permissions: ["employees.manage"], mfa: true },
};

function dbError(e: PostgrestError) {
  if (e.code === "42501") return json(403, { ok: false, message: "Für diese Aktion fehlt die Berechtigung." });
  if (e.code === "23P01") return json(409, { ok: false, message: "Die Zeiten überschneiden sich mit einem anderen Eintrag." });
  if (e.code === "23514") return json(400, { ok: false, message: "Die Angaben sind nicht plausibel (Ende vor Beginn oder falsches Vorzeichen)." });
  if (e.code === "P0001" || e.code === "22023") return json(409, { ok: false, message: e.message.replace(/^[A-Z_]+:\s*/, "") });
  return json(400, { ok: false, message: "Die Änderung konnte nicht gespeichert werden." });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ aktion: string }> }) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const { aktion } = await params;
  if (!(aktion in SCHEMAS)) return json(404, { ok: false, message: "Unbekannte Aktion." });
  const action = aktion as Action;
  const { supabase, apply } = createRouteClient(request);
  const guard = requireApi(await loadAuthContext(supabase), PERMISSION[action]);
  if (!guard.ok) return apply(guard.response);
  if (!(await withinRateLimit("zeit_actor", guard.userId, 600, 3600))) return apply(json(429, { ok: false, message: "Zu viele Aktionen. Bitte später erneut versuchen." }));
  const parsed = SCHEMAS[action].safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apply(json(400, { ok: false, message: "Bitte prüfen Sie die Angaben." }));
  // validated by the schema of this action
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const b = parsed.data as any;
  const out = (error: PostgrestError | null, extra: Record<string, unknown> = {}) => apply(error ? dbError(error) : json(200, { ok: true, ...extra }));

  switch (action) {
    case "stempeln": {
      const { data, error } = await supabase.rpc("attendance_clock", { p_action: b.action });
      return out(error, { state: data });
    }
    case "korrektur": {
      // direct (approved) adjustments for others need attendance.correct + MFA; the DB re-checks
      if (b.apply && !requireApi(await loadAuthContext(supabase), { permissions: ["attendance.correct"], mfa: true }).ok) {
        return apply(json(403, { ok: false, message: "Für diese Aktion fehlt die Berechtigung." }));
      }
      const { data, error } = await supabase.rpc("request_attendance_correction", { p: {
        employee_id: b.employeeId ?? null, kind: b.kind, session_id: b.sessionId ?? null, break_id: b.breakId ?? null,
        start: b.start ?? null, end: b.end ?? null, reason: b.reason, apply: b.apply === true,
      } });
      return out(error, { id: data });
    }
    case "zurueckziehen": return out((await supabase.rpc("withdraw_attendance_correction", { p_id: b.id })).error);
    case "entscheiden": return out((await supabase.rpc("decide_attendance_correction", { p_id: b.id, p_approve: b.approve, p_note: b.note ?? null })).error);
    case "monat-abschliessen": return out((await supabase.rpc("close_working_time_month", { p_employee: b.employeeId, p_month: b.month, p_note: b.note ?? null })).error);
    case "monat-oeffnen": return out((await supabase.rpc("reopen_working_time_month", { p_employee: b.employeeId, p_month: b.month, p_reason: b.reason })).error);
    case "buchung": return out((await supabase.rpc("add_working_time_adjustment", { p_employee: b.employeeId, p_month: b.month, p_kind: b.kind, p_minutes: b.minutes, p_reason: b.reason })).error);
    case "einstellungen": {
      const { data, error } = await supabase.from("attendance_settings").update({
        daily_limit_min: b.dailyLimitMin, daily_max_min: b.dailyMaxMin, averaging_weeks: b.averagingWeeks, break_after_6h_min: b.breakAfter6hMin,
        break_after_9h_min: b.breakAfter9hMin, break_min_segment_min: b.breakMinSegmentMin, max_continuous_min: b.maxContinuousMin,
        rest_period_min: b.restPeriodMin, late_tolerance_min: b.lateToleranceMin, early_tolerance_min: b.earlyToleranceMin,
        open_session_alert_min: b.openSessionAlertMin, credit_public_holidays: b.creditPublicHolidays, credit_salon_closures: b.creditSalonClosures,
      }).eq("id", true).select("id");
      if (!error && !data?.length) return apply(json(403, { ok: false, message: "Für diese Aktion fehlt die Berechtigung." }));
      return out(error);
    }
    case "profil": {
      if (b.profile === "standard") return out((await supabase.from("employee_time_profiles").delete().eq("employee_id", b.employeeId)).error);
      return out((await supabase.from("employee_time_profiles").upsert({ employee_id: b.employeeId, profile: b.profile, note: b.note ?? null })).error);
    }
  }
}
