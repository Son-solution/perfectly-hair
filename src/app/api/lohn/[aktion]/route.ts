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
 * Payroll preparation actions (JSON POST). Every action needs payroll.manage + MFA here AND in
 * the database (RPCs: separation of duties, no self-approval, immutable finalized records).
 * Amounts arrive as integer cents; nothing is calculated in the browser.
 */
const uuid = z.string().regex(/^[0-9a-f-]{36}$/);
const month = z.string().regex(/^\d{4}-\d{2}-01$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const reason = z.string().trim().min(5).max(500);
const note = z.string().trim().max(500).optional();

const SCHEMAS = {
  vorbereiten: z.object({ employeeId: uuid, month }),
  "monat-vorbereiten": z.object({ month }),
  ueberstunden: z.object({ id: uuid, minutes: z.number().int().min(0).max(12000) }),
  einreichen: z.object({ id: uuid }),
  freigeben: z.object({ id: uuid, note }),
  zurueck: z.object({ id: uuid, reason }),
  abschliessen: z.object({ id: uuid }),
  "mitarbeiter-freigeben": z.object({ id: uuid }),
  "neu-eroeffnen": z.object({ id: uuid, reason: z.string().trim().min(10).max(500) }),
  posten: z.object({
    employeeId: uuid, month, kind: z.enum(["leistungsbonus", "provision", "sonderzahlung", "sonstige_zulage", "korrektur_vorperiode", "vorschuss", "abzug", "sonstige_netto"]),
    amountCents: z.number().int().min(-10000000).max(10000000).refine((v) => v !== 0), reason, legalBasis: z.string().trim().max(500).optional(),
    visible: z.boolean().default(true), internalNote: z.string().trim().max(500).optional(), needsReview: z.boolean().optional(),
  }),
  "posten-freigeben": z.object({ id: uuid, note }),
  "posten-stornieren": z.object({ id: uuid, reason }),
  verguetung: z.object({
    employeeId: uuid, validFrom: date, payType: z.enum(["stundenlohn", "festgehalt"]),
    hourlyRateCents: z.number().int().min(0).max(100000).nullable(), monthlySalaryCents: z.number().int().min(0).max(5000000).nullable(),
    overtimeRateCents: z.number().int().min(0).max(100000).nullable(), contractMinutesMonth: z.number().int().min(0).max(18000).nullable(),
    reference: z.string().trim().max(200).optional(), note: z.string().trim().max(500).optional(),
  }),
  "provision-anlegen": z.object({ employeeId: uuid, validFrom: date, rateBp: z.number().int().min(1).max(10000), note: z.string().trim().max(500).optional() }),
  "provision-freigeben": z.object({ id: uuid }),
  einstellungen: z.object({ dualApproval: z.boolean(), singleAdminMode: z.boolean(), singleAdminReason: z.string().trim().max(500).nullable(), hourlyPayCredited: z.boolean() }),
  mindestlohn: z.object({ validFrom: date, hourlyCents: z.number().int().min(100).max(10000), sourceNote: z.string().trim().min(5).max(300) }),
} as const;
type Action = keyof typeof SCHEMAS;
const EXTRA: Partial<Record<Action, Permission[]>> = { "provision-freigeben": ["commission.manage"], einstellungen: ["roles.manage"] };

function dbError(e: PostgrestError) {
  if (e.code === "42501") return json(403, { ok: false, message: "Für diese Aktion fehlt die Berechtigung." });
  if (e.code === "23P01") return json(409, { ok: false, message: "Der Zeitraum überschneidet sich mit einer bestehenden Vereinbarung." });
  if (e.code === "23505") return json(409, { ok: false, message: "Für diesen Monat existiert bereits eine Lohnvorbereitung." });
  if (e.code === "23514") return json(400, { ok: false, message: "Die Angaben sind nicht zulässig (Vorzeichen, Pflichtangaben oder Begründung prüfen)." });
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
  const guard = requireApi(await loadAuthContext(supabase), { permissions: ["payroll.manage", ...(EXTRA[action] ?? [])], mfa: true });
  if (!guard.ok) return apply(guard.response);
  if (!(await withinRateLimit("lohn_actor", guard.userId, 300, 3600))) return apply(json(429, { ok: false, message: "Zu viele Aktionen. Bitte später erneut versuchen." }));
  const parsed = SCHEMAS[action].safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apply(json(400, { ok: false, message: "Bitte prüfen Sie die Angaben." }));
  // validated by the schema of this action
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const b = parsed.data as any;
  const out = (error: PostgrestError | null, extra: Record<string, unknown> = {}) => apply(error ? dbError(error) : json(200, { ok: true, ...extra }));

  switch (action) {
    case "vorbereiten": { const { data, error } = await supabase.rpc("prepare_payroll", { p_employee: b.employeeId, p_month: b.month }); return out(error, { id: data }); }
    case "monat-vorbereiten": { const { data, error } = await supabase.rpc("prepare_payroll_month", { p_month: b.month }); return out(error, { result: data }); }
    case "ueberstunden": return out((await supabase.rpc("set_payroll_overtime", { p_id: b.id, p_minutes: b.minutes })).error);
    case "einreichen": return out((await supabase.rpc("submit_payroll", { p_id: b.id })).error);
    case "freigeben": { const { data, error } = await supabase.rpc("approve_payroll", { p_id: b.id, p_note: b.note ?? null }); return out(error, { status: data }); }
    case "zurueck": return out((await supabase.rpc("return_payroll_to_draft", { p_id: b.id, p_reason: b.reason })).error);
    case "abschliessen": return out((await supabase.rpc("finalize_payroll", { p_id: b.id })).error);
    case "mitarbeiter-freigeben": return out((await supabase.rpc("release_payroll", { p_id: b.id })).error);
    case "neu-eroeffnen": { const { data, error } = await supabase.rpc("reopen_payroll", { p_id: b.id, p_reason: b.reason }); return out(error, { id: data }); }
    case "posten": {
      const { data, error } = await supabase.rpc("add_payroll_item", { p: {
        employee_id: b.employeeId, month: b.month, kind: b.kind, amount_cents: b.amountCents, reason: b.reason, legal_basis: b.legalBasis ?? null,
        visible: b.visible, internal_note: b.internalNote ?? null, needs_review: b.needsReview ?? false,
      } });
      return out(error, { id: data });
    }
    case "posten-freigeben": return out((await supabase.rpc("approve_payroll_item", { p_id: b.id, p_note: b.note ?? null })).error);
    case "posten-stornieren": return out((await supabase.rpc("void_payroll_item", { p_id: b.id, p_reason: b.reason })).error);
    case "verguetung": {
      // a new version ends the previous open one the day before (history stays)
      const { data: open } = await supabase.from("employee_compensation").select("id, valid_from").eq("employee_id", b.employeeId).is("valid_to", null).maybeSingle();
      if (open && (open.valid_from as string) >= b.validFrom) return apply(json(409, { ok: false, message: "Die neue Vereinbarung muss nach der aktuellen beginnen." }));
      if (open) {
        const end = new Date(`${b.validFrom}T12:00:00Z`); end.setUTCDate(end.getUTCDate() - 1);
        const { error: endErr } = await supabase.from("employee_compensation").update({ valid_to: end.toISOString().slice(0, 10) }).eq("id", open.id);
        if (endErr) return out(endErr);
      }
      const { error } = await supabase.from("employee_compensation").insert({
        employee_id: b.employeeId, valid_from: b.validFrom, pay_type: b.payType,
        hourly_rate_cents: b.payType === "stundenlohn" ? b.hourlyRateCents : null, monthly_salary_cents: b.payType === "festgehalt" ? b.monthlySalaryCents : null,
        overtime_rate_cents: b.overtimeRateCents, contract_seconds_month: b.contractMinutesMonth === null ? null : b.contractMinutesMonth * 60,
        agreement_reference: b.reference || null, note: b.note || null,
      });
      return out(error);
    }
    case "provision-anlegen": return out((await supabase.from("commission_agreements").insert({ employee_id: b.employeeId, valid_from: b.validFrom, rate_bp: b.rateBp, note: b.note || null })).error);
    case "provision-freigeben": return out((await supabase.rpc("approve_commission_agreement", { p_id: b.id })).error);
    case "einstellungen": {
      const { data, error } = await supabase.from("payroll_settings").update({
        dual_approval_required: b.dualApproval, single_admin_mode: b.singleAdminMode, hourly_pay_credited: b.hourlyPayCredited,
        single_admin_reason: b.singleAdminMode ? b.singleAdminReason : null,
        single_admin_enabled_by: b.singleAdminMode ? guard.userId : null, single_admin_enabled_at: b.singleAdminMode ? new Date().toISOString() : null,
      }).eq("id", true).select("id");
      if (!error && !data?.length) return apply(json(403, { ok: false, message: "Nur der Inhaber (Super-Admin) ändert die Freigaberegeln." }));
      return out(error);
    }
    case "mindestlohn": return out((await supabase.from("minimum_wage_rates").upsert({ valid_from: b.validFrom, hourly_cents: b.hourlyCents, source_note: b.sourceNote })).error);
  }
}
