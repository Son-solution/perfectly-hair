import { NextResponse, type NextRequest } from "next/server";
import { authEnabled } from "@/features/auth/config";
import { requireApi } from "@/features/auth/guards";
import { json } from "@/features/auth/http";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { loadAuthContext } from "@/features/auth/session";
import { reportCsv, reportPdf, reportXlsx } from "@/features/admin/report-export";
import { REPORT_KINDS, shapeReport, type ReportKind } from "@/features/admin/report-shape";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Reports on demand: GET ?art=&von=&bis=[&standort=][&mitarbeiter=]&format=json|csv|xlsx|pdf.
 * reports.view + MFA; kind-specific rights (customers, attendance, leave, applications,
 * payroll) are enforced by public.admin_report. File exports are written to the access log.
 * Nothing is cached or stored.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  const q = request.nextUrl.searchParams;
  const kind = q.get("art") ?? "", from = q.get("von") ?? "", to = q.get("bis") ?? "", format = q.get("format") ?? "json";
  const loc = q.get("standort") || null, emp = q.get("mitarbeiter") || null;
  if (!REPORT_KINDS.some((k) => k.id === kind) || !DATE.test(from) || !DATE.test(to) || !["json", "csv", "xlsx", "pdf"].includes(format)
      || (loc && !UUID.test(loc)) || (emp && !UUID.test(emp))) {
    return json(400, { ok: false, message: "Ungültige Anfrage." });
  }
  const { supabase, apply } = createRouteClient(request);
  const guard = requireApi(await loadAuthContext(supabase), { permissions: ["reports.view"], mfa: true });
  if (!guard.ok) return apply(guard.response);
  if (!(await withinRateLimit("berichte_actor", guard.userId, 300, 3600))) return apply(json(429, { ok: false, message: "Zu viele Abfragen. Bitte später erneut versuchen." }));

  const { data, error } = await supabase.rpc("admin_report", { p_kind: kind, p_from: from, p_to: to, p_location: loc, p_employee: emp });
  if (error) {
    const message = error.code === "42501" ? "Für diesen Bericht fehlt die Berechtigung." : error.message.replace(/^[A-Z_]+:\s*/, "");
    return apply(json(error.code === "42501" ? 403 : 400, { ok: false, message: error.code === "42501" || error.code === "22023" ? message : "Der Bericht konnte nicht erstellt werden." }));
  }
  const shaped = shapeReport(kind as ReportKind, data as Record<string, unknown>);
  if (format === "json") return apply(json(200, { ok: true, report: shaped }));

  const { error: logErr } = await supabase.rpc("log_report_export", { p_kind: kind, p_format: format, p_from: from, p_to: to });
  if (logErr) return apply(json(403, { ok: false, message: "Keine Berechtigung." }));
  const fmt = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE", { timeZone: "UTC" });
  const meta = `Zeitraum ${fmt(from)} – ${fmt(to)}${loc ? " · ein Standort" : ""}${emp ? " · ein Mitarbeiter" : ""} · erstellt ${new Date().toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}`;
  const name = `bericht-${kind}-${from}-${to}`;
  if (format === "csv") {
    return apply(new NextResponse(reportCsv(shaped, meta), { headers: { ...NO_STORE, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"` } }));
  }
  if (format === "xlsx") {
    const buf = await reportXlsx(shaped, meta);
    return apply(new NextResponse(new Uint8Array(buf), { headers: { ...NO_STORE, "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${name}.xlsx"` } }));
  }
  const pdf = await reportPdf(shaped, meta);
  return apply(new NextResponse(new Uint8Array(pdf), { headers: { ...NO_STORE, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}.pdf"` } }));
}
