import { NextResponse, type NextRequest } from "next/server";
import { authEnabled } from "@/features/auth/config";
import { forbiddenOrigin, json, sameOrigin } from "@/features/auth/http";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { loadAuthContext } from "@/features/auth/session";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Starts TOTP enrolment for the signed-in user and returns QR code + secret ONCE.
 * - stale unverified factors are removed first
 * - a second (backup) factor can only be added from an MFA-verified session (aal2);
 *   Supabase Auth enforces the same rule
 */
export async function POST(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const { supabase, apply } = createRouteClient(request);
  const ctx = await loadAuthContext(supabase);
  if (!ctx.enabled || !ctx.userId) return apply(json(401, { ok: false, message: "Bitte melden Sie sich an." }));
  if (!ctx.access) return apply(json(403, { ok: false, message: "Für dieses Konto besteht kein Zugang." }));
  if (!(await withinRateLimit("mfa_enroll_user", ctx.userId, 10, 3600))) {
    return apply(json(429, { ok: false, message: "Zu viele Versuche. Bitte später erneut versuchen." }));
  }

  const { data: factors, error: listError } = await supabase.auth.mfa.listFactors();
  if (listError) return apply(json(502, { ok: false, message: "Die Einrichtung ist gerade nicht möglich." }));
  const verified = factors.totp.filter((f) => f.status === "verified");
  if (verified.length > 0 && ctx.access.aal !== "aal2") {
    return apply(json(409, { ok: false, message: "Bitte bestätigen Sie zuerst Ihren vorhandenen Authenticator." }));
  }
  for (const f of factors.all.filter((x) => x.status === "unverified")) {
    await supabase.auth.mfa.unenroll({ factorId: f.id });
  }

  const label = verified.length === 0 ? "Authenticator" : `Authenticator ${verified.length + 1}`;
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: label, issuer: "Perfectly Hair" });
  if (error || !data) return apply(json(502, { ok: false, message: "Die Einrichtung ist gerade nicht möglich." }));

  return apply(json(200, { ok: true, factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret, uri: data.totp.uri }));
}
