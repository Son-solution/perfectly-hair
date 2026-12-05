/**
 * Turns the database report (public.admin_report) into labelled tables. Shared by the
 * dashboard view and the CSV/XLSX/PDF exports, so all formats show exactly the same values.
 * Client-safe (no server imports).
 */
export const REPORT_KINDS = [
  { id: "termine", label: "Termine & Anfragen", perm: "reports.view" },
  { id: "leistungen", label: "Leistungen", perm: "reports.view" },
  { id: "mitarbeiter", label: "Mitarbeiter (Termine)", perm: "reports.view" },
  { id: "standorte", label: "Standorte", perm: "reports.view" },
  { id: "kunden", label: "Kunden", perm: "customers.view" },
  { id: "arbeitszeit", label: "Arbeitszeit & Überstunden", perm: "attendance.view_all" },
  { id: "abwesenheiten", label: "Abwesenheiten & Urlaub", perm: "leave.manage" },
  { id: "bewerbungen", label: "Bewerbungen", perm: "applications.manage" },
  { id: "lohn", label: "Lohnvorbereitung", perm: "payroll.view" },
] as const;
export type ReportKind = (typeof REPORT_KINDS)[number]["id"];

export type Cell = string | number | null;
export type ReportTable = { heading: string; columns: string[]; rows: Cell[][] };
export type ShapedReport = { title: string; tables: ReportTable[]; notes: string[] };

type Obj = Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0) || 0);
const eur = (c: unknown) => `${(num(c) / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const hrs = (sec: unknown) => { const m = Math.round(num(sec) / 60); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`; };
const day = (d: unknown) => new Date(`${String(d).slice(0, 10)}T12:00:00Z`).toLocaleDateString("de-DE", { timeZone: "UTC" });
const month = (d: unknown) => new Date(`${String(d).slice(0, 7)}-01T12:00:00Z`).toLocaleDateString("de-DE", { timeZone: "UTC", month: "long", year: "numeric" });
const map = (o: unknown, labels: Record<string, string>) => Object.entries((o ?? {}) as Obj).map(([k, v]) => [labels[k] ?? k, num(v)] as Cell[]);
const rows = (o: unknown) => ((o as Obj)?.zeilen ?? []) as Obj[];

const STATUS = { requested: "Angefragt", confirmed: "Bestätigt", completed: "Abgeschlossen", cancelled: "Storniert", rejected: "Abgelehnt", no_show: "Nicht erschienen" };
const SOURCE = { online: "Online", telefon: "Telefon", walk_in: "Ohne Termin", rueckruf: "Rückruf" };
const CUSTOMER_SOURCE = { online_anfrage: "Online-Anfrage", telefon: "Telefon", vor_ort: "Vor Ort", verwaltung: "Verwaltung" };
const APP_STATUS = { neu: "Neu", in_pruefung: "In Prüfung", gespraech: "Gespräch", angenommen: "Angenommen", abgelehnt: "Abgelehnt", zurueckgezogen: "Zurückgezogen", archiviert: "Archiviert" };
const PAY_STATUS = { entwurf: "Entwurf", in_pruefung: "In Prüfung", freigegeben: "Freigegeben", abgeschlossen: "Abgeschlossen", exportiert: "Exportiert" };
const LEAVE_STATUS = { beantragt: "Beantragt", genehmigt: "Genehmigt", abgelehnt: "Abgelehnt", storniert: "Storniert" };
const CORR = { offen: "offen", genehmigt: "genehmigt", abgelehnt: "abgelehnt", zurueckgezogen: "zurückgezogen" };
export const ESTIMATE_NOTE = "Geschätzter Wert = Summe der beim Termin hinterlegten Listenpreise abgeschlossener Termine. Kein Umsatz, keine Kasseneinnahme, keine Buchhaltungszahl.";

export function shapeReport(kind: ReportKind, raw: Obj | null): ShapedReport {
  const d = ((raw?.daten ?? {}) as Obj) || {};
  const title = REPORT_KINDS.find((k) => k.id === kind)?.label ?? kind;
  switch (kind) {
    case "termine": return {
      title,
      tables: [
        { heading: "Überblick", columns: ["Kennzahl", "Wert"], rows: [["Termine und Anfragen im Zeitraum", num(d.gesamt)], ["Geschätzter Wert abgeschlossener Termine", eur(d.geschaetzter_wert_cents)]] },
        { heading: "Nach Status", columns: ["Status", "Anzahl"], rows: map(d.status, STATUS) },
        { heading: "Nach Herkunft", columns: ["Herkunft", "Anzahl"], rows: map(d.quelle, SOURCE) },
        { heading: "Nach Tag", columns: ["Tag", "Anfragen", "Bestätigt", "Abgeschlossen", "Storniert/abgelehnt", "Nicht erschienen"],
          rows: ((d.tage ?? []) as Obj[]).map((t) => [day(t.tag), num(t.anfragen), num(t.bestaetigt), num(t.abgeschlossen), num(t.storniert), num(t.nicht_erschienen)]) },
      ],
      notes: [ESTIMATE_NOTE, "Anfragen ohne festen Termin zählen am Tag ihres Eingangs."],
    };
    case "leistungen": return {
      title, notes: [ESTIMATE_NOTE],
      tables: [{ heading: "Beliebtheit der Leistungen", columns: ["Leistung", "Gebucht (bestätigt/abgeschlossen)", "Abgeschlossen", "Geschätzter Wert"],
        rows: rows(d).map((r) => [String(r.leistung ?? ""), num(r.gebucht), num(r.abgeschlossen), eur(r.geschaetzter_wert_cents)]) }],
    };
    case "mitarbeiter": return {
      title, notes: [ESTIMATE_NOTE],
      tables: [{ heading: "Termine je Mitarbeiter", columns: ["Mitarbeiter", "Bestätigt", "Abgeschlossen", "Storniert/abgelehnt", "Nicht erschienen", "Stunden (abgeschlossen)", "Geschätzter Wert"],
        rows: rows(d).map((r) => [String(r.mitarbeiter ?? ""), num(r.bestaetigt), num(r.abgeschlossen), num(r.storniert), num(r.nicht_erschienen), hrs(num(r.minuten) * 60), eur(r.geschaetzter_wert_cents)]) }],
    };
    case "standorte": return {
      title, notes: [],
      tables: [{ heading: "Termine je Standort", columns: ["Standort", "Gesamt", "Abgeschlossen", "Storniert/abgelehnt", "Nicht erschienen"],
        rows: rows(d).map((r) => [String(r.standort ?? ""), num(r.gesamt), num(r.abgeschlossen), num(r.storniert), num(r.nicht_erschienen)]) }],
    };
    case "kunden": return {
      title, notes: ["Nur Anzahlen – keine Namen oder Kontaktdaten. Zusammengeführte und anonymisierte Kunden sind ausgenommen."],
      tables: [
        { heading: "Kunden", columns: ["Kennzahl", "Anzahl"], rows: [["Neue Kunden im Zeitraum", num(d.neu)], ["Kunden mit abgeschlossenem Termin", num(d.mit_termin)], ["davon wiederkehrend", num(d.wiederkehrend)], ["Aktive Kundenprofile gesamt", num(d.gesamt_aktiv)]] },
        { heading: "Neue Kunden nach Herkunft", columns: ["Herkunft", "Anzahl"], rows: map(d.quelle, CUSTOMER_SOURCE) },
      ],
    };
    case "arbeitszeit": return {
      title, notes: ["Gearbeitete Zeit = gestempelte Zeit (inkl. genehmigter Korrekturen) abzüglich gestempelter Pausen. Geplante Pausen werden nie automatisch abgezogen."],
      tables: [{ heading: "Arbeitszeit je Mitarbeiter", columns: ["Mitarbeiter", "Arbeitstage", "Gearbeitet (Std.)", "Pausen (Std.)", "Überstunden freigegeben", "Freizeitausgleich", "Korrekturen"],
        rows: rows(d).map((r) => [String(r.mitarbeiter ?? ""), num(r.arbeitstage), hrs(r.gearbeitet_sek), hrs(r.pausen_sek), hrs(r.ueberstunden_freigegeben_sek), hrs(r.freizeitausgleich_sek),
          Object.entries((r.korrekturen ?? {}) as Obj).map(([k, v]) => `${num(v)} ${CORR[k as keyof typeof CORR] ?? k}`).join(", ") || "–"]) }],
    };
    case "abwesenheiten": return {
      title, notes: ["Krankheitstage ohne Angaben zur Erkrankung. Urlaubskonto für das Jahr des Zeitraumendes."],
      tables: [
        { heading: "Abwesenheiten im Zeitraum", columns: ["Mitarbeiter", "Art", "Status", "Anträge", "Tage"],
          rows: rows(d).flatMap((r) => ((r.abwesenheiten ?? []) as Obj[]).map((a) => [String(r.mitarbeiter ?? ""), String(a.art ?? ""), LEAVE_STATUS[a.status as keyof typeof LEAVE_STATUS] ?? String(a.status), num(a.antraege), num(a.tage)])) },
        { heading: "Urlaubskonten", columns: ["Mitarbeiter", "Anspruch", "Genehmigt", "Beantragt", "Rest"],
          rows: rows(d).map((r) => { const b = (r.urlaubskonto ?? {}) as Obj; return [String(r.mitarbeiter ?? ""), b.has_entitlement ? num(b.base_days) + num(b.carried_over_days) + num(b.adjustment_days) : "nicht hinterlegt", num(b.approved_days), num(b.pending_days), b.remaining_days === null || b.remaining_days === undefined ? "–" : num(b.remaining_days)]; }) },
      ],
    };
    case "bewerbungen": return {
      title, notes: ["Nur vollständig eingegangene Bewerbungen, ohne personenbezogene Daten."],
      tables: [
        { heading: "Überblick", columns: ["Kennzahl", "Anzahl"], rows: [["Eingegangene Bewerbungen", num(d.gesamt)], ["Davon eingestellt", num(d.eingestellt)]] },
        { heading: "Nach Status", columns: ["Status", "Anzahl"], rows: map(d.status, APP_STATUS) },
        { heading: "Nach Stelle", columns: ["Stelle", "Anzahl"], rows: ((d.stellen ?? []) as Obj[]).map((s) => [String(s.stelle ?? ""), num(s.anzahl)]) },
      ],
    };
    case "lohn": return {
      title, notes: ["Lohnvorbereitung – vorläufige Bruttowerte zur Prüfung durch die Lohnbuchhaltung. Keine Lohnabrechnung."],
      tables: [
        { heading: "Überblick", columns: ["Kennzahl", "Wert"], rows: [["Vorläufiges Brutto (aktuelle Fassungen)", eur(d.vorlaeufiges_brutto_cents)], ["Prüfung erforderlich", num(d.pruefung_erforderlich)], ...map(d.status, PAY_STATUS).map(([k, v]) => [`Status: ${k}`, v] as Cell[])] },
        { heading: "Je Mitarbeiter und Monat", columns: ["Mitarbeiter", "Monat", "Fassung", "Status", "Bezahlte Stunden", "Vorläufiges Brutto"],
          rows: rows(d).map((r) => [String(r.mitarbeiter ?? ""), month(r.monat), num(r.version), PAY_STATUS[r.status as keyof typeof PAY_STATUS] ?? String(r.status), hrs(r.bezahlte_stunden_sek), eur(r.vorlaeufiges_brutto_cents)]) },
      ],
    };
  }
}
