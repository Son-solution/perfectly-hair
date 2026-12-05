/** Payroll preparation types, labels, formatting (neutral module). Money = integer cents. */

export type PayrollStatus = "entwurf" | "in_pruefung" | "freigegeben" | "abgeschlossen" | "exportiert";
export type ItemKind = "leistungsbonus" | "provision" | "sonderzahlung" | "sonstige_zulage" | "korrektur_vorperiode" | "vorschuss" | "abzug" | "sonstige_netto";

export const STATUS_DE: Record<PayrollStatus, string> = {
  entwurf: "Entwurf", in_pruefung: "In Prüfung", freigegeben: "Freigegeben", abgeschlossen: "Abgeschlossen", exportiert: "Exportiert",
};
export const ITEM_DE: Record<ItemKind, string> = {
  leistungsbonus: "Leistungsbonus", provision: "Provision", sonderzahlung: "Sonderzahlung", sonstige_zulage: "Sonstige Zulage",
  korrektur_vorperiode: "Korrektur Vorperiode (brutto)", vorschuss: "Vorschuss (bereits ausgezahlt, netto)", abzug: "Abzug (netto, mit Rechtsgrundlage)",
  sonstige_netto: "Sonstige Nettoposition",
};
export const GROSS_KINDS: ItemKind[] = ["leistungsbonus", "provision", "sonderzahlung", "sonstige_zulage", "korrektur_vorperiode"];
export const WARN_DE: Record<string, string> = {
  ZEITKONTO_NICHT_ABGESCHLOSSEN: "Arbeitszeitkonto nicht abgeschlossen",
  KEINE_VERGUETUNG: "Keine Vergütungsvereinbarung hinterlegt",
  VERGUETUNG_UNVOLLSTAENDIG: "Vergütung deckt nicht den ganzen Beschäftigungszeitraum ab",
  VERGUETUNGSART_GEWECHSELT: "Vergütungsart im Monat gewechselt – prüfen",
  ABWEICHUNG_ZEITKONTO: "Bezahlte Stunden weichen vom abgeschlossenen Zeitkonto ab",
  MINDESTLOHN_UNTERSCHRITTEN: "Mindestlohn unterschritten – prüfen",
  MINDESTLOHN_AUSNAHME_PRUEFEN: "Unter Mindestlohn – Ausnahme (Ausbildung) prüfen",
  ANTEILIG: "Anteilige Berechnung nach Kalendertagen (Annahme, prüfen)",
  NEGATIVER_SALDO_KEINE_KUERZUNG: "Negativer Zeitsaldo – keine Kürzung des Festgehalts",
  UEBERSTUNDEN_OHNE_VEREINBARUNG: "Freigegebene Überstunden ohne Vergütungsvereinbarung (bleiben im Zeitkonto)",
  POSTEN_UNGENEHMIGT: "Nicht freigegebene Posten",
  FACHLICHE_PRUEFUNG: "Zur Prüfung durch die Lohnbuchhaltung (Abzug/Korrektur)",
};
export const BLOCKING = ["ZEITKONTO_NICHT_ABGESCHLOSSEN", "KEINE_VERGUETUNG", "VERGUETUNG_UNVOLLSTAENDIG", "POSTEN_UNGENEHMIGT", "ABWEICHUNG_ZEITKONTO"];
export const ACK_REQUIRED = ["MINDESTLOHN_UNTERSCHRITTEN", "MINDESTLOHN_AUSNAHME_PRUEFEN", "FACHLICHE_PRUEFUNG"];

/** Integer cents → "1.234,56 €" (string arithmetic only). */
export function eur(cents: number | null | undefined, signed = false): string {
  if (cents === null || cents === undefined) return "–";
  const neg = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const euros = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const s = `${euros},${String(abs % 100).padStart(2, "0")} €`;
  return neg ? `−${s}` : signed && cents > 0 ? `+${s}` : s;
}
/** Integer cents → "1234,56" (for CSV/accountant files). */
export const eurPlain = (cents: number) => `${cents < 0 ? "-" : ""}${Math.floor(Math.abs(cents) / 100)},${String(Math.abs(cents) % 100).padStart(2, "0")}`;
/** "12,50" / "12.50" → 1250 cents (string parsing, no float). Null when invalid. */
export function parseEuroToCents(v: string): number | null {
  const m = v.trim().replace(/\s|€/g, "").match(/^(-?)(\d{1,7})(?:[.,](\d{1,2}))?$/);
  if (!m) return null;
  const cents = Number(m[2]) * 100 + Number((m[3] ?? "0").padEnd(2, "0"));
  return m[1] ? -cents : cents;
}
export const hours = (sec: number) => { const m = Math.floor(Math.abs(sec) / 60); return `${sec < 0 ? "−" : ""}${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`; };
export const monthLabel = (m: string) => new Date(`${m.slice(0, 7)}-01T12:00:00Z`).toLocaleDateString("de-DE", { timeZone: "UTC", month: "long", year: "numeric" });

export type PayrollRecord = {
  id: string; employeeId: string; employeeName: string; month: string; version: number; status: PayrollStatus; payType: "stundenlohn" | "festgehalt" | null;
  hourlyRateCents: number | null; monthlySalaryCents: number | null; overtimeRateCents: number | null; contractSecondsMonth: number | null;
  scheduledSec: number; workedSec: number; creditedSec: number; payableSec: number; approvedOvertimeSec: number; overtimePaidSec: number; balanceSec: number;
  baseCents: number; overtimeCents: number; grossItemsCents: number; preliminaryGrossCents: number; advancesCents: number; deductionsCents: number; otherNetCents: number;
  groups: Record<string, unknown>[]; warnings: string[]; reviewRequired: boolean; reviewReason: string | null;
  preparedBy: string | null; approvedBy: string | null; secondApprovedBy: string | null; approvalNote: string | null;
  finalizedAt: string | null; exportedAt: string | null; releasedAt: string | null; supersededAt: string | null; reopenReason: string | null; calculatedAt: string | null;
};
export type PayrollItem = {
  id: string; employeeId: string; month: string; kind: ItemKind; amountCents: number; reason: string; legalBasis: string | null; needsReview: boolean;
  visible: boolean; internalNote: string | null; createdBy: string | null; approvedAt: string | null; approvedBy: string | null; voidedAt: string | null; voidReason: string | null;
};
export type Compensation = {
  id: string; validFrom: string; validTo: string | null; payType: "stundenlohn" | "festgehalt"; hourlyRateCents: number | null; monthlySalaryCents: number | null;
  overtimeRateCents: number | null; contractSecondsMonth: number | null; reference: string | null; note: string | null;
};
export type MySummary = {
  id: string; month: string; version: number; payType: string | null; hourlyRateCents: number | null; monthlySalaryCents: number | null;
  scheduledSec: number; workedSec: number; creditedSec: number; payableSec: number; overtimePaidSec: number; overtimeCents: number; baseCents: number;
  grossItemsCents: number; preliminaryGrossCents: number; advancesCents: number; deductionsCents: number; releasedAt: string | null;
  items: { kind: ItemKind; amountCents: number; reason: string }[];
};
