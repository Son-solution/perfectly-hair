import "server-only";
import { createClient } from "@supabase/supabase-js";
import { getSupabasePublicEnv } from "@/lib/env";
import { requireServerEnv } from "@/lib/env.server";

/**
 * Secret-key client. NEVER used to read or write data on behalf of a user.
 * In the database `service_role` has no table grants at all; it may only execute
 * public.auth_rate_limit_hit. Allowed uses (docs/PHASE_5B_ARCHITECTURE.md §1.3, §18):
 *  - Auth Admin API (invite, ban/unban, delete unconfirmed invitee, MFA factor reset) — only
 *    AFTER the acting user's permission + MFA were verified with their own session
 *  - pre-authentication rate limiting (login, password reset)
 */
export function createSupabaseAdminClient() {
  const { url } = getSupabasePublicEnv();
  return createClient(url, requireServerEnv("SUPABASE_SECRET_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
