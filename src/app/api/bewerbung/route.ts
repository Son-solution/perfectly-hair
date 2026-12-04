import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { demoMode } from "@/features/demo/config";
import { clientIp, json, sameOrigin } from "@/features/auth/http";
import { allWithinRateLimits } from "@/features/auth/rate-limit";
import { checkPdf, CV_MAX_BYTES } from "@/features/recruitment/pdf";
import { isSupabaseConfigured } from "@/lib/env";
import { hasServerEnv } from "@/lib/env.server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabasePublicClient } from "@/lib/supabase/public";
import { verifyTurnstile } from "@/features/forms/turnstile";

/**
 * Public job application (multipart). Order of checks:
 *   same origin → size limit → field validation → honeypot → rate limit (IP + e-mail)
 *   → Cloudflare Turnstile → PDF checks (signature, type, size, active content)
 *   → submit_job_application (secret key; re-checks privacy version, vacancy, duplicates)
 *   → CV upload with the ANONYMOUS key into the single-use path the database reserved
 *   → finalize_job_application (verifies the stored object). On any upload failure the
 *     submission is finalised as failed: without a stored file the record is removed at once,
 *     otherwise the admin clean-up deletes it (no orphaned files).
 * Disabled while Turnstile or the privacy-notice version (database) is missing.
 */
const MAX_BODY = CV_MAX_BYTES + 64 * 1024;

const schema = z.object({
  firstName: z.string().trim().min(2).max(60),
  lastName: z.string().trim().min(2).max(60),
  email: z.email().max(254),
  phone: z.string().trim().regex(/^[+0-9 ()/-]{6,20}$/),
  vacancyId: z.union([z.literal(""), z.uuid()]),
  employment: z.string().trim().max(40),
  experience: z.string().trim().max(40),
  message: z.string().trim().max(1500),
  consent: z.literal("true"),
  keepOnFile: z.enum(["true", "false"]).default("false"),
  privacyVersion: z.string().trim().min(1).max(40),
  turnstileToken: z.string().min(1).max(4096),
  website: z.string().max(200).optional(),
});

const MESSAGES: Record<string, string> = {
  DISABLED: "Bewerbungen über die Website sind derzeit nicht möglich. Bitte melden Sie sich telefonisch oder im Salon.",
  PRIVACY_OUTDATED: "Die Datenschutzhinweise wurden aktualisiert. Bitte laden Sie die Seite neu und senden Sie Ihre Bewerbung erneut.",
  NO_UNSOLICITED: "Initiativbewerbungen nehmen wir derzeit nicht entgegen. Bitte wählen Sie eine ausgeschriebene Stelle.",
  VACANCY_CLOSED: "Diese Stelle ist nicht mehr ausgeschrieben. Bitte laden Sie die Seite neu.",
  KEEP_NOT_OFFERED: "Bitte laden Sie die Seite neu und senden Sie Ihre Bewerbung erneut.",
  CV_INVALID: "Der Lebenslauf konnte nicht verarbeitet werden. Bitte versuchen Sie es mit einer anderen PDF-Datei.",
};
const unavailable = () => json(503, { ok: false, message: "Bewerbungen über die Website sind derzeit nicht möglich. Bitte melden Sie sich telefonisch oder im Salon." });

export async function POST(request: NextRequest) {
  if (demoMode) return new NextResponse(null, { status: 404 });
  if (!isSupabaseConfigured() || !hasServerEnv("TURNSTILE_SECRET_KEY") || !hasServerEnv("SUPABASE_SECRET_KEY")) return unavailable();
  if (!sameOrigin(request)) return json(403, { ok: false, message: "Ungültige Anfrage." });
  if (Number(request.headers.get("content-length") ?? "0") > MAX_BODY) return json(413, { ok: false, message: "Die Datei ist größer als 5 MB." });

  const form = await request.formData().catch(() => null);
  if (!form) return json(400, { ok: false, message: "Bitte prüfen Sie Ihre Angaben." });
  const fields = Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string")) as Record<string, string>;
  const parsed = schema.safeParse(fields);
  if (!parsed.success) return json(400, { ok: false, message: "Bitte prüfen Sie Ihre Angaben." });
  const d = parsed.data;
  if (d.website) return json(200, { ok: true });            // honeypot: behave like success, store nothing
  const cv = form.get("cv");
  const file = cv instanceof File && cv.size > 0 ? cv : null;

  const ip = clientIp(request);
  if (!(await allWithinRateLimits([["application_ip", ip, 5, 3600], ["application_email", d.email.toLowerCase(), 3, 86400]]))) {
    return json(429, { ok: false, message: "Zu viele Bewerbungen in kurzer Zeit. Bitte versuchen Sie es später erneut." });
  }
  if (!(await verifyTurnstile(d.turnstileToken, ip))) {
    return json(400, { ok: false, message: "Die Sicherheitsprüfung ist fehlgeschlagen. Bitte versuchen Sie es erneut." });
  }

  const pdf = file ? await checkPdf(file) : null;
  if (pdf && !pdf.ok) return json(400, { ok: false, message: pdf.message, field: "cv" });

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("submit_job_application", {
    p: {
      vacancy_id: d.vacancyId || null, first_name: d.firstName, last_name: d.lastName, email: d.email, phone: d.phone,
      employment: d.employment || null, experience: d.experience || null, message: d.message || null,
      privacy_version: d.privacyVersion, keep_on_file: d.keepOnFile === "true",
      has_cv: Boolean(pdf?.ok), cv_size: pdf?.ok ? pdf.size : null, cv_sha256: pdf?.ok ? pdf.sha256 : null, cv_scan: pdf?.ok ? pdf.scan : null,
    },
  });
  if (error) {
    const code = error.message.match(/^BEWERBUNG_([A-Z_]+)/)?.[1];
    if (code) return json(code === "DISABLED" ? 503 : 409, { ok: false, message: MESSAGES[code] ?? "Ihre Bewerbung konnte nicht angenommen werden." });
    console.error("[bewerbung] rpc failed:", error.code);
    return unavailable();
  }
  const result = data as { status: "created" | "duplicate" | "upload"; reference: string; id?: string; path?: string; token?: string };
  if (result.status !== "upload") return json(200, { ok: true, reference: result.reference, duplicate: result.status === "duplicate" });

  // CV upload into the reserved slot (anonymous key; the path never leaves the server)
  let uploaded = false;
  if (pdf?.ok && result.path) {
    const { error: upErr } = await createSupabasePublicClient().storage.from("applications")
      .upload(result.path, pdf.bytes, { contentType: "application/pdf", upsert: false, cacheControl: "no-store" });
    uploaded = !upErr;
    if (upErr) console.error("[bewerbung] upload failed:", upErr.name);
  }
  const { data: fin, error: finErr } = await admin.rpc("finalize_job_application", { p_id: result.id, p_token: result.token, p_ok: uploaded });
  if (finErr || (fin as { status: string } | null)?.status !== "created") {
    if (finErr) console.error("[bewerbung] finalize failed:", finErr.code);
    return json(502, { ok: false, message: "Der Lebenslauf konnte nicht gespeichert werden. Ihre Bewerbung wurde nicht übermittelt – bitte versuchen Sie es erneut." });
  }
  return json(200, { ok: true, reference: result.reference, duplicate: false });
}
