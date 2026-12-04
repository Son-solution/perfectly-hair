import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type {
  ApplicationDetail, ApplicationRow, ApplicationStatus, RecruitmentSettings, RecruitmentStats, RetentionCandidate, VacancyRow, VacancyStatus,
} from "./types";

/**
 * Recruitment data for the admin dashboard. Always the signed-in user's session: the database
 * shows applications only with applications.manage (+MFA). CV files are never listed here; they
 * are opened through /api/bewerbungen/lebenslauf (logged access).
 */
type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : null);

const toRow = (r: Row): ApplicationRow => ({
  id: r.id as string, reference: r.reference as string, vacancyId: s(r.vacancy_id), vacancyTitle: r.vacancy_title as string,
  firstName: r.first_name as string, lastName: r.last_name as string, email: r.email as string, status: r.status as ApplicationStatus,
  hasCv: r.has_cv === true || typeof r.cv_path === "string", scan: s(r.cv_scan_status), interviewAt: s(r.interview_at), receivedAt: r.received_at as string,
  keepOnFile: r.keep_on_file === true || (typeof r.keep_on_file_consent_at === "string" && !r.keep_on_file_withdrawn_at), employeeId: s(r.employee_id),
});

export async function searchApplications(f: { query: string; status: string; vacancy: string; page: number; pageSize?: number }) {
  const supabase = await createSupabaseServerClient();
  const size = f.pageSize ?? 25;
  const { data } = await supabase.rpc("search_applications", {
    p_query: f.query || null, p_status: f.status || null, p_vacancy: f.vacancy || null, p_limit: size, p_offset: (f.page - 1) * size,
  });
  const rows = (data ?? []) as Row[];
  return { total: rows.length ? Number(rows[0].total) : 0, applications: rows.map(toRow) };
}

export async function getApplication(id: string): Promise<ApplicationDetail | null> {
  const supabase = await createSupabaseServerClient();
  const { data: a } = await supabase.from("job_applications").select("*").eq("id", id).maybeSingle();
  if (!a) return null;
  const [notes, events] = await Promise.all([
    supabase.from("job_application_notes").select("id, text, created_at").eq("application_id", id).order("created_at", { ascending: false }),
    supabase.from("job_application_events").select("at, action, from_status, to_status, note").eq("application_id", id).order("at"),
  ]);
  const r = a as Row;
  return {
    ...toRow(r),
    phone: r.phone as string, employment: s(r.employment_preference), experience: s(r.experience), message: s(r.message),
    privacyVersion: r.privacy_notice_version as string, privacyAcceptedAt: r.privacy_accepted_at as string,
    keepOnFileConsentAt: s(r.keep_on_file_consent_at), keepOnFileWithdrawnAt: s(r.keep_on_file_withdrawn_at),
    cvSize: r.cv_size === null ? null : Number(r.cv_size), interviewNote: s(r.interview_note), decidedAt: s(r.decided_at),
    erasureRequestedAt: s(r.erasure_requested_at),
    notes: ((notes.data ?? []) as Row[]).map((n) => ({ id: n.id as string, text: n.text as string, at: n.created_at as string })),
    events: ((events.data ?? []) as Row[]).map((e) => ({
      at: e.at as string, action: e.action as string, from: (e.from_status as ApplicationStatus | null) ?? null,
      to: (e.to_status as ApplicationStatus | null) ?? null, note: s(e.note),
    })),
  };
}

export async function getRecruitmentOverview() {
  const supabase = await createSupabaseServerClient();
  const [vacancies, counts, settings, stats, types, retention] = await Promise.all([
    supabase.from("job_vacancies").select("*").order("sort_order").order("created_at", { ascending: false }),
    supabase.from("job_applications").select("vacancy_id"),
    supabase.from("recruitment_settings").select("*").maybeSingle(),
    supabase.rpc("recruitment_stats"),
    supabase.from("employment_types").select("key, label, is_active").order("sort_order"),
    supabase.rpc("application_retention_candidates", { p_months: 6 }),
  ]);
  const perVacancy = new Map<string, number>();
  for (const c of (counts.data ?? []) as Row[]) if (c.vacancy_id) perVacancy.set(c.vacancy_id as string, (perVacancy.get(c.vacancy_id as string) ?? 0) + 1);
  const st = (settings.data ?? {}) as Row;
  const raw = (stats.data ?? {}) as Row;
  return {
    vacancies: ((vacancies.data ?? []) as Row[]).map((v): VacancyRow => ({
      id: v.id as string, title: v.title as string, description: (v.description as string) ?? "", requirements: (v.requirements as string) ?? "",
      employmentType: s(v.employment_type), status: v.status as VacancyStatus, isPublic: v.is_public === true, publishedAt: s(v.published_at),
      deadline: s(v.deadline), sortOrder: Number(v.sort_order ?? 0), applications: perVacancy.get(v.id as string) ?? 0,
    })),
    settings: {
      unsolicited: st.unsolicited_enabled === true, privacyVersion: s(st.privacy_notice_version),
      retentionMonths: st.retention_months === null || st.retention_months === undefined ? null : Number(st.retention_months),
      retentionApprovedAt: s(st.retention_approved_at),
      keepOnFileMonths: st.keep_on_file_months === null || st.keep_on_file_months === undefined ? null : Number(st.keep_on_file_months),
    } satisfies RecruitmentSettings,
    stats: {
      byStatus: (raw.by_status ?? {}) as RecruitmentStats["byStatus"], last30: Number(raw.last_30_days ?? 0), openVacancies: Number(raw.open_vacancies ?? 0),
      interviewsUpcoming: Number(raw.interviews_upcoming ?? 0), incomplete: Number(raw.incomplete ?? 0),
    } satisfies RecruitmentStats,
    employmentTypes: ((types.data ?? []) as Row[]).filter((t) => t.is_active).map((t) => ({ key: t.key as string, label: t.label as string })),
    retention: ((retention.data ?? []) as Row[]).map((r): RetentionCandidate => ({
      id: r.id as string, reference: r.reference as string, status: r.status as ApplicationStatus, decidedAt: r.decided_at as string,
      dueAt: r.due_at as string, keepOnFile: r.keep_on_file === true, approved: r.period_approved === true,
    })),
  };
}

/** Counts for navigation badges / overview (recruiters only; others get zeros from RLS). */
export async function countNewApplications(): Promise<number> {
  const supabase = await createSupabaseServerClient();
  const { count } = await supabase.from("job_applications").select("id", { count: "exact", head: true }).eq("status", "neu");
  return count ?? 0;
}
