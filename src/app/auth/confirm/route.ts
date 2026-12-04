import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { authEnabled } from "@/features/auth/config";
import { clientIp, redirectTo } from "@/features/auth/http";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { safeNext } from "@/features/auth/redirect";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Target of the invitation and password-reset e-mails:
 *   /auth/confirm?token_hash=…&type=invite|recovery
 * Verifies the one-time token server-side (single use, expires) and starts a session, then
 * sends the user to set a password. Used, expired or manipulated links → generic message.
 * Requires the Supabase e-mail templates to use the token_hash link (docs §18.6).
 */
const TYPES = new Set<EmailOtpType>(["invite", "recovery"]);

export async function GET(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  const { searchParams } = request.nextUrl;
  const tokenHash = searchParams.get("token_hash") ?? "";
  const type = searchParams.get("type") as EmailOtpType | null;
  const { supabase, apply } = createRouteClient(request);
  const invalid = () => apply(redirectTo(request, "/anmelden", { fehler: "link" }));

  if (!type || !TYPES.has(type) || !/^[A-Za-z0-9_-]{20,200}$/.test(tokenHash)) return invalid();
  if (!(await withinRateLimit("confirm_ip", clientIp(request), 20, 900))) return apply(redirectTo(request, "/anmelden", { fehler: "gesperrt" }));

  // an old session in this browser must not mix with the invited/recovering account
  await supabase.auth.signOut({ scope: "local" });
  const { data, error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error || !data.session) return invalid();

  const next = safeNext(searchParams.get("next"), "/anmelden/passwort");
  return apply(redirectTo(request, "/anmelden/passwort", next === "/anmelden/passwort" ? {} : { weiter: next }));
}
