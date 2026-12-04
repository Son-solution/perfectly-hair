/** Shared recruitment types and labels (neutral module: usable from server and client code). */

export type PublicVacancy = { id: string; title: string; description: string; requirements: string; employmentLabel: string | null; deadline: string | null };
export type PublicCareerState = { privacyVersion: string | null; unsolicited: boolean; keepOnFileMonths: number | null; vacancies: PublicVacancy[] };

export type ApplicationStatus = "neu" | "in_pruefung" | "gespraech" | "angenommen" | "abgelehnt" | "zurueckgezogen" | "archiviert";
export const APPLICATION_STATUS_DE: Record<ApplicationStatus, string> = {
  neu: "Neu", in_pruefung: "In Prüfung", gespraech: "Gespräch", angenommen: "Angenommen", abgelehnt: "Abgelehnt",
  zurueckgezogen: "Zurückgezogen", archiviert: "Archiviert",
};
/** Mirrors private.application_transition_ok in the database (the database decides). */
export const NEXT_STATUS: Record<ApplicationStatus, ApplicationStatus[]> = {
  neu: ["in_pruefung", "gespraech", "abgelehnt", "zurueckgezogen"],
  in_pruefung: ["gespraech", "angenommen", "abgelehnt", "zurueckgezogen"],
  gespraech: ["in_pruefung", "angenommen", "abgelehnt", "zurueckgezogen"],
  angenommen: ["archiviert", "zurueckgezogen"],
  abgelehnt: ["archiviert"],
  zurueckgezogen: ["archiviert"],
  archiviert: [],
};

export type VacancyStatus = "entwurf" | "veroeffentlicht" | "geschlossen" | "archiviert";
export const VACANCY_STATUS_DE: Record<VacancyStatus, string> = { entwurf: "Entwurf", veroeffentlicht: "Veröffentlicht", geschlossen: "Geschlossen", archiviert: "Archiviert" };

export const SCAN_DE: Record<string, string> = {
  ungeprueft: "Formal geprüft · nicht auf Schadsoftware gescannt",
  verdaechtig: "Quarantäne · aktive Inhalte erkannt",
  freigegeben: "Nach Prüfung freigegeben",
};

export const EVENT_DE: Record<string, string> = {
  eingegangen: "Eingegangen", status: "Status geändert", gespraech_geplant: "Gespräch geplant", gespraech_abgesagt: "Gespräch abgesagt",
  einwilligung_widerrufen: "Einwilligung widerrufen", lebenslauf_freigegeben: "Lebenslauf freigegeben", uebernommen: "Als Mitarbeiter übernommen",
};

export type ApplicationRow = {
  id: string; reference: string; vacancyId: string | null; vacancyTitle: string; firstName: string; lastName: string; email: string;
  status: ApplicationStatus; hasCv: boolean; scan: string | null; interviewAt: string | null; receivedAt: string; keepOnFile: boolean; employeeId: string | null;
};
export type ApplicationDetail = ApplicationRow & {
  phone: string; employment: string | null; experience: string | null; message: string | null;
  privacyVersion: string; privacyAcceptedAt: string; keepOnFileConsentAt: string | null; keepOnFileWithdrawnAt: string | null;
  cvSize: number | null; interviewNote: string | null; decidedAt: string | null; erasureRequestedAt: string | null;
  notes: { id: string; text: string; at: string }[];
  events: { at: string; action: string; from: ApplicationStatus | null; to: ApplicationStatus | null; note: string | null }[];
};
export type VacancyRow = {
  id: string; title: string; description: string; requirements: string; employmentType: string | null; status: VacancyStatus;
  isPublic: boolean; publishedAt: string | null; deadline: string | null; sortOrder: number; applications: number;
};
export type RecruitmentSettings = {
  unsolicited: boolean; privacyVersion: string | null; retentionMonths: number | null; retentionApprovedAt: string | null; keepOnFileMonths: number | null;
};
export type RecruitmentStats = { byStatus: Partial<Record<ApplicationStatus, number>>; last30: number; openVacancies: number; interviewsUpcoming: number; incomplete: number };
export type RetentionCandidate = { id: string; reference: string; status: ApplicationStatus; decidedAt: string; dueAt: string; keepOnFile: boolean; approved: boolean };
