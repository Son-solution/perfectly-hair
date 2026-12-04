import { NextResponse, type NextRequest } from "next/server";
import { authEnabled } from "@/features/auth/config";
import { forbiddenOrigin, redirectTo, sameOrigin } from "@/features/auth/http";
import { checkPassword } from "@/features/auth/password";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { allowedTarget, homeFor, safeNext } from "@/features/auth/redirect";
import { loadAuthContext } from "@/features/auth/session";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Sets the password of the signed-in user (after an invitation or reset link). The password
 * goes straight to Supabase Auth (hashed there); it is never stored or logged by the app.
 */
export async function POST(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const form = await request.formData().catch(() => null);
  const password = String(form?.get("passwort") ?? "");
  const repeat = String(form?.get("wiederholung") ?? "");
  const weiter = safeNext(form?.get("weiter"), "");
  const { supabase, apply } = createRouteClient(request);
  const back = (fehler: string) => apply(redirectTo(request, "/anmelden/passwort", { fehler, weiter }));

  const ctx = await loadAuthContext(supabase);
  if (!ctx.enabled || !ctx.userId) return apply(redirectTo(request, "/anmelden", { fehler: "link" }));
  if (!(await withinRateLimit("password_user", ctx.userId, 10, 3600))) return back("gesperrt");

  const problem = checkPassword(password, repeat, ctx.email);
  if (problem) return back(problem);

  const { error } = await supabase.auth.updateUser({ password });
  if (error) return back(error.code === "same_password" ? "gleich" : error.code === "weak_password" ? "schwach" : "fehler");

  if (!ctx.access) {
    await supabase.auth.signOut({ scope: "local" });
    return apply(redirectTo(request, "/anmelden", { hinweis: "kein-zugang" }));
  }
  await supabase.rpc("audit_account_event", { p_action: "password_set", p_target: ctx.userId, p_detail: {} });

  const a = ctx.access;
  const target = weiter && allowedTarget(a, weiter) ? weiter : homeFor(a);
  if (a.mfaRequired && a.aal !== "aal2") return apply(redirectTo(request, "/anmelden/mfa", { weiter: target, hinweis: "passwort" }));
  return apply(redirectTo(request, target));
}
