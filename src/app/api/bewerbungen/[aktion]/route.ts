import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { PostgrestError } from "@supabase/supabase-js";
import { authEnabled } from "@/features/auth/config";
import { requireApi } from "@/features/auth/guards";
import { forbiddenOrigin, json, sameOrigin } from "@/features/auth/http";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { loadAuthContext } from "@/features/auth/session";
import type { Permission } from "@/features/dashboard/permissions";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Recruitment actions for the admin dashboard (JSON POST). Authorization twice: here
 * (applications.manage + MFA from the database) and in the database (RPCs, RLS, column grants,
 * transition guard). Storage deletions run with the acting user's session; the storage policy
 * only allows files whose erasure was requested, aborted submissions and orphans.
 */
const uuid = z.string().regex(/^[0-9a-f-]{36}$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const time = z.string().regex(/^\d{2}:\d{2}$/);
const txt = (max: number) => z.string().trim().max(max).optional();
const months = z.number().int().min(1).max(60).nullable();

const SCHEMAS = {
  status: z.object({ id: uuid, status: z.enum(["neu", "in_pruefung", "gespraech", "angenommen", "abgelehnt", "zurueckgezogen", "archiviert"]), note: txt(500) }),
  gespraech: z.object({ id: uuid, date, time, note: txt(500) }),
  "gespraech-absagen": z.object({ id: uuid, note: txt(500) }),
  notiz: z.object({ id: uuid, text: z.string().trim().min(2).max(2000) }),
  "einwilligung-widerruf": z.object({ id: uuid }),
  freigabe: z.object({ id: uuid, note: z.string().trim().min(5).max(500) }),
  uebernehmen: z.object({ id: uuid, confirm: z.literal(true), position: txt(120), employmentType: txt(31), employmentStart: date.optional() }),
  loeschen: z.object({ id: uuid, reason: z.string().trim().min(5).max(300) }),
  aufraeumen: z.object({}),
  "stelle-speichern": z.object({
    id: uuid.optional(), title: z.string().trim().min(2).max(120), description: z.string().max(5000), requirements: z.string().max(5000),
    employmentType: z.string().max(31).nullable(), status: z.enum(["entwurf", "veroeffentlicht", "geschlossen", "archiviert"]),
    isPublic: z.boolean(), publishedAt: date.nullable(), deadline: date.nullable(), sortOrder: z.number().int().min(0).max(999),
  }),
  "stelle-loeschen": z.object({ id: uuid }),
  einstellungen: z.object({ unsolicited: z.boolean(), privacyVersion: z.string().trim().max(40).nullable(), retentionMonths: months, keepOnFileMonths: months }),
} as const;
type Action = keyof typeof SCHEMAS;
const EXTRA: Partial<Record<Action, Permission[]>> = { uebernehmen: ["employees.manage"] };

function dbError(e: PostgrestError) {
  if (e.code === "42501") return json(403, { ok: false, message: "Für diese Aktion fehlt die Berechtigung." });
  if (e.code === "P0001" || e.code === "22023") return json(409, { ok: false, message: e.message.replace(/^[A-Z_]+:\s*/, "") });
  if (e.code === "23514" && e.message.includes("deadline")) return json(400, { ok: false, message: "Die Bewerbungsfrist liegt vor dem Veröffentlichungsdatum." });
  return json(400, { ok: false, message: "Die Änderung konnte nicht gespeichert werden." });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ aktion: string }> }) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const { aktion } = await params;
  if (!(aktion in SCHEMAS)) return json(404, { ok: false, message: "Unbekannte Aktion." });
  const action = aktion as Action;
  const { supabase, apply } = createRouteClient(request);
  const guard = requireApi(await loadAuthContext(supabase), { permissions: ["applications.manage", ...(EXTRA[action] ?? [])], mfa: true });
  if (!guard.ok) return apply(guard.response);
  if (!(await withinRateLimit("bewerbungen_actor", guard.userId, 300, 3600))) return apply(json(429, { ok: false, message: "Zu viele Aktionen. Bitte später erneut versuchen." }));
  const parsed = SCHEMAS[action].safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apply(json(400, { ok: false, message: "Bitte prüfen Sie die Angaben." }));
  // validated by the schema of this action
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const b = parsed.data as any;
  const out = (error: PostgrestError | null, extra: Record<string, unknown> = {}) => apply(error ? dbError(error) : json(200, { ok: true, ...extra }));
  const act = (name: string, p: Record<string, unknown> = {}) => supabase.rpc("application_action", { p_id: b.id, p_action: name, p });

  switch (action) {
    case "status": return out((await act("status", { status: b.status, note: b.note ?? null })).error);
    case "gespraech": return out((await act("interview", { date: b.date, time: b.time, note: b.note ?? null })).error);
    case "gespraech-absagen": return out((await act("interview_cancel", { note: b.note ?? null })).error);
    case "einwilligung-widerruf": return out((await act("consent_withdraw")).error);
    case "freigabe": return out((await act("cv_release", { note: b.note })).error);
    case "notiz": return out((await supabase.from("job_application_notes").insert({ application_id: b.id, text: b.text })).error);
    case "uebernehmen": {
      const { data, error } = await supabase.rpc("convert_application_to_employee", {
        p_id: b.id, p: { confirm: true, position: b.position ?? null, employment_type: b.employmentType ?? null, employment_start: b.employmentStart ?? null },
      });
      return out(error, { employeeId: data });
    }
    case "loeschen": {
      const { data: path, error } = await supabase.rpc("request_application_erasure", { p_id: b.id, p_reason: b.reason });
      if (error) return out(error);
      if (path) {
        const { error: rmErr } = await supabase.storage.from("applications").remove([path as string]);
        if (rmErr) return apply(json(502, { ok: false, message: "Der Lebenslauf konnte nicht gelöscht werden. Die Löschung bleibt beantragt – bitte erneut versuchen." }));
      }
      return out((await supabase.rpc("erase_application", { p_id: b.id })).error);
    }
    case "aufraeumen": {
      const first = await supabase.rpc("application_intake_cleanup");
      if (first.error) return out(first.error);
      const paths = ((first.data as { delete_paths?: string[] } | null)?.delete_paths ?? []);
      let removed = 0;
      if (paths.length) {
        const { data: rm, error: rmErr } = await supabase.storage.from("applications").remove(paths);
        if (rmErr) return apply(json(502, { ok: false, message: "Dateien konnten nicht gelöscht werden. Bitte erneut versuchen." }));
        removed = rm?.length ?? 0;
      }
      const second = await supabase.rpc("application_intake_cleanup");
      const purged = Number((first.data as { purged?: number }).purged ?? 0) + Number((second.data as { purged?: number } | null)?.purged ?? 0);
      return out(second.error, { removedFiles: removed, removedRecords: purged });
    }
    case "stelle-speichern": {
      const row = {
        title: b.title, description: b.description, requirements: b.requirements, employment_type: b.employmentType || null, status: b.status,
        is_public: b.isPublic, published_at: b.publishedAt, deadline: b.deadline, sort_order: b.sortOrder,
      };
      if (b.id) {
        const { data, error } = await supabase.from("job_vacancies").update(row).eq("id", b.id).select("id");
        if (!error && !data?.length) return apply(json(404, { ok: false, message: "Stelle nicht gefunden." }));
        return out(error);
      }
      const { data, error } = await supabase.from("job_vacancies").insert(row).select("id").single();
      return out(error, { id: data?.id });
    }
    case "stelle-loeschen": {
      const { data, error } = await supabase.from("job_vacancies").delete().eq("id", b.id).select("id");
      if (!error && !data?.length) return apply(json(409, { ok: false, message: "Nur Entwürfe können gelöscht werden. Veröffentlichte Stellen bitte schließen oder archivieren." }));
      return out(error);
    }
    case "einstellungen": {
      const { data: cur } = await supabase.from("recruitment_settings").select("retention_months").maybeSingle();
      const retentionChanged = (cur?.retention_months ?? null) !== b.retentionMonths;
      const { error } = await supabase.from("recruitment_settings").update({
        unsolicited_enabled: b.unsolicited, privacy_notice_version: b.privacyVersion || null, keep_on_file_months: b.keepOnFileMonths,
        retention_months: b.retentionMonths,
        ...(retentionChanged ? { retention_approved_at: b.retentionMonths ? new Date().toISOString() : null, retention_approved_by: b.retentionMonths ? guard.userId : null } : {}),
      }).eq("id", true);
      return out(error);
    }
  }
}
