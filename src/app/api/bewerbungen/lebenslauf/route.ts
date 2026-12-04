import { NextResponse, type NextRequest } from "next/server";
import { authEnabled } from "@/features/auth/config";
import { requireApi } from "@/features/auth/guards";
import { json } from "@/features/auth/http";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { loadAuthContext } from "@/features/auth/session";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Authorised CV download (GET ?id=…). The file is fetched on the server with the acting user's
 * session after application_cv_access() recorded the access and issued a 2-minute grant.
 * Served as an attachment with a sandbox CSP: an uploaded PDF is untrusted and is never rendered
 * inside this site. No public URL exists.
 */
export async function GET(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  const id = request.nextUrl.searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(id)) return json(400, { ok: false, message: "Ungültige Anfrage." });
  const { supabase, apply } = createRouteClient(request);
  const guard = requireApi(await loadAuthContext(supabase), { permissions: ["applications.manage"], mfa: true });
  if (!guard.ok) return apply(guard.response);
  if (!(await withinRateLimit("cv_download_actor", guard.userId, 100, 3600))) return apply(json(429, { ok: false, message: "Zu viele Abrufe. Bitte später erneut versuchen." }));

  const { data: path, error } = await supabase.rpc("application_cv_access", { p_id: id });
  if (error) {
    const status = error.code === "42501" ? 403 : 409;
    return apply(json(status, { ok: false, message: status === 403 ? "Keine Berechtigung." : error.message.replace(/^[A-Z_]+:\s*/, "") }));
  }
  const { data: file, error: dlErr } = await supabase.storage.from("applications").download(path as string);
  if (dlErr || !file) return apply(json(502, { ok: false, message: "Der Lebenslauf konnte nicht geladen werden." }));
  const { data: app } = await supabase.from("job_applications").select("reference").eq("id", id).maybeSingle();
  return apply(new NextResponse(file, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="Lebenslauf-${(app?.reference as string | undefined) ?? "Bewerbung"}.pdf"`,
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store, private",
      "Referrer-Policy": "no-referrer",
    },
  }));
}
