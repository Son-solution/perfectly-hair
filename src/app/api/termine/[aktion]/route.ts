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
 * Appointment + customer actions for the dashboards (JSON POST). Authorization:
 * route (permission + MFA from the database) AND database (RPCs re-check permissions, the
 * salon policy for staff decisions, transitions, availability and the walk-in rule).
 */
const uuid = z.string().regex(/^[0-9a-f-]{36}$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const time = z.string().regex(/^\d{2}:\d{2}$/);
const audience = z.enum(["herren", "damen", "kinder"]);
const source = z.enum(["telefon", "walk_in", "rueckruf", "online"]);
const txt = (max: number) => z.string().trim().max(max).optional();

const SCHEMAS = {
  erstellen: z.object({
    customerId: uuid.optional(), firstName: txt(60), lastName: txt(60), phone: txt(20), email: txt(254),
    audience, services: z.array(z.object({ serviceId: z.string().regex(/^[a-z0-9-]+$/) })).min(1).max(5),
    employeeId: uuid.optional(), date: date.optional(), time: time.optional(), durationMin: z.number().int().min(5).max(480).optional(),
    source: source.exclude(["online"]), status: z.enum(["confirmed", "requested"]), internalNote: txt(2000),
  }),
  aktion: z.object({
    id: uuid, action: z.enum(["confirm", "reject", "cancel", "complete", "no_show", "reschedule", "assign", "note"]),
    employeeId: uuid.optional(), date: date.optional(), time: time.optional(), durationMin: z.number().int().min(5).max(480).optional(),
    reason: txt(500), note: txt(2000),
  }),
  konflikte: z.object({ employeeId: uuid.nullable(), date, time, durationMin: z.number().int().nullable(), services: z.array(z.string()).max(5), audience, source: source.default("telefon"), ignoreId: uuid.optional() }),
  "kunden-suche": z.object({ query: z.string().trim().max(80) }),
  "kunde-anlegen": z.object({ firstName: z.string().trim().min(1).max(60), lastName: z.string().trim().min(1).max(60), phone: txt(20), email: txt(254), audience: audience.optional() }),
  "kunde-speichern": z.object({ id: uuid, firstName: z.string().trim().min(1).max(60), lastName: z.string().trim().min(1).max(60), phone: txt(20), email: txt(254) }),
  "kunde-notiz": z.object({ id: uuid, text: z.string().trim().min(2).max(2000) }),
  "marketing-widerruf": z.object({ id: uuid }),
  zusammenfuehren: z.object({ keepId: uuid, removeId: uuid, reason: z.string().trim().min(5).max(300) }),
  anonymisieren: z.object({ id: uuid, reason: z.string().trim().min(5).max(300) }),
  einstellungen: z.object({ privacyVersion: z.string().trim().max(40).nullable(), staffMayDecide: z.boolean(), staffMayCancel: z.boolean() }),
} as const;
type Action = keyof typeof SCHEMAS;

const PERMISSION: Record<Action, Permission[]> = {
  erstellen: ["appointments.manage"], aktion: [], konflikte: ["appointments.manage"],
  "kunden-suche": ["customers.view"], "kunde-anlegen": ["customers.view"], "kunde-speichern": ["customers.view"],
  "kunde-notiz": ["customers.notes"], "marketing-widerruf": ["customers.view"], zusammenfuehren: ["customers.view"], anonymisieren: ["customers.view"],
  einstellungen: ["settings.manage"],
};

function dbError(e: PostgrestError) {
  if (e.code === "42501") return json(403, { ok: false, message: "Für diese Aktion fehlt die Berechtigung." });
  if (e.code === "P0001" || e.code === "22023") return json(409, { ok: false, message: e.message.replace(/^[A-Z_]+:\s*/, "") });
  if (e.message.includes("customers_contact")) return json(400, { ok: false, message: "Bitte Telefonnummer oder E-Mail-Adresse angeben." });
  if (e.message.includes("phone_display")) return json(400, { ok: false, message: "Bitte eine gültige Telefonnummer angeben." });
  if (e.message.includes("email")) return json(400, { ok: false, message: "Bitte eine gültige E-Mail-Adresse angeben." });
  return json(400, { ok: false, message: "Die Änderung konnte nicht gespeichert werden." });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ aktion: string }> }) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const { aktion } = await params;
  if (!(aktion in SCHEMAS)) return json(404, { ok: false, message: "Unbekannte Aktion." });
  const action = aktion as Action;
  const { supabase, apply } = createRouteClient(request);
  const guard = requireApi(await loadAuthContext(supabase), { permissions: PERMISSION[action], mfa: action === "einstellungen" });
  if (!guard.ok) return apply(guard.response);
  if (!(await withinRateLimit("termine_actor", guard.userId, 600, 3600))) return apply(json(429, { ok: false, message: "Zu viele Aktionen. Bitte später erneut versuchen." }));
  const parsed = SCHEMAS[action].safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apply(json(400, { ok: false, message: "Bitte prüfen Sie die Angaben." }));
  // validated by the schema of this action
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const b = parsed.data as any;
  const out = (error: PostgrestError | null, extra: Record<string, unknown> = {}) => apply(error ? dbError(error) : json(200, { ok: true, ...extra }));

  switch (action) {
    case "erstellen": {
      const { data, error } = await supabase.rpc("create_appointment", { p: {
        customer_id: b.customerId ?? null, first_name: b.firstName ?? null, last_name: b.lastName ?? null, phone: b.phone || null, email: b.email || null,
        audience: b.audience, services: b.services.map((x: { serviceId: string }) => ({ service_id: x.serviceId })),
        employee_id: b.employeeId ?? null, date: b.date ?? null, time: b.time ?? null, duration_min: b.durationMin ?? null,
        source: b.source, status: b.status, internal_note: b.internalNote || null,
      } });
      return out(error, { id: data });
    }
    case "aktion": {
      const p: Record<string, unknown> = {};
      if (b.employeeId) p.employee_id = b.employeeId;
      if (b.date) p.date = b.date;
      if (b.time) p.time = b.time;
      if (b.durationMin) p.duration_min = b.durationMin;
      if (b.reason) p.reason = b.reason;
      if (b.note !== undefined) p.note = b.note;
      const { error } = await supabase.rpc("appointment_action", { p_id: b.id, p_action: b.action, p });
      return out(error);
    }
    case "konflikte": {
      const { data, error } = await supabase.rpc("appointment_conflicts", {
        p_employee: b.employeeId, p_date: b.date, p_time: b.time, p_duration: b.durationMin, p_services: b.services,
        p_audience: b.audience, p_source: b.source, p_ignore: b.ignoreId ?? null,
      });
      return out(error, { conflicts: (data ?? []).map((c: { message: string }) => c.message) });
    }
    case "kunden-suche": {
      const { data, error } = await supabase.rpc("search_customers", { p_query: b.query || null, p_limit: 10, p_offset: 0 });
      return out(error, { customers: ((data ?? []) as Record<string, unknown>[]).filter((c) => !c.anonymized_at)
        .map((c) => ({ id: c.id, name: `${c.first_name} ${c.last_name}`, phone: c.phone_display })) });
    }
    case "kunde-anlegen": {
      const { data, error } = await supabase.from("customers").insert({
        first_name: b.firstName, last_name: b.lastName, phone_display: b.phone || null, email: b.email ? b.email.toLowerCase() : null,
        audience: b.audience ?? null, source: "verwaltung", legal_basis: "vertragsanbahnung",
      }).select("id").single();
      return out(error, { id: data?.id });
    }
    case "kunde-speichern": {
      const { error } = await supabase.from("customers").update({ first_name: b.firstName, last_name: b.lastName, phone_display: b.phone || null, email: b.email ? b.email.toLowerCase() : null })
        .eq("id", b.id).is("anonymized_at", null);
      return out(error);
    }
    case "kunde-notiz": return out((await supabase.from("customer_notes").insert({ customer_id: b.id, text: b.text })).error);
    case "marketing-widerruf":
      return out((await supabase.from("customers").update({ marketing_consent_at: null, marketing_consent_source: null, marketing_withdrawn_at: new Date().toISOString() }).eq("id", b.id)).error);
    case "zusammenfuehren": return out((await supabase.rpc("merge_customers", { p_keep: b.keepId, p_remove: b.removeId, p_reason: b.reason })).error);
    case "anonymisieren": return out((await supabase.rpc("anonymize_customer", { p_customer: b.id, p_reason: b.reason })).error);
    case "einstellungen": {
      // RLS: settings.manage + MFA; one row per location (all locations share these decisions)
      const { data, error } = await supabase.from("booking_settings")
        .update({ privacy_notice_version: b.privacyVersion || null, staff_may_decide_own: b.staffMayDecide, staff_may_cancel_own: b.staffMayCancel })
        .not("location_id", "is", null).select("location_id");
      if (!error && !data?.length) return apply(json(403, { ok: false, message: "Für diese Aktion fehlt die Berechtigung." }));
      return out(error);
    }
  }
}
