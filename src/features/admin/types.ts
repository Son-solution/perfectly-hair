/** Client-safe types of the connected administration pages (Step 11). */

export type LocationRow = {
  id: string; slug: string; name: string; isDefault: boolean; isActive: boolean; timezone: string;
  street: string | null; postalCode: string | null; city: string | null; country: string;
  phoneDisplay: string | null; phoneE164: string | null; email: string | null;
  holidayRegion: string | null; closedOnPublicHolidays: boolean | null;
};
export type HourRow = { id: string; locationId: string; weekday: number; opens: string; closes: string };
export type ExceptionRow = { id: string; locationId: string; startsOn: string; endsOn: string; kind: "closed" | "special_hours"; label: string; note: string | null; hours: { opens: string; closes: string }[] };
export type HolidayRow = { regionCode: string; date: string; name: string; source: "statutory" | "manual" };
export type BookingRow = {
  locationId: string; mode: "REQUEST_ONLY" | "ONLINE_ONLY" | "BOTH" | "DISABLED"; onlineBookingActive: boolean;
  approvalMode: string | null; cancellationPolicy: string | null;
  requestMinLeadDays: number; requestMaxDaysAhead: number; requestMinMinutesBeforeClosing: number;
  walkInEnabled: boolean; walkInTitle: string | null; walkInText: string | null; walkInBookingNotice: string | null;
  privacyNoticeVersion: string | null;
};
export type AudienceRule = { locationId: string; audience: "herren" | "damen" | "kinder"; requestsEnabled: boolean };
export type WalkInRule = { locationId: string; audience: "herren" | "damen" | "kinder"; weekday: number };
export type TypeRow = { key: string; label: string; sortOrder: number; isActive: boolean };
export type AbsenceTypeRow = TypeRow & { deductsVacation: boolean; requiresApproval: boolean; isSick: boolean; allowsPartial: boolean; creditsWorkingTime: boolean | null };
export type BusinessRow = {
  name: string; shortName: string; tagline: string | null; description: string | null; social: { label: string; href: string }[];
  bookingsEnabled: boolean; ownerName: string | null; vatId: string | null; chamber: string | null; registrationNumber: string | null;
};
export type AttendanceRules = {
  lateToleranceMin: number; earlyToleranceMin: number; openSessionAlertMin: number; creditPublicHolidays: boolean; creditSalonClosures: boolean;
  dailyLimitMin: number; dailyMaxMin: number; averagingWeeks: number; breakAfter6hMin: number; breakAfter9hMin: number; restPeriodMin: number;
};
export type PayrollRules = { dualApprovalRequired: boolean; singleAdminMode: boolean; singleAdminReason: string | null } | null;
export type RecruitmentRules = { unsolicitedEnabled: boolean; privacyNoticeVersion: string | null; retentionMonths: number | null; retentionApprovedAt: string | null; keepOnFileMonths: number | null };
export type RetentionRules = { customersMonths: number | null; attendanceYears: number | null; payrollYears: number | null; documentsYears: number | null; contentVersionsMonths: number | null; note: string | null; approvedAt: string | null };
export type PrivacyVersion = { id: string; scope: "anfrage" | "bewerbung"; version: string; summary: string | null; legalReviewed: boolean; createdAt: string; activatedAt: string | null };
export type CommunicationRules = { staffToStaff: boolean; messageRetentionMonths: number | null; notificationRetentionMonths: number | null };

export type SettingsBundle = {
  business: BusinessRow;
  locations: LocationRow[];
  hours: HourRow[];
  exceptions: ExceptionRow[];
  holidays: HolidayRow[];
  booking: BookingRow[];
  audienceRules: AudienceRule[];
  walkIn: WalkInRule[];
  employmentTypes: TypeRow[];
  absenceTypes: AbsenceTypeRow[];
  attendance: AttendanceRules | null;
  payroll: PayrollRules;
  recruitment: RecruitmentRules | null;
  retention: RetentionRules | null;
  privacy: PrivacyVersion[];
  communication: CommunicationRules | null;
  regions: { code: string; name: string }[];
};

export type UserRow = {
  userId: string; email: string; role: "super_admin" | "admin" | "staff"; isActive: boolean; deactivatedReason: string | null;
  employeeId: string | null; employeeName: string | null; invitationAccepted: boolean; lastSignInAt: string | null; mfaEnrolled: boolean;
  overrides: { permission: string; effect: "grant" | "revoke"; reason: string; created_at: string }[] | null; createdAt: string;
};
export type PermissionRow = { key: string; label: string; isSensitive: boolean; superAdminOnly: boolean };
export type HistoryRow = { occurredAt: string; actor: string; action: string; table: string; fields: string[] | null; oldData: Record<string, unknown> | null; newData: Record<string, unknown> | null; reason: string | null };

export const WEEKDAYS = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"] as const;
export const AUDIENCE_DE = { herren: "Herren", damen: "Damen", kinder: "Kinder" } as const;
export const ROLE_DE = { super_admin: "Super-Admin", admin: "Admin", staff: "Mitarbeiter" } as const;
export const MODE_DE = { REQUEST_ONLY: "Nur Terminanfrage", ONLINE_ONLY: "Nur Online-Buchung", BOTH: "Anfrage und Online-Buchung", DISABLED: "Keine Online-Anfragen" } as const;
