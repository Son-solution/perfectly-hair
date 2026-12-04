import { NextResponse, type NextRequest } from "next/server";
import { authEnabled } from "@/features/auth/config";
import { forbiddenOrigin, json, sameOrigin, slowDown } from "@/features/auth/http";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { allowedTarget, homeFor, safeNext } from "@/features/auth/redirect";
import { loadAuthContext } from "@/features/auth/session";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Verifies a 6-digit TOTP code (first enrolment or sign-in challenge). Success upgrades the
 * session to aal2; the new tokens are written to the cookies. Brute force is limited to
 * 8 attempts per 15 minutes per user.
 */
export async function POST(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const body = (await request.json().catch(() => null)) as { factorId?: unknown; code?: unknown; weiter?: unknown } | null;
  const factorId = typeof body?.factorId === "string" ? body.factorId : "";
  const code = typeof body?.code === "string" ? body.code.replace(/\s/g, "") : "";

  const { supabase, apply } = createRouteClient(request);
  const ctx = await loadAuthContext(supabase);
  if (!ctx.enabled || !ctx.userId) return apply(json(401, { ok: false, message: "Bitte melden Sie sich an." }));
  if (!ctx.access) return apply(json(403, { ok: false, message: "Für dieses Konto besteht kein Zugang." }));
  if (!/^[0-9a-f-]{36}$/.test(factorId) || !/^\d{6}$/.test(code)) {
    return apply(json(400, { ok: false, message: "Bitte geben Sie den 6-stelligen Code ein." }));
  }
  if (!(await withinRateLimit("mfa_verify_user", ctx.userId, 8, 900))) {
    return apply(json(429, { ok: false, message: "Zu viele Versuche. Bitte warten Sie 15 Minuten." }));
  }

  const { data: before } = await supabase.auth.mfa.listFactors();
  const factor = before?.all.find((f) => f.id === factorId);
  if (!factor) return apply(json(400, { ok: false, message: "Der Code ist nicht gültig." }));

  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
  if (error) {
    await slowDown();
    return apply(json(400, { ok: false, message: "Der Code ist nicht gültig. Bitte prüfen Sie die Uhrzeit Ihres Telefons und versuchen Sie es erneut." }));
  }

  if (factor.status === "unverified") {
    await supabase.rpc("audit_account_event", { p_action: "mfa_enrolled", p_target: ctx.userId, p_detail: { factor: factorId } });
  }
  const a = ctx.access;
  const weiter = safeNext(body?.weiter, "");
  const next = weiter && allowedTarget(a, weiter) ? weiter : homeFor(a);
  return apply(json(200, { ok: true, next }));
}
