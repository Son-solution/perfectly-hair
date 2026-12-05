import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { renderEmail } from "@/features/communication/email-templates";
import { siteUrl } from "@/lib/env";
import { hasServerEnv, requireServerEnv } from "@/lib/env.server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * E-mail outbox worker (PREPARED, NOT ACTIVE). Runs only when ALL of these hold:
 *  - called with "Authorization: Bearer <CRON_SECRET>";
 *  - RESEND_API_KEY and EMAIL_FROM are configured (not the case);
 *  - email_settings.enabled = true in the database (owner approval; currently false →
 *    claim_email_batch returns nothing).
 * Uses the secret key only for the two worker functions (claim/complete); quotas, retries
 * with backoff and idempotency are enforced in the database. No Vercel cron is configured.
 */
export async function POST(request: NextRequest) {
  if (!hasServerEnv("CRON_SECRET")) return NextResponse.json({ ok: false, message: "Nicht konfiguriert." }, { status: 503 });
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${requireServerEnv("CRON_SECRET")}`);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return NextResponse.json({ ok: false }, { status: 401 });
  if (!hasServerEnv("RESEND_API_KEY") || !hasServerEnv("EMAIL_FROM") || !hasServerEnv("SUPABASE_SECRET_KEY")) {
    return NextResponse.json({ ok: false, message: "E-Mail-Versand nicht konfiguriert." }, { status: 503 });
  }
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("claim_email_batch", { p_limit: 10 });
  if (error) return NextResponse.json({ ok: false }, { status: 503 });
  let sent = 0, failed = 0;
  for (const m of (data ?? []) as { id: string; email: string | null; template: string; params: Record<string, unknown> }[]) {
    const mail = m.email ? renderEmail(m.template, m.params ?? {}, siteUrl) : null;
    if (!mail) { await admin.rpc("complete_email", { p_id: m.id, p_ok: false, p_error: "Vorlage oder Adresse fehlt" }); failed++; continue; }
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST", signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${requireServerEnv("RESEND_API_KEY")}`, "Content-Type": "application/json", "Idempotency-Key": m.id },
        body: JSON.stringify({ from: requireServerEnv("EMAIL_FROM"), to: [m.email], subject: mail.subject, text: mail.text, html: mail.html }),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      await admin.rpc("complete_email", { p_id: m.id, p_ok: res.ok, p_provider_id: body.id ?? null, p_error: res.ok ? null : `HTTP ${res.status}` });
      if (res.ok) sent++; else failed++;
    } catch {
      await admin.rpc("complete_email", { p_id: m.id, p_ok: false, p_error: "Netzwerkfehler" });
      failed++;
    }
  }
  return NextResponse.json({ ok: true, sent, failed });
}
