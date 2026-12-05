import { NextResponse, type NextRequest } from "next/server";
import { authEnabled } from "@/features/auth/config";
import { requireApi } from "@/features/auth/guards";
import { json } from "@/features/auth/http";
import { loadAuthContext } from "@/features/auth/session";
import { fmtSec, WARN_DE } from "@/features/attendance/types";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Monthly attendance export (GET ?mitarbeiter=…&monat=YYYY-MM-01) as CSV for Excel (UTF-8 with
 * BOM, semicolon). Staff: own month only; admins: attendance.view_all + MFA (the database
 * decides). PDF/XLSX: prepared with free libraries later (docs §22.8), no extra dependency now.
 */
export async function GET(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  const employee = request.nextUrl.searchParams.get("mitarbeiter") ?? "";
  const month = request.nextUrl.searchParams.get("monat") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(employee) || !/^\d{4}-\d{2}-01$/.test(month)) return json(400, { ok: false, message: "Ungültige Anfrage." });
  const { supabase, apply } = createRouteClient(request);
  const ctx = await loadAuthContext(supabase);
  const own = ctx.enabled && ctx.access?.employeeId === employee;
  const guard = requireApi(ctx, own ? { permissions: ["attendance.track_own"] } : { permissions: ["attendance.view_all"], mfa: true });
  if (!guard.ok) return apply(guard.response);
  const end = new Date(`${month}T12:00:00Z`); end.setUTCMonth(end.getUTCMonth() + 1); end.setUTCDate(0);
  const [{ data: days, error }, { data: emp }, { data: total }] = await Promise.all([
    supabase.rpc("attendance_days", { p_employee: employee, p_from: month, p_to: end.toISOString().slice(0, 10) }),
    supabase.from("employees").select("first_name, last_name").eq("id", employee).maybeSingle(),
    supabase.rpc("working_time_month", { p_employee: employee, p_month: month }),
  ]);
  if (error) return apply(json(error.code === "42501" ? 403 : 400, { ok: false, message: "Export nicht möglich." }));
  const cell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const t = (iso: unknown) => (typeof iso === "string" ? new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso)) : "");
  const rows = [
    ["Datum", "Soll", "Beginn", "Ende", "Brutto", "Pause", "Ist (netto)", "Gutschrift", "Grund", "Verspätung (Min.)", "Früher Feierabend (Min.)", "Hinweise"],
    ...((days ?? []) as Record<string, unknown>[]).map((d) => [
      d.day, fmtSec(Number(d.scheduled_sec)), t(d.first_in), t(d.last_out), fmtSec(Number(d.worked_gross_sec)), fmtSec(Number(d.break_sec)),
      fmtSec(Number(d.net_sec)), fmtSec(Number(d.credited_sec)), d.credit_reason ?? "", Math.floor(Number(d.late_sec) / 60), Math.floor(Number(d.early_sec) / 60),
      ((d.warnings as string[]) ?? []).map((w) => WARN_DE[w] ?? w).join(" | "),
    ]),
  ];
  const tj = (total ?? {}) as Record<string, unknown>;
  rows.push([], ["Summe Soll", fmtSec(Number(tj.scheduled_sec))], ["Summe Ist", fmtSec(Number(tj.worked_sec))], ["Gutschriften", fmtSec(Number(tj.credited_sec))],
    ["Buchungen", fmtSec(Number(tj.adjustments_sec), true)], ["Saldo Monat", fmtSec(Number(tj.balance_sec), true)], ["Übertrag", fmtSec(Number(tj.carried_in_sec), true)],
    ["Saldo kumuliert", fmtSec(Number(tj.cumulative_sec), true)], ["Status", tj.status === "abgeschlossen" ? "abgeschlossen" : "offen"],
    ["Hinweis", "Werte sekundengenau berechnet, auf ganze Minuten abgerundet. Kein Lohn- oder Abzugsbeleg."]);
  const csv = "﻿" + rows.map((r) => r.map(cell).join(";")).join("\r\n");
  const name = emp ? `${emp.last_name}-${emp.first_name}`.replace(/[^A-Za-z0-9ÄÖÜäöüß-]/g, "") : "Mitarbeiter";
  return apply(new NextResponse(csv, { status: 200, headers: {
    "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="Zeiterfassung-${name}-${month.slice(0, 7)}.csv"`,
    "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff",
  } }));
}
