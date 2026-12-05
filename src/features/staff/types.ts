/** Employee / schedule / leave view models (client-safe). Values come from the database. */

export type EmploymentStatus = "active" | "suspended" | "terminated";
export const EMPLOYMENT_STATUS_LABEL: Record<EmploymentStatus, string> = { active: "Aktiv", suspended: "Ruhend", terminated: "Beendet" };

export type LeaveStatus = "beantragt" | "genehmigt" | "abgelehnt" | "storniert";
export const LEAVE_STATUS_LABEL: Record<LeaveStatus, string> = { beantragt: "Beantragt", genehmigt: "Genehmigt", abgelehnt: "Abgelehnt", storniert: "Storniert" };

export type DayPart = "ganztags" | "vormittags" | "nachmittags";
export const DAY_PART_LABEL: Record<DayPart, string> = { ganztags: "Ganztägig", vormittags: "Vormittags", nachmittags: "Nachmittags" };

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export const WEEKDAY_LABEL: Record<number, string> = { 1: "Montag", 2: "Dienstag", 3: "Mittwoch", 4: "Donnerstag", 5: "Freitag", 6: "Samstag", 7: "Sonntag" };

export type Option = { key: string; label: string };
export type AbsenceType = Option & { deductsVacation: boolean; requiresApproval: boolean; isSick: boolean; allowsPartial: boolean };

export type Account = {
  userId: string;
  role: "super_admin" | "admin" | "staff";
  active: boolean;
  invitationAccepted: boolean;
  lastSignInAt: string | null;
};

export type StaffEmployee = {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  position: string | null;
  employmentType: string | null;
  employmentStart: string | null;
  employmentEnd: string | null;
  status: EmploymentStatus;
  terminationReason: string | null;
  archivedAt: string | null;
  contractHoursWeek: number | null;
  vacationDaysYear: number | null;
  audiences: string[];
  account: Account | null;
};

export type PlannedBreak = { starts: string; ends: string };
export type Shift = { weekday: number; starts: string; ends: string; breakMinutes: number; breaks?: PlannedBreak[]; locationId?: string | null };
export type ScheduleVersion = { id: string; validFrom: string; validTo: string | null; note: string | null; shifts: Shift[] };
export type ScheduleException = { id: string; date: string; isDayOff: boolean; note: string | null; shifts: { starts: string; ends: string; breaks: PlannedBreak[] }[] };

export type Balance = {
  year: number;
  hasEntitlement: boolean;
  baseDays: number | null;
  carriedOverDays: number;
  adjustmentDays: number;
  approvedDays: number;
  pendingDays: number;
  remainingDays: number | null;
};

export type LeaveRequestView = {
  id: string;
  employeeId: string;
  employeeName?: string;
  type: string;
  typeLabel: string;
  startsOn: string;
  endsOn: string;
  dayPart: DayPart;
  days: number;
  status: LeaveStatus;
  note: string | null;
  decisionNote: string | null;
  createdAt: string;
};

export type HistoryEntry = { at: string; changes: Record<string, { von: unknown; zu: unknown }>; reason: string | null };
export type NoteEntry = { id: string; at: string; text: string };

export type PlannedDay = {
  day: string;
  shifts: { starts: string; ends: string; breakMinutes: number }[];
  /** exact planned breaks (plan only; actual breaks are stamped) */
  breaks: { starts: string; ends: string }[];
  salonClosed: boolean;
  absence: string | null;
  absenceStatus: LeaveStatus | null;
};

export const HISTORY_FIELD_LABEL: Record<string, string> = {
  employment_type: "Beschäftigungsart",
  employment_status: "Status",
  employment_start: "Eintritt",
  employment_end: "Austritt",
  contract_hours_week: "Wochenstunden (Vertrag)",
  vacation_days_year: "Urlaubstage/Jahr (Vertrag)",
  position: "Position",
  home_location_id: "Stammstandort",
  archived_at: "Archiviert",
};

export const hhmm = (t: string | null | undefined) => (t ?? "").slice(0, 5);
