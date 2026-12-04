import "server-only";
import { createClient } from "@supabase/supabase-js";
import { getSupabasePublicEnv } from "@/lib/env";

/**
 * Anonymous client (publishable key, no cookies, no session). Used on the server for public
 * data (published vacancies, form state) and for the CV upload into the slot that the
 * database reserved for exactly this submission. It has only the rights of `anon`.
 */
export function createSupabasePublicClient() {
  const { url, key } = getSupabasePublicEnv();
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
}
