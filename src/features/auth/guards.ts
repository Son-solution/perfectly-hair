import "server-only";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import type { Permission } from "@/features/dashboard/permissions";
import { isAdminRole } from "./redirect";
import { getAuthContext, type Access, type AuthContext } from "./session";

/* ------------------------------------------------------------------ pages / layouts */

export type AreaGuard = { mode: "preview" } | { mode: "auth"; access: Access; email: string | null };

/**
 * Server-side gate for /admin and /staff (called inside a <Suspense> boundary of the layout).
 * Without Supabase (local preview, protected client demo) the existing preview behaviour
 * stays. Otherwise:
 *  - no session                 → /anmelden
 *  - no / deactivated profile   → /anmelden?hinweis=kein-zugang (that page never redirects back → no loop)
 *  - MFA required, not aal2     → /anmelden/mfa
 *  - wrong area                 → the account's own area
 */
export async function requireArea(area: "admin" | "staff"): Promise<AreaGuard> {
  const ctx = await getAuthContext();
  if (!ctx.enabled) return { mode: "preview" };
  if (!ctx.userId) redirect(`/anmelden?weiter=/${area}`);
  const a = ctx.access;
  if (!a) redirect("/anmelden?hinweis=kein-zugang");
  if (a.mfaRequired && a.aal !== "aal2") redirect(`/anmelden/mfa?weiter=/${area}`);
  if (area === "admin" && !isAdminRole(a.role)) redirect(a.employeeId ? "/staff" : "/anmelden?hinweis=kein-zugang");
  if (area === "staff" && !a.employeeId) redirect(isAdminRole(a.role) ? "/admin" : "/anmelden?hinweis=kein-zugang");
  return { mode: "auth", access: a, email: ctx.email };
}

/* ------------------------------------------------------------------ route handlers */

export type ApiDenied = { ok: false; response: NextResponse };
export type ApiAllowed = { ok: true; access: Access; userId: string };

const deny = (status: number, message: string, code?: string): ApiDenied => ({
  ok: false,
  response: NextResponse.json({ ok: false, message, ...(code ? { code } : {}) }, { status, headers: { "Cache-Control": "no-store" } }),
});

/**
 * Authorization for every protected Route Handler. MFA is enforced for administrators and
 * sensitive grants (my_access.mfa_required) and additionally whenever `mfa: true`.
 * Permissions come from the database (role defaults + overrides, MFA-aware).
 */
export function requireApi(ctx: AuthContext, opts: { permissions?: Permission[]; mfa?: boolean } = {}): ApiDenied | ApiAllowed {
  if (!ctx.enabled) return deny(503, "Die Anmeldung ist derzeit nicht verfügbar.");
  if (!ctx.userId || !ctx.access) return deny(401, "Bitte melden Sie sich an.");
  const a = ctx.access;
  if ((opts.mfa || a.mfaRequired) && a.aal !== "aal2") return deny(403, "Bitte bestätigen Sie zuerst Ihre Anmeldung mit dem zweiten Faktor.", "MFA_REQUIRED");
  for (const p of opts.permissions ?? []) {
    if (!a.permissions.includes(p)) return deny(403, "Für diese Aktion fehlt die Berechtigung.", "FORBIDDEN");
  }
  return { ok: true, access: a, userId: ctx.userId };
}

export const requirePermission = (ctx: AuthContext, ...permissions: Permission[]) => requireApi(ctx, { permissions });
export const requireMfa = (ctx: AuthContext, ...permissions: Permission[]) => requireApi(ctx, { permissions, mfa: true });
