import { NextResponse, type NextRequest } from "next/server";
import { authEnabled } from "@/features/auth/config";
import { requireApi } from "@/features/auth/guards";
import { json } from "@/features/auth/http";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { loadAuthContext } from "@/features/auth/session";
import { toCsv, toPdf, toXlsx, type Cell } from "@/features/payroll/export";
import { employeeNames, getMySummaries, toRecord } from "@/features/payroll/repository";
import { ITEM_DE, STATUS_DE, WARN_DE, eur, eurPlain, hours, monthLabel, type PayrollRecord } from "@/features/payroll/types";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Payroll exports, generated on demand (never stored): ?art=monat|mitarbeiter|zeiten|posten|uebergabe
 * &format=csv|xlsx|pdf &monat=YYYY-MM-01 [&mitarbeiter=uuid]. Admins: payroll.view + MFA. Staff:
 * only their own RELEASED summary (art=mitarbeiter). Every export is recorded in the access log.
 * "uebergabe" = accountant handover with the configurable column mapping; finalized records
 * contained in it are marked "exportiert". Not an official DATEV format.
 */
type Row = Record<string, unknown>;
const DISCLAIMER = "Lohnvorbereitung – vorläufige Bruttowerte zur Prüfung durch die Lohnbuchhaltung. Keine Lohnabrechnung: keine Lohnsteuer, keine Sozialversicherung, kein Nettoentgelt.";

export async function GET(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  const q = request.nextUrl.searchParams;
  const art = q.get("art") ?? "", format = q.get("format") ?? "csv", month = q.get("monat") ?? "", emp = q.get("mitarbeiter");
  if (!["monat", "mitarbeiter", "zeiten", "posten", "uebergabe"].includes(art) || !["csv", "xlsx", "pdf"].includes(format)
      || !/^\d{4}-\d{2}-01$/.test(month) || (emp !== null && !/^[0-9a-f-]{36}$/.test(emp))) {
    return json(400, { ok: false, message: "Ungültige Anfrage." });
  }
  const { supabase, apply } = createRouteClient(request);
  const ctx = await loadAuthContext(supabase);
  const own = ctx.enabled && !!emp && ctx.access?.employeeId === emp && art === "mitarbeiter" && !ctx.access?.permissions.includes("payroll.view");
  const guard = requireApi(ctx, own ? { permissions: ["payroll.view_own"] } : { permissions: ["payroll.view"], mfa: true });
  if (!guard.ok) return apply(guard.response);
  if (!(await withinRateLimit("lohn_export_actor", guard.userId, 120, 3600))) return apply(json(429, { ok: false, message: "Zu viele Exporte. Bitte später erneut versuchen." }));
  const { error: logErr } = await supabase.rpc("log_payroll_export", { p_kind: `${art}:${format}`, p_month: month, p_employee: emp });
  if (logErr) return apply(json(403, { ok: false, message: "Keine Berechtigung." }));

  const { names } = own ? { names: new Map<string, string>() } : await employeeNames();
  const ml = monthLabel(month);
  let title = "", rows: Cell[][] = [], pdfBlocks: { heading: string; rows: [string, string][] }[] = [];

  if (art === "mitarbeiter") {
    if (!emp) return apply(json(400, { ok: false, message: "Mitarbeiter fehlt." }));
    let rec: { name: string; r: Partial<PayrollRecord> & { items: { kind: string; amountCents: number; reason: string }[] } } | null = null;
    if (own) {
      const s = (await getMySummaries()).find((x) => x.month === month);
      if (s) rec = { name: ctx.enabled ? ctx.access?.displayName ?? "" : "", r: { ...s, payType: s.payType as PayrollRecord["payType"] } };
    } else {
      const { data } = await supabase.from("payroll_records").select("*").eq("employee_id", emp).eq("month", month).is("superseded_at", null).maybeSingle();
      const { data: items } = await supabase.from("payroll_items").select("kind, amount_cents, reason").eq("employee_id", emp).eq("month", month).is("voided_at", null).not("approved_at", "is", null);
      if (data) rec = { name: names.get(emp) ?? "", r: { ...toRecord(data as Row, names), items: ((items ?? []) as Row[]).map((i) => ({ kind: i.kind as string, amountCents: Number(i.amount_cents), reason: i.reason as string })) } };
    }
    if (!rec) return apply(json(404, { ok: false, message: own ? "Für diesen Monat gibt es keine freigegebene Übersicht." : "Keine Lohnvorbereitung für diesen Monat." }));
    const r = rec.r;
    title = `Vergütungsübersicht ${rec.name} – ${ml}`;
    pdfBlocks = [
      { heading: "Vergütung", rows: [["Vergütungsart", r.payType === "festgehalt" ? "Festgehalt" : r.payType === "stundenlohn" ? "Stundenlohn" : "–"],
        ["Satz", r.payType === "festgehalt" ? `${eur(r.monthlySalaryCents ?? 0)} / Monat` : `${eur(r.hourlyRateCents ?? 0)} / Std.`]] },
      { heading: "Arbeitszeit", rows: [["Soll", hours(r.scheduledSec ?? 0)], ["Ist (gearbeitet)", hours(r.workedSec ?? 0)], ["Gutschriften (bezahlte Abwesenheit)", hours(r.creditedSec ?? 0)],
        ["Bezahlte Stunden", hours(r.payableSec ?? 0)], ["Vergütete Überstunden", hours(r.overtimePaidSec ?? 0)]] },
      { heading: "Vorläufiges Bruttoentgelt", rows: [["Grundvergütung", eur(r.baseCents ?? 0)], ["Überstundenvergütung", eur(r.overtimeCents ?? 0)],
        ...r.items.filter((i) => !["vorschuss", "abzug", "sonstige_netto"].includes(i.kind)).map((i): [string, string] => [`${ITEM_DE[i.kind as keyof typeof ITEM_DE]}: ${i.reason}`, eur(i.amountCents)]),
        ["Vorläufiges Bruttoentgelt", eur(r.preliminaryGrossCents ?? 0)]] },
      { heading: "Nettoseitige Positionen (Information)", rows: [
        ...r.items.filter((i) => ["vorschuss", "abzug", "sonstige_netto"].includes(i.kind)).map((i): [string, string] => [`${ITEM_DE[i.kind as keyof typeof ITEM_DE]}: ${i.reason}`, eur(i.amountCents)]),
        ["Summe Vorschüsse", eur(r.advancesCents ?? 0)], ["Summe Abzüge", eur(r.deductionsCents ?? 0)]] },
    ];
    rows = [["Position", "Wert"], ...pdfBlocks.flatMap((b) => [[b.heading, ""] as Cell[], ...b.rows.map(([k, v]) => [k, v] as Cell[])])];
  } else if (art === "monat" || art === "uebergabe") {
    const { data } = await supabase.from("payroll_records").select("*").eq("month", month).is("superseded_at", null);
    let recs = ((data ?? []) as Row[]).map((r) => toRecord(r, names)).sort((a, b) => a.employeeName.localeCompare(b.employeeName));
    if (art === "uebergabe") recs = recs.filter((r) => r.status === "abgeschlossen" || r.status === "exportiert");
    if (art === "monat") {
      title = `Lohnvorbereitung ${ml}`;
      rows = [["Mitarbeiter", "Status", "Vergütungsart", "Soll", "Ist", "Gutschriften", "Bezahlte Std.", "Grundvergütung", "Überstunden", "Zulagen brutto", "Vorläufiges Brutto", "Vorschüsse (netto)", "Abzüge (netto)", "Hinweise"],
        ...recs.map((r) => [r.employeeName, STATUS_DE[r.status], r.payType ?? "", hours(r.scheduledSec), hours(r.workedSec), hours(r.creditedSec), hours(r.payableSec),
          eurPlain(r.baseCents), eurPlain(r.overtimeCents), eurPlain(r.grossItemsCents), eurPlain(r.preliminaryGrossCents), eurPlain(r.advancesCents), eurPlain(r.deductionsCents),
          r.warnings.map((w) => WARN_DE[w] ?? w).join(" | ")] as Cell[]),
        [], ["Summe vorläufiges Brutto", "", "", "", "", "", "", "", "", "", eurPlain(recs.reduce((s, r) => s + r.preliminaryGrossCents, 0))], ["Hinweis", DISCLAIMER]];
      pdfBlocks = [{ heading: "Übersicht", rows: recs.map((r): [string, string] => [`${r.employeeName} (${STATUS_DE[r.status]})`, eur(r.preliminaryGrossCents)]) },
        { heading: "Summe", rows: [["Vorläufiges Bruttoentgelt gesamt", eur(recs.reduce((s, r) => s + r.preliminaryGrossCents, 0))]] }];
    } else {
      const { data: st } = await supabase.from("payroll_settings").select("csv_mapping").maybeSingle();
      const mapping = ((st?.csv_mapping as { spalte: string; feld: string }[] | null) ?? []);
      const field = (r: PayrollRecord, f: string): Cell => ({
        employee_ref: r.employeeId.slice(0, 8), name: r.employeeName, month: month.slice(0, 7), pay_type: r.payType ?? "", worked_hours: hours(r.workedSec),
        credited_hours: hours(r.creditedSec), payable_hours: hours(r.payableSec), base_eur: eurPlain(r.baseCents), overtime_eur: eurPlain(r.overtimeCents),
        gross_items_eur: eurPlain(r.grossItemsCents), preliminary_gross_eur: eurPlain(r.preliminaryGrossCents), advances_eur: eurPlain(r.advancesCents),
        deductions_eur: eurPlain(r.deductionsCents), warnings: r.warnings.map((w) => WARN_DE[w] ?? w).join(" | "),
      } as Record<string, Cell>)[f] ?? "";
      title = `Übergabe Lohnbuchhaltung ${ml}`;
      rows = [mapping.map((m) => m.spalte), ...recs.map((r) => mapping.map((m) => field(r, m.feld)))];
      pdfBlocks = [{ heading: "Übergabe (nur abgeschlossene Vorbereitungen)", rows: recs.map((r): [string, string] => [r.employeeName, eur(r.preliminaryGrossCents)]) }];
      if (recs.length) await supabase.rpc("mark_payroll_exported", { p_ids: recs.filter((r) => r.status === "abgeschlossen").map((r) => r.id) });
    }
  } else if (art === "zeiten") {
    if (!emp) return apply(json(400, { ok: false, message: "Mitarbeiter fehlt." }));
    const end = new Date(`${month}T12:00:00Z`); end.setUTCMonth(end.getUTCMonth() + 1); end.setUTCDate(0);
    const { data: days, error } = await supabase.rpc("attendance_days", { p_employee: emp, p_from: month, p_to: end.toISOString().slice(0, 10) });
    if (error) return apply(json(403, { ok: false, message: "Keine Berechtigung für die Arbeitszeiten." }));
    title = `Arbeitszeitaufstellung ${names.get(emp) ?? ""} – ${ml}`;
    const ds = ((days ?? []) as Row[]).filter((d) => Number(d.scheduled_sec) || Number(d.worked_gross_sec) || Number(d.credited_sec));
    rows = [["Datum", "Soll", "Ist (netto)", "Pause", "Gutschrift", "Grund"],
      ...ds.map((d) => [d.day as string, hours(Number(d.scheduled_sec)), hours(Number(d.net_sec)), hours(Number(d.break_sec)), hours(Number(d.credited_sec)), (d.credit_reason as string) ?? ""] as Cell[])];
    pdfBlocks = [{ heading: "Tage", rows: ds.map((d): [string, string] => [d.day as string, `Soll ${hours(Number(d.scheduled_sec))} · Ist ${hours(Number(d.net_sec))} · Gutschrift ${hours(Number(d.credited_sec))}`]) }];
  } else {
    const { data } = await supabase.from("payroll_items").select("*").eq("month", month).order("employee_id");
    title = `Zulagen, Vorschüsse und Abzüge ${ml}`;
    rows = [["Mitarbeiter", "Art", "Betrag", "Begründung", "Rechtsgrundlage", "Freigegeben", "Storniert", "Fachliche Prüfung"],
      ...((data ?? []) as Row[]).map((i) => [names.get(i.employee_id as string) ?? "", ITEM_DE[i.kind as keyof typeof ITEM_DE], eurPlain(Number(i.amount_cents)), i.reason as string,
        (i.legal_basis as string) ?? "", i.approved_at ? "ja" : "nein", i.voided_at ? "ja" : "nein", i.needs_professional_review ? "ja" : "nein"] as Cell[])];
    pdfBlocks = [{ heading: "Posten", rows: ((data ?? []) as Row[]).filter((i) => !i.voided_at).map((i): [string, string] => [`${names.get(i.employee_id as string) ?? ""}: ${ITEM_DE[i.kind as keyof typeof ITEM_DE]}`, eur(Number(i.amount_cents))]) }];
  }

  const file = `${title.replace(/[^A-Za-z0-9ÄÖÜäöüß –-]/g, "").replace(/\s+/g, "-")}`;
  const headers = (type: string, ext: string) => ({ "Content-Type": type, "Content-Disposition": `attachment; filename="${encodeURIComponent(file)}.${ext}"`,
    "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff" });
  if (format === "csv") return apply(new NextResponse(toCsv([[title], [DISCLAIMER], [], ...rows]), { headers: headers("text/csv; charset=utf-8", "csv") }));
  if (format === "xlsx") {
    const buf = await toXlsx([{ name: "Lohnvorbereitung", rows: [[title], [DISCLAIMER], [], ...rows], widths: [34, 18, 16, 14, 14, 14, 14, 16, 14, 14, 18, 16, 16, 60] }]);
    return apply(new NextResponse(new Uint8Array(buf), { headers: headers("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx") }));
  }
  const pdf = await toPdf({ title, subtitle: `Erstellt aus abgeschlossenen Arbeitszeitkonten · ${ml}`, blocks: pdfBlocks, footer: DISCLAIMER });
  return apply(new NextResponse(Buffer.from(pdf), { headers: headers("application/pdf", "pdf") }));
}
