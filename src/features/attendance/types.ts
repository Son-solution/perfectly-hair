/** Attendance types, labels and formatting (neutral module: usable from server and client code). */

export type ClockState = "aus" | "arbeitet" | "pause";
export type AttendanceState = { state: ClockState; sessionStartedAt: string | null; breakStartedAt: string | null; serverNow: string };

export type DayRow = {
  day: string; scheduledSec: number; shiftStart: string | null; shiftEnd: string | null; grossSec: number; breakSec: number; netSec: number;
  creditedSec: number; creditReason: string | null; firstIn: string | null; lastOut: string | null; lateSec: number; earlySec: number;
  openSession: boolean; warnings: string[];
};
export type SessionRow = {
  id: string; employeeId: string; start: string; end: string | null; originalStart: string; originalEnd: string | null; corrected: boolean;
  source: "stempel" | "korrektur"; voided: boolean; breaks: { id: string; start: string; end: string | null; corrected: boolean; voided: boolean }[];
};
export type CorrectionKind = "sitzung_aendern" | "sitzung_neu" | "sitzung_entfernen" | "pause_aendern" | "pause_neu" | "pause_entfernen";
export type CorrectionRow = {
  id: string; employeeId: string; employeeName: string | null; kind: CorrectionKind; workDate: string; proposedStart: string | null; proposedEnd: string | null;
  reason: string; status: "offen" | "genehmigt" | "abgelehnt" | "zurueckgezogen"; requestedAt: string; decidedAt: string | null; decisionNote: string | null;
  sessionId: string | null; breakId: string | null;
};
export type MonthSummary = {
  month: string; status: "offen" | "abgeschlossen"; scheduledSec: number; workedSec: number; breakSec: number; creditedSec: number; adjustmentsSec: number;
  approvedOvertimeSec: number; balanceSec: number; carriedInSec: number; cumulativeSec: number; payableBasisSec: number; lateDays: number;
  openSessions: number; warnings: string[]; closedAt: string | null;
};
export type BoardRow = {
  employeeId: string; name: string; state: ClockState; sessionStartedAt: string | null; breakStartedAt: string | null; shiftStart: string | null;
  late: boolean; missingCheckout: boolean; workedTodaySec: number; locationId: string | null;
};
export type Adjustment = { id: string; kind: "korrektur" | "freizeitausgleich" | "ueberstunden_freigabe"; seconds: number; reason: string; createdAt: string };
export type AttendanceSettings = {
  dailyLimitMin: number; dailyMaxMin: number; averagingWeeks: number; breakAfter6hMin: number; breakAfter9hMin: number; breakMinSegmentMin: number;
  maxContinuousMin: number; restPeriodMin: number; lateToleranceMin: number; earlyToleranceMin: number; openSessionAlertMin: number;
  creditPublicHolidays: boolean; creditSalonClosures: boolean;
};

export const STATE_DE: Record<ClockState, string> = { aus: "Nicht eingestempelt", arbeitet: "Bei der Arbeit", pause: "In Pause" };
export const KIND_DE: Record<CorrectionKind, string> = {
  sitzung_aendern: "Arbeitszeit ändern", sitzung_neu: "Arbeitszeit nachtragen", sitzung_entfernen: "Arbeitszeit entfernen",
  pause_aendern: "Pause ändern", pause_neu: "Pause nachtragen", pause_entfernen: "Pause entfernen",
};
export const CORR_STATUS_DE: Record<CorrectionRow["status"], string> = { offen: "Offen", genehmigt: "Genehmigt", abgelehnt: "Abgelehnt", zurueckgezogen: "Zurückgezogen" };
export const ADJ_DE: Record<Adjustment["kind"], string> = { korrektur: "Korrekturbuchung", freizeitausgleich: "Freizeitausgleich", ueberstunden_freigabe: "Überstunden freigegeben" };
/** Compliance warnings (ArbZG/JArbSchG). Warnings never change recorded times. */
export const WARN_DE: Record<string, string> = {
  TAGESGRENZE: "Über 8 Std. – nur mit Ausgleich im Ausgleichszeitraum zulässig (§ 3 ArbZG)",
  HOECHSTGRENZE: "Höchstarbeitszeit überschritten",
  PAUSE_ZU_KURZ: "Gesetzliche Pause nicht erreicht (§ 4 ArbZG, Abschnitte ab 15 Min.)",
  OHNE_PAUSE_ZU_LANG: "Mehr als 6 Std. ohne Pause (§ 4 ArbZG)",
  RUHEZEIT: "Ruhezeit unter 11 Std. (§ 5 ArbZG)",
  SONNTAG: "Sonntagsarbeit (§ 9 ArbZG prüfen)",
  FEIERTAG: "Feiertagsarbeit (§ 9 ArbZG prüfen)",
  AUSSTEMPELN_FEHLT: "Ausstempeln fehlt",
  INDIVIDUELLE_REGELUNG: "Individuelle Regelung – manuell prüfen",
  DURCHSCHNITT: "Durchschnitt über 8 Std. pro Werktag im Ausgleichszeitraum",
};
export const PROFILE_DE: Record<string, string> = { standard: "Standard (ArbZG)", jugendarbeitsschutz: "Jugendarbeitsschutz (JArbSchG)", individuell: "Individuelle Regelung" };

/** Seconds → "h:mm" (whole minutes, rounded DOWN; authoritative values stay in seconds). */
export function fmtSec(sec: number | null | undefined, signed = false): string {
  if (sec === null || sec === undefined) return "–";
  const neg = sec < 0;
  const m = Math.floor(Math.abs(sec) / 60);
  const s = `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
  return neg ? `−${s}` : signed ? `+${s}` : s;
}
const berlinTime = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const berlinDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" });
export const timeOf = (iso: string | null) => (iso ? berlinTime.format(new Date(iso)) : "–");
export const dateOf = (iso: string) => berlinDate.format(new Date(iso));
export const dayLabel = (d: string, o: Intl.DateTimeFormatOptions = { weekday: "short", day: "2-digit", month: "2-digit" }) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE", { timeZone: "UTC", ...o });
/** Local Berlin date + time (HH:MM) → ISO instant (DST-correct, computed via the offset of that moment). */
export function berlinToIso(date: string, time: string): string {
  const guess = new Date(`${date}T${time}:00Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(guess).map((p) => [p.type, p.value]));
  const asLocal = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return new Date(guess.getTime() - (asLocal - guess.getTime())).toISOString();
}
