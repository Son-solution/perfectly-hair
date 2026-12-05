import { revalidateTag } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { PostgrestError } from "@supabase/supabase-js";
import { authEnabled } from "@/features/auth/config";
import { requireApi } from "@/features/auth/guards";
import { forbiddenOrigin, json, sameOrigin } from "@/features/auth/http";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { loadAuthContext } from "@/features/auth/session";
import type { Permission } from "@/features/dashboard/permissions";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createRouteClient } from "@/lib/supabase/route";
import { dbError as sharedDbError } from "@/features/admin/action-route";

/**
 * Employee, schedule and leave actions (JSON POST). Same model as /api/konten:
 * same-origin → rate limit → permission + MFA from the database → write with the ACTING
 * USER'S session (RLS, guards, audit) → only for termination the Auth Admin API (ban).
 */

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const time = z.string().regex(/^\d{2}:\d{2}$/);
const optText = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));
const dayPart = z.enum(["ganztags", "vormittags", "nachmittags"]);

const employeeFields = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  email: z.union([z.literal(""), z.email().max(254)]).optional().transform((v) => (v ? v.toLowerCase() : null)),
  phone: z.union([z.literal(""), z.string().regex(/^[+0-9 ()/-]{6,20}$/)]).optional().transform((v) => v || null),
  position: optText(120),
  employmentType: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/).nullable().optional(),
  employmentStart: z.union([z.literal(""), date]).optional().transform((v) => v || null),
  contractHoursWeek: z.number().min(0).max(60).nullable().optional(),
  vacationDaysYear: z.number().min(0).max(60).nullable().optional(),
  audiences: z.array(z.enum(["herren", "damen", "kinder"])).max(3).optional(),
});
const toRow = (f: z.infer<typeof employeeFields>) => ({
  first_name: f.firstName, last_name: f.lastName, email: f.email, phone: f.phone, position: f.position,
  employment_type: f.employmentType ?? null, employment_start: f.employmentStart,
  contract_hours_week: f.contractHoursWeek ?? null, vacation_days_year: f.vacationDaysYear ?? null, audiences: f.audiences ?? [],
});

const plannedBreak = z.object({ starts: time, ends: time }).refine((b) => b.ends > b.starts, "Pausenende muss nach dem Beginn liegen.");
const shift = z.object({
  weekday: z.number().int().min(1).max(7), starts: time, ends: time, breakMinutes: z.number().int().min(0).max(180),
  breaks: z.array(plannedBreak).max(6).optional(), locationId: uuid.nullable().optional(),
});
const resolution = z.literal("termine_beibehalten").optional();

const SCHEMAS = {
  "mitarbeiter-anlegen": employeeFields,
  "mitarbeiter-speichern": employeeFields.extend({ id: uuid }),
  "status": z.object({ id: uuid, status: z.enum(["active", "suspended"]) }),
  "beenden": z.object({ id: uuid, endDate: date, reason: z.string().trim().min(3).max(300) }),
  "archivieren": z.object({ id: uuid }),
  "leistungen": z.object({ id: uuid, serviceIds: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]*$/)).max(100) }),
  "dienstplan": z.object({ id: uuid, validFrom: date, shifts: z.array(shift).max(50), note: optText(300), resolution }),
  "ausnahme": z.object({ id: uuid, date, isDayOff: z.boolean(), note: optText(300), shifts: z.array(shift.omit({ weekday: true })).max(6).optional(), resolution }),
  "ausnahme-loeschen": z.object({ exceptionId: uuid, resolution }),
  "anspruch": z.object({ id: uuid, year: z.number().int().min(2020).max(2100), baseDays: z.number().min(0).max(60), carriedOverDays: z.number().min(0).max(60), carryoverExpiresOn: z.union([z.literal(""), date]).optional().transform((v) => v || null), note: optText(300) }),
  "korrektur": z.object({ id: uuid, year: z.number().int().min(2020).max(2100), days: z.number().min(-60).max(60).refine((v) => v !== 0), reason: z.string().trim().min(5).max(300) }),
  "notiz": z.object({ id: uuid, text: z.string().trim().min(2).max(2000) }),
  "abwesenheit-erfassen": z.object({ id: uuid, type: z.string(), from: date, to: date, dayPart, note: optText(500), certificate: z.boolean().optional() }),
  "entscheiden": z.object({ requestId: uuid, approve: z.boolean(), note: optText(500) }),
  "stornieren": z.object({ requestId: uuid, reason: optText(300) }),
  "beantragen": z.object({ type: z.string(), from: date, to: date, dayPart, note: optText(500) }),
  "dokument-teilen": z.object({ documentId: uuid, shared: z.boolean() }),
  "dokument-archivieren": z.object({ documentId: uuid, archived: z.boolean() }),
  "dokument-aufbewahrung": z.object({ documentId: uuid, retainUntil: z.union([z.literal(""), date]).transform((v) => v || null) }),
  "dokument-loeschen": z.object({ documentId: uuid, reason: z.string().trim().min(5).max(300) }),
  "dokument-protokoll": z.object({ id: uuid }),
  "profil-speichern": z.object({
    id: uuid, slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,60}$/, "Profil-Adresse: Kleinbuchstaben, Ziffern, Bindestriche."),
    displayName: z.string().trim().min(2).max(60), roleLabel: optText(80), bio: optText(1200), specializations: z.array(z.string().trim().min(2).max(40)).max(8),
    photoMediaId: z.string().regex(/^[a-z0-9][a-z0-9-]*$/).nullable(), sortOrder: z.number().int().min(0).max(1000), isVisible: z.boolean(), isBookable: z.boolean(),
    consentAt: z.union([z.literal(""), date]).transform((v) => v || null), consentNote: optText(300),
  }),
  "standorte": z.object({ id: uuid, locationIds: z.array(uuid).min(1).max(50) }),
} as const;
type Action = keyof typeof SCHEMAS;

const PERMISSION: Record<Action, Permission[]> = {
  "mitarbeiter-anlegen": ["employees.manage"], "mitarbeiter-speichern": ["employees.manage"], status: ["employees.manage"],
  beenden: ["employees.manage"], archivieren: ["employees.manage"], leistungen: ["employees.manage"],
  dienstplan: ["employees.manage"], ausnahme: ["employees.manage"], "ausnahme-loeschen": ["employees.manage"],
  anspruch: ["leave.manage"], korrektur: ["leave.manage"], notiz: ["employees.manage"],
  "abwesenheit-erfassen": ["leave.manage"], entscheiden: ["leave.manage"],
  stornieren: [], beantragen: ["leave.request_own"],
  "dokument-teilen": ["employees.manage"], "dokument-archivieren": ["employees.manage"], "dokument-aufbewahrung": ["employees.manage"],
  "dokument-loeschen": ["employees.manage"], "dokument-protokoll": ["employees.manage"], "profil-speichern": ["employees.manage"], standorte: ["employees.manage"], // stornieren: own pending or leave.manage — checked in the database
};

const CONSTRAINT_MESSAGES: Record<string, string> = {
  employees_terminated_has_end: "Für ein beendetes Arbeitsverhältnis ist ein Austrittsdatum nötig.",
  employees_dates: "Das Austrittsdatum liegt vor dem Eintritt.",
  employees_archive_only_terminated: "Archivieren ist nur nach beendeter Beschäftigung möglich.",
  employees_email_unique: "Diese E-Mail-Adresse ist bereits einem Mitarbeiter zugeordnet.",
  shift_order: "Schichtende muss nach dem Beginn liegen.",
  shift_break_fits: "Die Pause muss kürzer als die Schicht sein.",
  exc_shift_order: "Schichtende muss nach dem Beginn liegen.",
  exc_shift_break_fits: "Die Pause muss kürzer als die Schicht sein.",
  leave_partial_single_day: "Halbe Tage sind nur für einen einzelnen Tag möglich.",
  leave_dates: "Das Enddatum liegt vor dem Beginn.",
  schedule_exceptions_employee_id_date_key: "Für diesen Tag gibt es bereits eine Ausnahme.",
  employee_services_pkey: "Diese Leistung ist bereits zugewiesen.",
  public_profile_consent: "Ohne dokumentierte Einwilligung kann das Profil nicht veröffentlicht werden.",
  employee_public_profiles_slug_key: "Diese Profil-Adresse ist bereits vergeben.",
  public_profile_consent_not_future: "Das Datum der Einwilligung liegt in der Zukunft.",
};

function dbError(e: PostgrestError | null) {
  if (!e) return null;
  if (e.message.startsWith("KONFLIKT")) return sharedDbError(e);
  if (e.code === "42501") return json(403, { ok: false, message: "Für diese Aktion fehlt die Berechtigung." });
  const constraint = Object.keys(CONSTRAINT_MESSAGES).find((k) => e.message.includes(k));
  if (constraint) return json(400, { ok: false, message: CONSTRAINT_MESSAGES[constraint] });
  if (e.code === "P0001" || e.code === "22023") {
    const m = e.message.replace(/^[A-Z_]+:\s*/, "");
    return json(e.code === "P0001" ? 409 : 400, { ok: false, message: m });
  }
  if (e.code === "23503") return json(400, { ok: false, message: "Ein ausgewählter Wert ist nicht (mehr) gültig." });
  return json(400, { ok: false, message: "Die Änderung konnte nicht gespeichert werden." });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ aktion: string }> }) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const { aktion } = await params;
  if (!(aktion in SCHEMAS)) return json(404, { ok: false, message: "Unbekannte Aktion." });
  const action = aktion as Action;

  const { supabase, apply } = createRouteClient(request);
  const ctx = await loadAuthContext(supabase);
  const guard = requireApi(ctx, { permissions: PERMISSION[action] });
  if (!guard.ok) return apply(guard.response);
  if (!(await withinRateLimit("personal_actor", guard.userId, 300, 3600))) return apply(json(429, { ok: false, message: "Zu viele Aktionen. Bitte später erneut versuchen." }));

  const parsed = SCHEMAS[action].safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apply(json(400, { ok: false, message: "Bitte prüfen Sie die Angaben." }));
  // validated by the zod schema of this action above; the switch below reads its fields
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const b = parsed.data as any;
  const done = (extra: Record<string, unknown> = {}) => apply(json(200, { ok: true, ...extra }));
  const fail = (e: PostgrestError | null) => apply(dbError(e) ?? json(400, { ok: false, message: "Fehler." }));

  switch (action) {
    case "mitarbeiter-anlegen": {
      const { data, error } = await supabase.from("employees").insert(toRow(b)).select("id").single();
      return error ? fail(error) : done({ id: data.id });
    }
    case "mitarbeiter-speichern": {
      const { id, ...fields } = b as { id: string } & z.infer<typeof employeeFields>;
      const { error, data } = await supabase.from("employees").update(toRow(fields)).eq("id", id).select("id");
      return error ? fail(error) : data?.length ? done() : apply(json(404, { ok: false, message: "Mitarbeiter nicht gefunden." }));
    }
    case "status": {
      const { error } = await supabase.from("employees").update({ employment_status: b.status }).eq("id", b.id).neq("employment_status", "terminated");
      return error ? fail(error) : done();
    }
    case "beenden": {
      const { error } = await supabase.from("employees")
        .update({ employment_status: "terminated", employment_end: b.endDate, termination_reason: b.reason }).eq("id", b.id);
      if (error) return fail(error);
      // the database already deactivated the login (and revoked its sessions); also block sign-in
      const { data: acc } = await supabase.rpc("employee_accounts");
      const userId = ((acc ?? []) as { employee_id: string; user_id: string }[]).find((a) => a.employee_id === b.id)?.user_id;
      if (userId) {
        const { error: banError } = await createSupabaseAdminClient().auth.admin.updateUserById(userId, { ban_duration: "876000h" });
        if (banError) {
          await supabase.rpc("audit_account_event", { p_action: "ban_failed", p_target: userId, p_detail: { reason: "termination" } });
          return done({ warning: "Die Beschäftigung ist beendet und der Zugang gesperrt; die Anmeldesperre konnte nicht gesetzt werden." });
        }
        await supabase.rpc("audit_account_event", { p_action: "account_suspended", p_target: userId, p_detail: { reason: "termination" } });
      }
      return done();
    }
    case "archivieren": {
      const { error } = await supabase.from("employees").update({ archived_at: new Date().toISOString() }).eq("id", b.id);
      return error ? fail(error) : done();
    }
    case "leistungen": {
      const wanted = new Set(b.serviceIds as string[]);
      const { data: current, error: e1 } = await supabase.from("employee_services").select("service_id").eq("employee_id", b.id);
      if (e1) return fail(e1);
      const have = new Set((current ?? []).map((r) => r.service_id as string));
      const remove = [...have].filter((s) => !wanted.has(s));
      const add = [...wanted].filter((s) => !have.has(s));
      if (remove.length) {
        const { error } = await supabase.from("employee_services").delete().eq("employee_id", b.id).in("service_id", remove);
        if (error) return fail(error);
      }
      if (add.length) {
        const { error } = await supabase.from("employee_services").insert(add.map((s) => ({ employee_id: b.id, service_id: s })));
        if (error) return fail(error);
      }
      return done();
    }
    case "dienstplan": {
      const shifts = (b.shifts as z.infer<typeof shift>[]).map((s) => ({
        weekday: s.weekday, starts: s.starts, ends: s.ends, break_minutes: s.breakMinutes, location_id: s.locationId ?? null, breaks: s.breaks ?? [],
      }));
      const { error } = await supabase.rpc("set_work_schedule", { p_employee: b.id, p_valid_from: b.validFrom, p_shifts: shifts, p_note: b.note, p_resolution: b.resolution ?? null });
      return error ? fail(error) : done();
    }
    case "ausnahme": {
      // one transaction in the database: exception + shifts + planned breaks + conflict check
      const shifts = ((b.shifts as z.infer<typeof shift>[] | undefined) ?? []).map((x) => ({
        starts: x.starts, ends: x.ends, break_minutes: x.breakMinutes, location_id: x.locationId ?? null, breaks: x.breaks ?? [],
      }));
      const { error } = await supabase.rpc("set_schedule_exception", {
        p_employee: b.id, p_date: b.date, p_is_day_off: b.isDayOff, p_shifts: b.isDayOff ? [] : shifts, p_note: b.note ?? null, p_resolution: b.resolution ?? null,
      });
      return error ? fail(error) : done();
    }
    case "ausnahme-loeschen": {
      const { error } = await supabase.rpc("delete_schedule_exception", { p_id: b.exceptionId, p_resolution: b.resolution ?? null });
      return error ? fail(error) : done();
    }
    case "anspruch": {
      // explicit update-or-insert: the key columns (employee, year) are intentionally not updatable
      const values = { base_days: b.baseDays, carried_over_days: b.carriedOverDays, carryover_expires_on: b.carryoverExpiresOn, note: b.note };
      const { data: updated, error: e1 } = await supabase.from("leave_entitlements").update(values)
        .eq("employee_id", b.id).eq("year", b.year).select("year");
      if (e1) return fail(e1);
      if (!updated?.length) {
        const { error: e2 } = await supabase.from("leave_entitlements").insert({ employee_id: b.id, year: b.year, ...values });
        if (e2) return fail(e2);
      }
      return done();
    }
    case "korrektur": {
      const { error } = await supabase.from("leave_adjustments").insert({ employee_id: b.id, year: b.year, days: b.days, reason: b.reason });
      return error ? fail(error) : done();
    }
    case "notiz": {
      const { error } = await supabase.from("employee_notes").insert({ employee_id: b.id, text: b.text });
      return error ? fail(error) : done();
    }
    case "abwesenheit-erfassen": {
      const { error } = await supabase.rpc("record_absence", {
        p_employee: b.id, p_type: b.type, p_from: b.from, p_to: b.to, p_part: b.dayPart, p_note: b.note, p_certificate: b.certificate ?? null,
      });
      return error ? fail(error) : done();
    }
    case "entscheiden": {
      const { error } = await supabase.rpc("decide_leave", { p_id: b.requestId, p_approve: b.approve, p_note: b.note });
      return error ? fail(error) : done();
    }
    case "stornieren": {
      const { error } = await supabase.rpc("cancel_leave", { p_id: b.requestId, p_reason: b.reason });
      return error ? fail(error) : done();
    }
    case "dokument-teilen": {
      const { data, error } = await supabase.from("employee_documents").update({ shared_with_employee: b.shared }).eq("id", b.documentId).select("id");
      return error ? fail(error) : data?.length ? done() : fail({ code: "42501", message: "" } as PostgrestError);
    }
    case "dokument-archivieren": {
      const { data, error } = await supabase.from("employee_documents").update({ archived_at: b.archived ? new Date().toISOString() : null }).eq("id", b.documentId).select("id");
      return error ? fail(error) : data?.length ? done() : fail({ code: "42501", message: "" } as PostgrestError);
    }
    case "dokument-aufbewahrung": {
      const { data, error } = await supabase.from("employee_documents").update({ retain_until: b.retainUntil }).eq("id", b.documentId).select("id");
      return error ? fail(error) : data?.length ? done() : fail({ code: "42501", message: "" } as PostgrestError);
    }
    case "dokument-loeschen": {
      // the database checks archive + retention, logs the deletion and returns the file path
      const { data: path, error } = await supabase.rpc("delete_employee_document", { p_id: b.documentId, p_reason: b.reason });
      if (error) return fail(error);
      const rm = await supabase.storage.from("hr-documents").remove([path as string]);
      return done(rm.error ? { warning: "Der Eintrag wurde gelöscht, die Datei konnte nicht entfernt werden – bitte erneut versuchen oder die Verwaltung informieren." } : {});
    }
    case "dokument-protokoll": {
      const { data, error } = await supabase.rpc("document_access_log", { p_employee: b.id });
      return error ? fail(error) : done({ rows: data ?? [] });
    }
    case "profil-speichern": {
      // never published automatically: visible only with recorded consent (database constraint)
      const row = {
        slug: b.slug, display_name: b.displayName, role_label: b.roleLabel ?? null, bio: b.bio ?? null, specializations: b.specializations,
        photo_media_id: b.photoMediaId, sort_order: b.sortOrder, is_visible: b.isVisible, is_bookable: b.isBookable,
        consent_at: b.consentAt ? `${b.consentAt}T12:00:00Z` : null, consent_note: b.consentNote ?? null,
      };
      const { data: cur } = await supabase.from("employee_public_profiles").select("employee_id").eq("employee_id", b.id).maybeSingle();
      const { error } = cur
        ? await supabase.from("employee_public_profiles").update(row).eq("employee_id", b.id)
        : await supabase.from("employee_public_profiles").insert({ employee_id: b.id, ...row });
      if (error) return fail(error);
      revalidateTag("content", { expire: 0 });
      return done();
    }
    case "standorte": {
      const { data: emp } = await supabase.from("employees").select("home_location_id").eq("id", b.id).maybeSingle();
      if (!emp) return fail({ code: "42501", message: "" } as PostgrestError);
      const want = new Set<string>([...(b.locationIds as string[]), emp.home_location_id as string]);
      const { data: cur, error: e0 } = await supabase.from("employee_locations").select("location_id").eq("employee_id", b.id);
      if (e0) return fail(e0);
      const have = new Set(((cur ?? []) as { location_id: string }[]).map((x) => x.location_id));
      const del = [...have].filter((x) => !want.has(x));
      if (del.length) { const d = await supabase.from("employee_locations").delete().eq("employee_id", b.id).in("location_id", del); if (d.error) return fail(d.error); }
      const add = [...want].filter((x) => !have.has(x)).map((location_id) => ({ employee_id: b.id, location_id }));
      if (add.length) { const i = await supabase.from("employee_locations").insert(add); if (i.error) return fail(i.error); }
      return done();
    }
    case "beantragen": {
      const { data, error } = await supabase.rpc("request_leave", { p_type: b.type, p_from: b.from, p_to: b.to, p_part: b.dayPart, p_note: b.note });
      return error ? fail(error) : done({ id: data });
    }
  }
}
