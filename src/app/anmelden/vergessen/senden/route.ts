import { NextResponse, type NextRequest } from "next/server";
import { authEnabled } from "@/features/auth/config";
import { EMAIL_RE, clientIp, forbiddenOrigin, redirectTo, sameOrigin, slowDown } from "@/features/auth/http";
import { allWithinRateLimits } from "@/features/auth/rate-limit";
import { createRouteClient } from "@/lib/supabase/route";
import { siteUrl } from "@/lib/env";

/**
 * Password reset request. Always answers with the same neutral message, whether or not an
 * account exists (no account enumeration). Rate limited per IP and per e-mail.
 */
export async function POST(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const form = await request.formData().catch(() => null);
  const email = String(form?.get("email") ?? "").trim().toLowerCase();
  const { supabase, apply } = createRouteClient(request);

  if (!EMAIL_RE.test(email)) return apply(redirectTo(request, "/anmelden/vergessen", { fehler: "ungueltig" }));

  const allowed = await allWithinRateLimits([
    ["reset_ip", clientIp(request), 10, 3600],
    ["reset_email", email, 3, 3600],
  ]);
  if (allowed) {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${siteUrl}/auth/confirm?next=/anmelden/passwort`,
    });
    if (error) console.error("[auth] reset e-mail not sent:", error.code ?? error.status);
  }
  await slowDown();
  return apply(redirectTo(request, "/anmelden", { hinweis: "gesendet" }));
}
