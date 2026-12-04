import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authEnabled } from "@/features/auth/config";
import { requireMfa } from "@/features/auth/guards";
import { forbiddenOrigin, json, sameOrigin } from "@/features/auth/http";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { loadAuthContext } from "@/features/auth/session";
import { siteUrl } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Account lifecycle for administrators (JSON, POST only):
 *   einladen | sperren | entsperren | mfa-zuruecksetzen | einladung-zurueckziehen
 *
 * Every action:
 *  1. same-origin check, rate limit per acting user
 *  2. permission + MFA from the database (requireMfa)
 *  3. the database part runs with the ACTING USER'S session → RLS, guard triggers and the
 *     audit log apply (e.g. admins cannot suspend admins, nobody can suspend themselves)
 *  4. only then the Auth Admin API (secret key, server only)
 *  5. partial failures are compensated or reported and audited
 */

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const inviteSchema = z.object({
  email: z.email().max(254).transform((v) => v.trim().toLowerCase()),
  role: z.enum(["staff", "admin", "super_admin"]),
  employeeId: uuid.optional(),
  firstName: z.string().trim().min(1).max(60).optional(),
  lastName: z.string().trim().min(1).max(60).optional(),
});
const targetSchema = z.object({ userId: uuid });
const suspendSchema = z.object({ userId: uuid, reason: z.string().trim().min(3).max(300) });

/**
 * Test-only link delivery: returns the invitation token instead of sending an e-mail, so the
 * end-to-end test needs no mailbox. Active ONLY when explicitly enabled, never on Vercel and
 * only for a localhost site URL.
 */
const testLinkDelivery = () =>
  process.env.AUTH_TEST_LINK_DELIVERY === "1" && !process.env.VERCEL && siteUrl.startsWith("http://localhost");

const fail = (status: number, message: string, code?: string) => json(status, { ok: false, message, ...(code ? { code } : {}) });

export async function POST(request: NextRequest, { params }: { params: Promise<{ aktion: string }> }) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const { aktion } = await params;
  const body: unknown = await request.json().catch(() => null);
  const { supabase, apply } = createRouteClient(request);
  const ctx = await loadAuthContext(supabase);

  const audit = (action: string, target: string | null, detail: Record<string, unknown> = {}) =>
    supabase.rpc("audit_account_event", { p_action: action, p_target: target, p_detail: detail });

  // ---------------------------------------------------------------- einladen
  if (aktion === "einladen") {
    const parsed = inviteSchema.safeParse(body);
    if (!parsed.success) return apply(fail(400, "Bitte prüfen Sie die Angaben."));
    const { email, role } = parsed.data;
    const guard = requireMfa(ctx, ...(role === "staff" ? ["employees.manage" as const] : ["employees.manage" as const, "roles.manage" as const]));
    if (!guard.ok) return apply(guard.response);
    if (!(await withinRateLimit("accounts_actor", guard.userId, 60, 3600))) return apply(fail(429, "Zu viele Aktionen. Bitte später erneut versuchen."));

    // employee record (existing, or created now with the admin's session)
    let employeeId = parsed.data.employeeId ?? null;
    if (!employeeId && parsed.data.firstName && parsed.data.lastName) {
      const { data: emp, error: empError } = await supabase
        .from("employees")
        .insert({ first_name: parsed.data.firstName, last_name: parsed.data.lastName, email })
        .select("id")
        .single();
      if (empError || !emp) return apply(fail(empError?.code === "23505" ? 409 : 400, empError?.code === "23505" ? "Diese E-Mail-Adresse ist bereits einem Mitarbeiter zugeordnet." : "Der Mitarbeiter konnte nicht angelegt werden."));
      employeeId = emp.id as string;
    }
    if (role === "staff" && !employeeId) return apply(fail(400, "Für Mitarbeiterkonten bitte Vor- und Nachname angeben."));

    // expired, never-used invitations no longer block a new one
    const now = new Date().toISOString();
    await supabase.from("account_invitations").update({ revoked_at: now })
      .eq("email", email).is("accepted_at", null).is("revoked_at", null).lt("expires_at", now);

    const { data: inv, error: invError } = await supabase
      .from("account_invitations")
      .insert({ email, role, employee_id: employeeId })
      .select("id")
      .single();
    if (invError || !inv) {
      if (invError?.code === "23505") return apply(fail(409, "Für diese E-Mail-Adresse besteht bereits eine offene Einladung oder ein Zugang."));
      if (invError?.code === "42501") return apply(fail(403, "Für diese Einladung fehlt die Berechtigung."));
      return apply(fail(400, "Die Einladung konnte nicht angelegt werden."));
    }

    const admin = createSupabaseAdminClient();
    const redirectTo = `${siteUrl}/auth/confirm?next=/anmelden/passwort`;
    let userId: string | null = null;
    let testLink: { token_hash: string; type: "invite" } | null = null;
    let adminError: { status?: number; code?: string } | null = null;
    if (testLinkDelivery()) {
      const { data, error } = await admin.auth.admin.generateLink({ type: "invite", email, options: { redirectTo } });
      userId = data?.user?.id ?? null;
      if (data?.properties?.hashed_token) testLink = { token_hash: data.properties.hashed_token, type: "invite" };
      adminError = error;
    } else {
      const { data, error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo });
      userId = data?.user?.id ?? null;
      adminError = error;
    }

    if (adminError || !userId) {
      // compensate: the invitation must not stay open without an account
      await supabase.from("account_invitations").update({ revoked_at: new Date().toISOString() }).eq("id", inv.id);
      await audit("invite_failed", null, { invitation: inv.id, reason: adminError?.code ?? "unknown" });
      if (adminError?.code === "email_exists" || adminError?.status === 422) return apply(fail(409, "Für diese E-Mail-Adresse existiert bereits ein Konto."));
      return apply(fail(502, "Die Einladung konnte nicht versendet werden. Bitte später erneut versuchen."));
    }

    // the database trigger must have linked the profile; otherwise undo the auth user
    const { data: profile } = await supabase.from("profiles").select("id").eq("id", userId).maybeSingle();
    if (!profile) {
      await admin.auth.admin.deleteUser(userId);
      await supabase.from("account_invitations").update({ revoked_at: new Date().toISOString() }).eq("id", inv.id);
      await audit("invite_failed", null, { invitation: inv.id, reason: "profile_not_linked" });
      return apply(fail(500, "Die Einladung konnte nicht abgeschlossen werden."));
    }

    await audit("invite_sent", userId, { invitation: inv.id, role });
    return apply(json(201, { ok: true, userId, employeeId, ...(testLink ? { testLink } : {}) }));
  }

  // ---------------------------------------------------------------- sperren / entsperren
  if (aktion === "sperren" || aktion === "entsperren") {
    const suspend = aktion === "sperren";
    const parsed = (suspend ? suspendSchema : targetSchema).safeParse(body);
    if (!parsed.success) return apply(fail(400, suspend ? "Bitte eine Begründung (mind. 3 Zeichen) angeben." : "Ungültige Anfrage."));
    const guard = requireMfa(ctx, "employees.manage");
    if (!guard.ok) return apply(guard.response);
    if (!(await withinRateLimit("accounts_actor", guard.userId, 60, 3600))) return apply(fail(429, "Zu viele Aktionen. Bitte später erneut versuchen."));
    const { userId } = parsed.data;
    if (userId === guard.userId) return apply(fail(400, "Das eigene Konto kann nicht gesperrt werden."));

    const patch = suspend
      ? { is_active: false, deactivated_reason: (parsed.data as z.infer<typeof suspendSchema>).reason }
      : { is_active: true };
    const { data: row, error } = await supabase.from("profiles").update(patch).eq("id", userId).select("id").maybeSingle();
    if (error?.code === "42501") return apply(fail(403, "Für dieses Konto fehlt die Berechtigung."));
    if (error?.code === "P0001") return apply(fail(409, "Der letzte Super-Admin kann nicht gesperrt werden."));
    if (error || !row) return apply(fail(404, "Konto nicht gefunden."));

    // database access is already blocked/unblocked; now the sign-in itself
    const { error: banError } = await createSupabaseAdminClient().auth.admin.updateUserById(userId, {
      ban_duration: suspend ? "876000h" : "none",
    });
    if (banError) {
      await audit(suspend ? "ban_failed" : "unban_failed", userId, { reason: banError.code ?? "unknown" });
      return apply(json(200, {
        ok: true,
        warning: suspend
          ? "Der Zugang ist gesperrt. Die Anmeldesperre bei Supabase konnte nicht gesetzt werden – bitte erneut versuchen."
          : "Das Konto ist freigegeben, die Anmeldesperre konnte aber nicht aufgehoben werden – bitte erneut versuchen.",
      }));
    }
    await audit(suspend ? "account_suspended" : "account_reactivated", userId);
    return apply(json(200, { ok: true }));
  }

  // ---------------------------------------------------------------- mfa-zuruecksetzen
  if (aktion === "mfa-zuruecksetzen") {
    const parsed = targetSchema.safeParse(body);
    if (!parsed.success) return apply(fail(400, "Ungültige Anfrage."));
    const guard = requireMfa(ctx, "roles.manage");
    if (!guard.ok) return apply(guard.response);
    const { userId } = parsed.data;
    if (userId === guard.userId) return apply(fail(400, "Den eigenen zweiten Faktor bitte über eine zweite Person zurücksetzen lassen."));

    // database re-checks roles.manage + MFA and revokes all sessions of the target
    const { error: dbError } = await supabase.rpc("admin_revoke_sessions", { p_user: userId });
    if (dbError) return apply(fail(dbError.code === "42501" ? 403 : 400, "Für diese Aktion fehlt die Berechtigung."));

    const admin = createSupabaseAdminClient();
    const { data: factors, error: listError } = await admin.auth.admin.mfa.listFactors({ userId });
    if (listError) return apply(fail(502, "Die Faktoren konnten nicht geladen werden."));
    for (const f of factors?.factors ?? []) await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId });
    await audit("mfa_reset", userId, { factors: factors?.factors?.length ?? 0 });
    return apply(json(200, { ok: true }));
  }

  // ---------------------------------------------------------------- einladung-zurueckziehen
  if (aktion === "einladung-zurueckziehen") {
    const parsed = targetSchema.safeParse(body);
    if (!parsed.success) return apply(fail(400, "Ungültige Anfrage."));
    const guard = requireMfa(ctx, "employees.manage");
    if (!guard.ok) return apply(guard.response);
    const { userId } = parsed.data;
    if (userId === guard.userId) return apply(fail(400, "Ungültige Anfrage."));

    const { data: target } = await supabase.from("profiles").select("id, role").eq("id", userId).maybeSingle();
    if (!target) return apply(fail(404, "Konto nicht gefunden."));
    if (target.role !== "staff" && !guard.access.permissions.includes("roles.manage")) return apply(fail(403, "Für dieses Konto fehlt die Berechtigung."));

    const admin = createSupabaseAdminClient();
    const { data: authUser } = await admin.auth.admin.getUserById(userId);
    if (!authUser?.user) return apply(fail(404, "Konto nicht gefunden."));
    if (authUser.user.last_sign_in_at || authUser.user.email_confirmed_at) {
      return apply(fail(409, "Die Einladung wurde bereits angenommen. Bitte das Konto stattdessen sperren."));
    }
    await audit("invite_withdrawn", userId, { role: target.role });
    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error) return apply(fail(502, "Die Einladung konnte nicht zurückgezogen werden."));
    return apply(json(200, { ok: true }));
  }

  return apply(fail(404, "Unbekannte Aktion."));
}
