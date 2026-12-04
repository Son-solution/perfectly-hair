import "server-only";
import { createHmac } from "node:crypto";
import { requireServerEnv } from "@/lib/env.server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Rate limit for endpoints that run BEFORE a user is known (login, password reset, invite
 * link) and as an extra brake on authenticated auth actions.
 *
 * Counters live in Postgres (works across serverless instances). Keys are HMAC-SHA256 of
 * `bucket|value` with the server secret — no e-mail address or IP is stored in clear text.
 * The RPC is the ONLY thing the secret key may execute in the database (no table grants).
 * Fails closed: if the limiter is unavailable, the action is refused.
 */
export async function withinRateLimit(bucket: string, value: string, max: number, windowSeconds: number): Promise<boolean> {
  const key = createHmac("sha256", requireServerEnv("SUPABASE_SECRET_KEY")).update(`${bucket}|${value.toLowerCase()}`).digest("hex");
  const { data, error } = await createSupabaseAdminClient().rpc("auth_rate_limit_hit", {
    p_bucket: bucket,
    p_key_hash: key,
    p_max: max,
    p_window_seconds: windowSeconds,
  });
  if (error) {
    console.error("[auth] rate limiter unavailable:", error.code ?? error.message);
    return false;
  }
  return data === true;
}

/** Check several limits; all of them are counted, the request passes only if all allow it. */
export async function allWithinRateLimits(checks: [bucket: string, value: string, max: number, windowSeconds: number][]) {
  const results = await Promise.all(checks.map((c) => withinRateLimit(...c)));
  return results.every(Boolean);
}
