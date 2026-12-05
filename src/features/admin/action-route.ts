import "server-only";
import { revalidateTag } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import { authEnabled } from "@/features/auth/config";
import { requireApi } from "@/features/auth/guards";
import { forbiddenOrigin, json, sameOrigin } from "@/features/auth/http";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { loadAuthContext, type Access } from "@/features/auth/session";
import type { Permission } from "@/features/dashboard/permissions";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Shared model for the Step-11 administration endpoints (JSON POST):
 * same-origin → session + permission/MFA from the database → rate limit → Zod validation →
 * the write runs with the ACTING USER'S session (RLS, guard triggers, audit log) →
 * optional revalidation of public content caches. Never the secret key.
 */

export type ActionCtx = { supabase: SupabaseClient; userId: string; access: Access; request: NextRequest };
export type ActionResult = { error?: PostgrestError | null; data?: Record<string, unknown>; response?: Response; revalidate?: string[] };
export type ActionDef<T> = { schema: z.ZodType<T>; permissions?: Permission[]; mfa?: boolean; run: (body: T, ctx: ActionCtx) => Promise<ActionResult> };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const defineAction = <S extends z.ZodType<any>>(d: { schema: S; permissions?: Permission[]; mfa?: boolean; run: (body: z.infer<S>, ctx: ActionCtx) => Promise<ActionResult> }) => d as ActionDef<z.infer<S>>;

const BASE_CONSTRAINTS: Record<string, string> = {
  opening_hours_no_overlap: "Öffnungszeiten eines Tages dürfen sich nicht überschneiden.",
  opening_hours_order: "Die Schließzeit muss nach der Öffnungszeit liegen.",
  opening_exceptions_no_overlap: "Für diesen Zeitraum gibt es bereits eine Ausnahme.",
  opening_exceptions_dates: "Bitte einen gültigen Zeitraum (höchstens ein Jahr) wählen.",
  opening_exceptions_special_single_day: "Sonderöffnungszeiten gelten immer für einen einzelnen Tag.",
  booking_online_mode_requires_engine: "Online-Buchung ist technisch noch nicht freigegeben. Bitte „Nur Anfrage“ oder „Deaktiviert“ wählen.",
  booking_walk_in_texts: "Für den Hinweis „ohne Termin“ werden Titel und Buchungshinweis benötigt.",
  locations_slug_key: "Diese Kurzbezeichnung ist bereits vergeben.",
  service_prices_length_consistent: "Bei Preisen nach Haarlänge ist der „ab“-Preis immer der niedrigste Längenpreis.",
  services_name_unique: "Eine Leistung mit diesem Namen existiert bereits.",
  public_profile_consent: "Ohne dokumentierte Einwilligung kann ein Profil nicht veröffentlicht werden.",
  employee_public_profiles_slug_key: "Diese Profil-Adresse ist bereits vergeben.",
  payroll_single_admin: "Für den Einzelfreigabe-Modus ist eine Begründung (mind. 10 Zeichen) nötig.",
  privacy_notice_versions_scope_version_key: "Diese Versionsbezeichnung existiert bereits.",
  absence_sick_no_vacation: "Krankheit kann nicht vom Urlaub abgezogen werden.",
  media_assets_pkey: "Diese Bild-ID ist bereits vergeben.",
};

export function dbError(e: PostgrestError, extra: Record<string, string> = {}) {
  if (e.code === "42501") {
    const m = e.message.startsWith("NICHT_ERLAUBT") ? e.message.replace(/^[A-Z_]+:\s*/, "") : "Für diese Aktion fehlt die Berechtigung.";
    return json(403, { ok: false, message: m });
  }
  const all = { ...BASE_CONSTRAINTS, ...extra };
  const constraint = Object.keys(all).find((k) => e.message.includes(k));
  if (constraint) return json(400, { ok: false, message: all[constraint] });
  if (e.code === "P0001" || e.code === "22023" || e.code === "23514") {
    const message = e.message.replace(/^[A-Z_]+:\s*/, "");
    // plan conflicts carry the affected appointments as JSON in DETAIL
    let conflicts: unknown = undefined;
    if (e.message.startsWith("KONFLIKT") && e.details) {
      try { conflicts = JSON.parse(e.details); } catch { conflicts = undefined; }
    }
    return json(e.code === "P0001" ? 409 : 400, { ok: false, message, ...(conflicts ? { conflicts, code: "KONFLIKT" } : {}) });
  }
  if (e.code === "23505") return json(409, { ok: false, message: "Dieser Eintrag existiert bereits." });
  if (e.code === "23503") return json(400, { ok: false, message: "Ein ausgewählter Wert ist nicht (mehr) gültig." });
  return json(400, { ok: false, message: "Die Änderung konnte nicht gespeichert werden." });
}

export function actionRoute(opts: {
  bucket: string;
  limit?: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  actions: Record<string, ActionDef<any>>;
  constraints?: Record<string, string>;
}) {
  return async function POST(request: NextRequest, { params }: { params: Promise<{ aktion: string }> }) {
    if (!authEnabled()) return new NextResponse(null, { status: 404 });
    if (!sameOrigin(request)) return forbiddenOrigin();
    const { aktion } = await params;
    const def = Object.hasOwn(opts.actions, aktion) ? opts.actions[aktion] : undefined;
    if (!def) return json(404, { ok: false, message: "Unbekannte Aktion." });

    const { supabase, apply } = createRouteClient(request);
    const guard = requireApi(await loadAuthContext(supabase), { permissions: def.permissions ?? [], mfa: def.mfa });
    if (!guard.ok) return apply(guard.response);
    if (!(await withinRateLimit(opts.bucket, guard.userId, opts.limit ?? 300, 3600))) {
      return apply(json(429, { ok: false, message: "Zu viele Aktionen. Bitte später erneut versuchen." }));
    }
    const parsed = def.schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const message = issue?.message && !/^(Invalid|Expected|Too)/.test(issue.message) ? issue.message : "Bitte prüfen Sie die Angaben.";
      return apply(json(400, { ok: false, message }));
    }
    try {
      const r = await def.run(parsed.data, { supabase, userId: guard.userId, access: guard.access, request });
      if (r.response) return apply(r.response as NextResponse);
      if (r.error) return apply(dbError(r.error, opts.constraints));
      // expire: 0 → the next visit renders fresh (admins expect to see a publication immediately; low traffic)
      for (const tag of r.revalidate ?? []) revalidateTag(tag, { expire: 0 });
      return apply(json(200, { ok: true, ...(r.data ?? {}) }));
    } catch {
      return apply(json(500, { ok: false, message: "Die Aktion konnte nicht ausgeführt werden." }));
    }
  };
}

/** First error of several sequential writes (null = all succeeded). */
export const firstError = (...results: { error: PostgrestError | null }[]) => results.find((r) => r.error)?.error ?? null;
