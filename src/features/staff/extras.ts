import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { EmployeeExtras, OwnDocument } from "./extras-types";

/**
 * Step-11 employee data: private documents, internal photo, team profile with consent,
 * locations. Read with the user's session (RLS: managers with MFA; employees only their
 * own shared documents).
 */
type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : null);

export async function getEmployeeExtras(id: string): Promise<EmployeeExtras> {
  const sb = await createSupabaseServerClient();
  const [docs, emp, prof, locs, assigned, media] = await Promise.all([
    sb.from("employee_documents").select("*").eq("employee_id", id).order("created_at", { ascending: false }),
    sb.from("employees").select("photo_path, home_location_id").eq("id", id).maybeSingle(),
    sb.from("employee_public_profiles").select("*").eq("employee_id", id).maybeSingle(),
    sb.from("locations").select("id, name, is_default").eq("is_active", true).order("is_default", { ascending: false }),
    sb.from("employee_locations").select("location_id").eq("employee_id", id),
    sb.from("media_assets").select("id, alt").order("sort_order"),
  ]);
  if (docs.error || emp.error) throw new Error("Daten konnten nicht geladen werden (Mitarbeiter).");
  const p = prof.data as Row | null;
  return {
    documents: ((docs.data ?? []) as Row[]).map((d) => ({
      id: d.id as string, kind: d.kind as string, title: d.title as string, mimeType: d.mime_type as string, sizeBytes: Number(d.size_bytes),
      shared: d.shared_with_employee === true, createdAt: d.created_at as string, archivedAt: s(d.archived_at), retainUntil: s(d.retain_until),
    })),
    photoPath: s((emp.data as Row | null)?.photo_path),
    homeLocationId: ((emp.data as Row | null)?.home_location_id as string) ?? "",
    profile: p ? {
      slug: p.slug as string, displayName: p.display_name as string, roleLabel: s(p.role_label), bio: s(p.bio), specializations: (p.specializations as string[]) ?? [],
      photoMediaId: s(p.photo_media_id), sortOrder: Number(p.sort_order ?? 0), isVisible: p.is_visible === true, isBookable: p.is_bookable === true,
      consentAt: s(p.consent_at), consentNote: s(p.consent_note), consentWithdrawnAt: s(p.consent_withdrawn_at),
    } : null,
    locations: ((locs.data ?? []) as Row[]).map((l) => ({ id: l.id as string, name: l.name as string, isDefault: l.is_default === true })),
    assigned: ((assigned.data ?? []) as Row[]).map((a) => a.location_id as string),
    media: ((media.data ?? []) as Row[]).map((m) => ({ id: m.id as string, alt: m.alt as string })),
  };
}

/** The signed-in employee's documents that were explicitly shared with them. */
export async function getOwnDocuments(employeeId: string): Promise<OwnDocument[]> {
  const sb = await createSupabaseServerClient();
  const { data, error } = await sb.from("employee_documents").select("id, kind, title, size_bytes, created_at")
    .eq("employee_id", employeeId).eq("shared_with_employee", true).is("archived_at", null).order("created_at", { ascending: false });
  if (error) throw new Error("Dokumente konnten nicht geladen werden.");
  return ((data ?? []) as Row[]).map((d) => ({ id: d.id as string, kind: d.kind as string, title: d.title as string, sizeBytes: Number(d.size_bytes), createdAt: d.created_at as string }));
}
