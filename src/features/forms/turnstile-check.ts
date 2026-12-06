/**
 * Decision on a Cloudflare Turnstile `siteverify` response (SR1, Step 12). Pure function,
 * unit-tested in turnstile-check.test.mjs. Fail closed: anything unexpected is refused.
 *
 * Accepted only if:
 *  - success === true, and
 *  - the response's `hostname` is one of the expected hosts from TRUSTED configuration
 *    (NEXT_PUBLIC_SITE_URL host, plus the optional server-only TURNSTILE_ALLOWED_HOSTNAMES) —
 *    never from the request.
 *
 * Cloudflare's documented TEST secrets (1x…, 2x…, 3x…) always succeed for any token, so they are
 * accepted ONLY for local development: never on any Vercel deployment (production, preview or
 * development), and never when the configured site URL is a public (non-local) host. Locally they
 * are accepted with Cloudflare's generic test hostname so the local tests keep working.
 */
export type SiteverifyResponse = { success?: boolean; hostname?: string; "error-codes"?: string[] };
export type TurnstileConfig = {
  siteUrl?: string;
  allowedHostnames?: string;
  secret?: string;
  /** process.env.VERCEL ("1" on every Vercel build/runtime) */
  vercel?: string;
  /** process.env.VERCEL_ENV ("production" | "preview" | "development") */
  vercelEnv?: string;
};

const TEST_SECRET = /^[123]x0{20,}A{2}$/;
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const isTestSecret = (secret?: string) => !!secret && TEST_SECRET.test(secret);

export function expectedHosts(cfg: TurnstileConfig): string[] {
  const hosts = new Set<string>();
  try { if (cfg.siteUrl) hosts.add(new URL(cfg.siteUrl).hostname.toLowerCase()); } catch { /* invalid → none */ }
  for (const h of (cfg.allowedHostnames ?? "").split(",")) {
    const v = h.trim().toLowerCase();
    if (HOSTNAME.test(v) || v === "localhost") hosts.add(v);
  }
  return [...hosts];
}

/** Test secrets are tolerated only on a local machine whose configured hosts are all local. */
function testSecretAllowed(cfg: TurnstileConfig, expected: string[]): boolean {
  if (cfg.vercel === "1" || cfg.vercelEnv) return false;
  return expected.length > 0 && expected.every((h) => LOCAL_HOSTS.has(h));
}

export function acceptTurnstile(data: SiteverifyResponse | null | undefined, cfg: TurnstileConfig): { ok: boolean; reason: string } {
  if (!data || data.success !== true) return { ok: false, reason: "not-successful" };
  const expected = expectedHosts(cfg);
  if (isTestSecret(cfg.secret)) {
    return testSecretAllowed(cfg, expected)
      ? { ok: true, reason: "test-secret-local" }
      : { ok: false, reason: "test-secret-not-allowed" };
  }
  const host = typeof data.hostname === "string" ? data.hostname.toLowerCase() : "";
  if (!host) return { ok: false, reason: "hostname-missing" };
  if (expected.length === 0) return { ok: false, reason: "no-expected-hostname-configured" };
  return expected.includes(host) ? { ok: true, reason: "hostname-match" } : { ok: false, reason: "hostname-mismatch" };
}
