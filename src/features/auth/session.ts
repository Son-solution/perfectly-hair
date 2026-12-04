import "server-only";
import { connection } from "next/server";
import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Permission } from "@/features/dashboard/permissions";
import { authEnabled } from "./config";
import type { AppRole } from "./redirect";

/** What the database says about the signed-in user (public.my_access). */
export type Access = {
  userId: string;
  role: AppRole;
  employeeId: string | null;
  displayName: string | null;
  aal: "aal1" | "aal2";
  mfaRequired: boolean;
  permissions: Permission[];
};

export type AuthContext =
  | { enabled: false }
  | { enabled: true; userId: string | null; email: string | null; access: Access | null };

function parseAccess(raw: unknown): Access | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.user_id !== "string" || (r.role !== "super_admin" && r.role !== "admin" && r.role !== "staff")) return null;
  return {
    userId: r.user_id,
    role: r.role,
    employeeId: typeof r.employee_id === "string" ? r.employee_id : null,
    displayName: typeof r.display_name === "string" ? r.display_name : null,
    aal: r.aal === "aal2" ? "aal2" : "aal1",
    mfaRequired: r.mfa_required === true,
    permissions: Array.isArray(r.permissions) ? (r.permissions.filter((p) => typeof p === "string") as Permission[]) : [],
  };
}

/**
 * Verifies the session and loads the access summary.
 *  - getClaims() verifies the JWT (signature + expiry) — never trust an unverified cookie
 *  - my_access() runs in Postgres with that JWT: no profile, or a deactivated profile, gives
 *    null. This is checked on EVERY request, so suspension takes effect immediately even
 *    while an already-issued access token is still unexpired.
 */
export async function loadAuthContext(supabase: SupabaseClient): Promise<AuthContext> {
  if (!authEnabled()) return { enabled: false };
  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  if (claimsError || !claims?.sub) return { enabled: true, userId: null, email: null, access: null };

  const { data, error } = await supabase.rpc("my_access");
  return {
    enabled: true,
    userId: claims.sub,
    email: typeof claims.email === "string" ? claims.email : null,
    access: error ? null : parseAccess(data),
  };
}

/**
 * Per-render memoised context for Server Components (pages, layouts).
 * `connection()` excludes every auth decision from prerendering and runtime prefetching
 * (Cache Components + partialPrefetching): session checks — including the token-expiry check
 * inside supabase-js that reads the current time — only ever run for a real request.
 */
export const getAuthContext = cache(async (): Promise<AuthContext> => {
  if (!authEnabled()) return { enabled: false };
  await connection();
  return loadAuthContext(await createSupabaseServerClient());
});
