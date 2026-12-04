import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { demoMode } from "@/features/demo/config";
import { clientIp, json, sameOrigin } from "@/features/auth/http";
import { allWithinRateLimits } from "@/features/auth/rate-limit";
import { isSupabaseConfigured } from "@/lib/env";
import { hasServerEnv, requireServerEnv } from "@/lib/env.server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Public appointment REQUEST ("Termin anfragen & Rückruf erhalten"). Creates a request, never a
 * confirmed appointment. Order of checks:
 *   same origin → honeypot → rate limit (IP + phone) → Cloudflare Turnstile → database RPC.
 * The RPC (secret key only) re-checks every booking rule with server time: booking enabled,
 * area, date window, opening hours, closing-time buffer, walk-in rule, service offered,
 * duplicate submissions. Without TURNSTILE_SECRET_KEY the endpoint stays disabled.
 */
const PRIVACY_NOTICE_VERSION = "2026-12"; // version of the Datenschutzhinweise shown with the form

const schema = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  phone: z.string().trim().regex(/^[+0-9 ()/-]{6,20}$/),
  email: z.union([z.literal(""), z.email().max(254)]),
  category: z.enum(["herren", "damen", "kinder"]),
  serviceId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^\d{2}:\d{2}$/),
  altTime: z.union([z.literal(""), z.string().regex(/^\d{2}:\d{2}$/)]),
  message: z.string().trim().max(500),
  consent: z.literal(true),
  marketing: z.boolean().optional(),
  turnstileToken: z.string().min(1).max(4096),
  website: z.string().max(200).optional(),
});

const MESSAGES: Record<string, string> = {
  BOOKINGS_DISABLED: "Online-Anfragen sind derzeit deaktiviert. Bitte rufen Sie uns an.",
  AUDIENCE_DISABLED: "Für diesen Bereich nehmen wir derzeit keine Online-Anfragen an. Bitte rufen Sie uns an.",
  DATE_IN_PAST: "Das Datum liegt in der Vergangenheit.",
  DATE_TOO_SOON: "Für diesen Tag ist eine Anfrage leider zu kurzfristig.",
  DATE_TOO_FAR: "Bitte wählen Sie ein Datum innerhalb der nächsten 90 Tage.",
  CLOSED: "An diesem Tag ist der Salon geschlossen.",
  WALK_IN_ONLY: "An diesem Tag vergeben wir für diesen Bereich keine Termine – kommen Sie gern ohne Anmeldung vorbei.",
  TIME_IN_PAST: "Diese Uhrzeit liegt heute bereits in der Vergangenheit.",
  OUTSIDE_HOURS: "Diese Uhrzeit liegt außerhalb der Öffnungszeiten.",
  ALT_TIME: "Die Alternativzeit liegt außerhalb der Öffnungszeiten.",
  UNKNOWN_LOCATION: "Online-Anfragen sind derzeit nicht verfügbar.",
};
const unavailable = () => json(503, { ok: false, message: "Online-Anfragen sind derzeit nicht verfügbar. Bitte rufen Sie uns an." });

async function verifyTurnstile(token: string, ip: string): Promise<boolean> {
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

export async function POST(request: NextRequest) {
  if (demoMode) return new NextResponse(null, { status: 404 });
  if (!isSupabaseConfigured() || !hasServerEnv("TURNSTILE_SECRET_KEY") || !hasServerEnv("SUPABASE_SECRET_KEY")) return unavailable();
  if (!sameOrigin(request)) return json(403, { ok: false, message: "Ungültige Anfrage." });

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json(400, { ok: false, message: "Bitte prüfen Sie Ihre Angaben." });
  const d = parsed.data;
  // honeypot filled → behave like success, store nothing
  if (d.website) return json(200, { ok: true });

  const ip = clientIp(request);
  const phoneKey = d.phone.replace(/\D/g, "");
  if (!(await allWithinRateLimits([["request_ip", ip, 5, 3600], ["request_phone", phoneKey, 3, 3600]]))) {
    return json(429, { ok: false, message: "Zu viele Anfragen. Bitte versuchen Sie es später erneut oder rufen Sie uns an." });
  }
  if (!(await verifyTurnstile(d.turnstileToken, ip))) {
    return json(400, { ok: false, message: "Die Sicherheitsprüfung ist fehlgeschlagen. Bitte versuchen Sie es erneut." });
  }

  const { data, error } = await createSupabaseAdminClient().rpc("submit_appointment_request", {
    p: {
      first_name: d.firstName, last_name: d.lastName, phone: d.phone, email: d.email || null, audience: d.category,
      service_id: d.serviceId, date: d.date, time: d.time, alt_time: d.altTime || null, message: d.message || null,
      privacy_version: PRIVACY_NOTICE_VERSION, marketing: d.marketing === true,
    },
  });
  if (error) {
    const code = error.message.match(/^ANFRAGE_([A-Z_]+)/)?.[1];
    if (code) return json(409, { ok: false, message: MESSAGES[code] ?? "Ihre Anfrage konnte nicht angenommen werden." });
    if (error.code === "P0001") return json(409, { ok: false, message: error.message.replace(/^[A-Z_]+:\s*/, "") });
    console.error("[anfrage] rpc failed:", error.code);
    return unavailable();
  }
  const result = data as { status: string; reference: string };
  return json(200, { ok: true, reference: result.reference, duplicate: result.status === "duplicate" });
}
