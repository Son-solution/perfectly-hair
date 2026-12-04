import "server-only";
import { requireServerEnv } from "@/lib/env.server";

/** Cloudflare Turnstile server-side verification (8 s timeout; any failure = not verified). */
export async function verifyTurnstile(token: string, ip: string): Promise<boolean> {
  const body = new URLSearchParams({ secret: requireServerEnv("TURNSTILE_SECRET_KEY"), response: token });
  if (ip !== "unknown") body.set("remoteip", ip);
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body, signal: AbortSignal.timeout(8000) });
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  } catch {
    return false;
  }
}
