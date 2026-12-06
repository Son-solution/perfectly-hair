import "server-only";
import { siteUrl } from "@/lib/env";
import { requireServerEnv } from "@/lib/env.server";
import { acceptTurnstile, type SiteverifyResponse } from "./turnstile-check";

/**
 * Cloudflare Turnstile server-side verification (8 s timeout; any failure = not verified).
 * SR1: the token is accepted only when Cloudflare confirms success AND the hostname the widget
 * was solved on is the production host from trusted configuration (NEXT_PUBLIC_SITE_URL, plus
 * the optional server-only TURNSTILE_ALLOWED_HOSTNAMES, e.g. "www.perfectly-hair.de").
 * Cloudflare test secrets are refused on every Vercel deployment (see turnstile-check.ts).
 */
export async function verifyTurnstile(token: string, ip: string): Promise<boolean> {
  const secret = requireServerEnv("TURNSTILE_SECRET_KEY");
  const body = new URLSearchParams({ secret, response: token });
  if (ip !== "unknown") body.set("remoteip", ip);
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body, signal: AbortSignal.timeout(8000) });
    const data = (await res.json()) as SiteverifyResponse;
    return acceptTurnstile(data, {
      siteUrl,
      allowedHostnames: process.env.TURNSTILE_ALLOWED_HOSTNAMES,
      secret,
      vercel: process.env.VERCEL,
      vercelEnv: process.env.VERCEL_ENV,
    }).ok;
  } catch {
    return false;
  }
}
