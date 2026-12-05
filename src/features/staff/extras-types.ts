/** Client-safe types for employee documents, photo, team profile and locations (Step 11). */
export type EmployeeDocument = {
  id: string; kind: string; title: string; mimeType: string; sizeBytes: number; shared: boolean; createdAt: string; archivedAt: string | null; retainUntil: string | null;
};
export type PublicProfile = {
  slug: string; displayName: string; roleLabel: string | null; bio: string | null; specializations: string[]; photoMediaId: string | null;
  sortOrder: number; isVisible: boolean; isBookable: boolean; consentAt: string | null; consentNote: string | null; consentWithdrawnAt: string | null;
};
export type EmployeeExtras = {
  documents: EmployeeDocument[];
  photoPath: string | null;
  homeLocationId: string;
  profile: PublicProfile | null;
  locations: { id: string; name: string; isDefault: boolean }[];
  assigned: string[];
  media: { id: string; alt: string }[];
};
export type OwnDocument = { id: string; kind: string; title: string; sizeBytes: number; createdAt: string };

export const DOCUMENT_KIND_DE: Record<string, string> = { vertrag: "Arbeitsvertrag", vereinbarung: "Vereinbarung", bescheinigung: "Bescheinigung", sonstiges: "Sonstiges" };
export const fmtSize = (b: number) => (b >= 1048576 ? `${(b / 1048576).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
