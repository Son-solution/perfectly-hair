import { NextResponse, type NextRequest } from "next/server";
import { authEnabled } from "@/features/auth/config";
import { EMAIL_RE, clientIp, forbiddenOrigin, redirectTo, sameOrigin, slowDown } from "@/features/auth/http";
import { allWithinRateLimits } from "@/features/auth/rate-limit";
import { allowedTarget, homeFor, safeNext } from "@/features/auth/redirect";
import { loadAuthContext } from "@/features/auth/session";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * E-mail + password sign-in (plain form POST, works without JavaScript).
 * - same generic error for unknown e-mail, wrong password, banned or deactivated account
 * - rate limited per IP and per e-mail (counts every attempt)
 * - passwords are only ever passed to Supabase Auth, never stored or logged here
 */
export async function POST(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();

  const form = await request.formData().catch(() => null);
  const email = String(form?.get("email") ?? "").trim().toLowerCase();
  const password = String(form?.get("passwort") ?? "");
  const weiter = safeNext(form?.get("weiter"), "");
  const { supabase, apply } = createRouteClient(request);
  const back = (fehler: string) => apply(redirectTo(request, "/anmelden", { fehler, weiter }));

  if (!EMAIL_RE.test(email) || password.length === 0 || password.length > 200) return back("ungueltig");

  const allowed = await allWithinRateLimits([
    ["login_ip", clientIp(request), 30, 900],
    ["login_email", email, 10, 900],
  ]);
  if (!allowed) return back("gesperrt");

  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.session) {
    await slowDown();
    return back("anmeldung");
  }

  const ctx = await loadAuthContext(supabase);
  if (!ctx.enabled || !ctx.access) {
    // valid credentials but no (active) access: end the session, same generic message
    await supabase.auth.signOut({ scope: "local" });
    await slowDown();
    return back("anmeldung");
  }

  const a = ctx.access;
  const home = homeFor(a);
  const target = weiter && allowedTarget(a, weiter) ? weiter : home;
  if (a.mfaRequired) return apply(redirectTo(request, "/anmelden/mfa", { weiter: target }));
  return apply(redirectTo(request, target));
}
