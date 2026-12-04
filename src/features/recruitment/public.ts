import "server-only";
import { connection } from "next/server";
import { createSupabasePublicClient } from "@/lib/supabase/public";
import type { PublicCareerState } from "./types";

/**
 * Public data for the website, read with the ANONYMOUS key at request time (RLS shows only
 * published, current vacancies). Any failure → null: the forms then stay in their inactive
 * "nothing is sent" state instead of guessing.
 */
export async function getPublicCareerState(): Promise<PublicCareerState | null> {
  await connection();
  try {
    const sb = createSupabasePublicClient();
    const [settings, vacancies, types] = await Promise.all([
      sb.from("recruitment_settings").select("unsolicited_enabled, privacy_notice_version, keep_on_file_months").maybeSingle(),
      sb.from("job_vacancies").select("id, title, description, requirements, employment_type, deadline, sort_order").order("sort_order").order("title"),
      sb.from("employment_types").select("key, label"),
    ]);
    if (settings.error || vacancies.error || !settings.data) return null;
    const labels = new Map((types.data ?? []).map((t) => [t.key as string, t.label as string]));
    return {
      privacyVersion: (settings.data.privacy_notice_version as string | null) ?? null,
      unsolicited: settings.data.unsolicited_enabled === true,
      keepOnFileMonths: (settings.data.keep_on_file_months as number | null) ?? null,
      vacancies: (vacancies.data ?? []).map((v) => ({
        id: v.id as string, title: v.title as string, description: (v.description as string) ?? "", requirements: (v.requirements as string) ?? "",
        employmentLabel: v.employment_type ? labels.get(v.employment_type as string) ?? null : null, deadline: (v.deadline as string | null) ?? null,
      })),
    };
  } catch {
    return null;
  }
}

/** Privacy-notice version for public appointment requests (null = not configured → form inactive). */
export async function getBookingPrivacyVersion(): Promise<string | null> {
  await connection();
  try {
    const { data } = await createSupabasePublicClient().from("booking_settings").select("privacy_notice_version").limit(1).maybeSingle();
    return (data?.privacy_notice_version as string | null | undefined) ?? null;
  } catch {
    return null;
  }
}
