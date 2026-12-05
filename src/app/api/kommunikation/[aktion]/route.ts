import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { PostgrestError } from "@supabase/supabase-js";
import { authEnabled } from "@/features/auth/config";
import { requireApi } from "@/features/auth/guards";
import { forbiddenOrigin, json, sameOrigin } from "@/features/auth/http";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { loadAuthContext } from "@/features/auth/session";
import { getAnnouncementRecipients, getThread, toNotification } from "@/features/communication/repository";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Notifications, messages, announcements (JSON POST). The sender, recipient set and membership
 * always come from the database session (RPCs); the request only names ids and plain text.
 * Admin actions need settings.manage + MFA (also enforced in the database).
 */
const uuid = z.string().regex(/^[0-9a-f-]{36}$/);
const category = z.enum(["termine", "personal", "abwesenheit", "zeiterfassung", "bewerbungen", "lohn", "nachrichten", "ankuendigungen", "konto"]);
const isoOpt = z.string().datetime({ offset: true }).nullable().optional();

const SCHEMAS = {
  liste: z.object({ before: z.number().int().positive().nullable().optional(), category: category.nullable().optional(), unreadOnly: z.boolean().optional(), limit: z.number().int().min(1).max(50).optional() }),
  gelesen: z.object({ ids: z.array(z.number().int().positive()).max(200).nullable().optional() }),
  einstellung: z.object({ category, inApp: z.boolean(), email: z.boolean() }),
  starten: z.object({ userId: uuid }),
  senden: z.object({ conversationId: uuid, body: z.string().max(4000) }),
  verlauf: z.object({ conversationId: uuid, before: z.number().int().positive().nullable().optional() }),
  "gespraech-gelesen": z.object({ conversationId: uuid }),
  archivieren: z.object({ conversationId: uuid, archived: z.boolean() }),
  suche: z.object({ query: z.string().trim().min(2).max(80) }),
  "ankuendigung-speichern": z.object({
    id: uuid.optional(), title: z.string().trim().min(2).max(120), body: z.string().trim().min(2).max(5000), audience: z.enum(["alle", "ausgewaehlt", "standort"]),
    locationId: uuid.nullable().optional(), selected: z.array(uuid).max(200).default([]), publishAt: isoOpt, expiresAt: isoOpt, requiresAck: z.boolean(),
  }),
  "ankuendigung-veroeffentlichen": z.object({ id: uuid }),
  "ankuendigung-archivieren": z.object({ id: uuid }),
  "ankuendigung-empfaenger": z.object({ id: uuid }),
  "ankuendigung-gelesen": z.object({ id: uuid, acknowledge: z.boolean().default(false) }),
  "kommunikation-einstellungen": z.object({ staffToStaff: z.boolean(), messageRetentionMonths: z.number().int().min(1).max(120).nullable(), notificationRetentionMonths: z.number().int().min(1).max(120).nullable() }),
} as const;
type Action = keyof typeof SCHEMAS;
const ADMIN: Action[] = ["ankuendigung-speichern", "ankuendigung-veroeffentlichen", "ankuendigung-archivieren", "ankuendigung-empfaenger", "kommunikation-einstellungen"];

function dbError(e: PostgrestError) {
  if (e.code === "42501") return json(403, { ok: false, message: e.message.startsWith("NICHT_ERLAUBT") ? e.message.replace(/^[A-Z_]+:\s*/, "") : "Für diese Aktion fehlt die Berechtigung." });
  if (e.code === "P0001" || e.code === "22023") return json(409, { ok: false, message: e.message.replace(/^[A-Z_]+:\s*/, "") });
  if (e.code === "23514") return json(400, { ok: false, message: "Bitte prüfen Sie die Angaben (z. B. Zeitraum oder Standort)." });
  return json(400, { ok: false, message: "Die Aktion konnte nicht ausgeführt werden." });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ aktion: string }> }) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const { aktion } = await params;
  if (!(aktion in SCHEMAS)) return json(404, { ok: false, message: "Unbekannte Aktion." });
  const action = aktion as Action;
  const { supabase, apply } = createRouteClient(request);
  const guard = requireApi(await loadAuthContext(supabase), ADMIN.includes(action) ? { permissions: ["settings.manage"], mfa: true } : {});
  if (!guard.ok) return apply(guard.response);
  if (!(await withinRateLimit("komm_actor", guard.userId, 900, 3600))) return apply(json(429, { ok: false, message: "Zu viele Aktionen. Bitte später erneut versuchen." }));
  const parsed = SCHEMAS[action].safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apply(json(400, { ok: false, message: "Bitte prüfen Sie die Angaben." }));
  // validated by the schema of this action
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const b = parsed.data as any;
  const out = (error: PostgrestError | null, extra: Record<string, unknown> = {}) => apply(error ? dbError(error) : json(200, { ok: true, ...extra }));

  switch (action) {
    case "liste": {
      const { data, error } = await supabase.rpc("my_notifications", { p_limit: b.limit ?? 15, p_before: b.before ?? null, p_category: b.category ?? null, p_unread_only: b.unreadOnly ?? false });
      return out(error, { items: ((data ?? []) as Record<string, unknown>[]).map(toNotification) });
    }
    case "gelesen": { const { data, error } = await supabase.rpc("mark_notifications_read", { p_ids: b.ids ?? null }); return out(error, { count: data }); }
    case "einstellung": return out((await supabase.rpc("set_notification_preference", { p_category: b.category, p_in_app: b.inApp, p_email: b.email })).error);
    case "starten": { const { data, error } = await supabase.rpc("start_conversation", { p_user: b.userId }); return out(error, { conversationId: data }); }
    case "senden": { const { data, error } = await supabase.rpc("send_message", { p_conversation: b.conversationId, p_body: b.body }); return out(error, { id: data }); }
    case "verlauf": return apply(json(200, { ok: true, messages: await getThread(b.conversationId, guard.userId, b.before ?? null) }));
    case "gespraech-gelesen": return out((await supabase.rpc("mark_conversation_read", { p_conversation: b.conversationId })).error);
    case "archivieren": return out((await supabase.rpc("archive_conversation", { p_conversation: b.conversationId, p_archived: b.archived })).error);
    case "suche": { const { data, error } = await supabase.rpc("search_messages", { p_query: b.query, p_limit: 20, p_offset: 0 }); return out(error, { results: data ?? [] }); }
    case "ankuendigung-speichern": {
      const { data, error } = await supabase.rpc("save_announcement", { p: {
        id: b.id ?? null, title: b.title, body: b.body, audience: b.audience, location_id: b.locationId ?? null, selected: b.selected,
        publish_at: b.publishAt ?? null, expires_at: b.expiresAt ?? null, requires_ack: b.requiresAck,
      } });
      return out(error, { id: data });
    }
    case "ankuendigung-veroeffentlichen": { const { data, error } = await supabase.rpc("publish_announcement", { p_id: b.id }); return out(error, { recipients: data }); }
    case "ankuendigung-archivieren": return out((await supabase.rpc("archive_announcement", { p_id: b.id })).error);
    case "ankuendigung-empfaenger": return apply(json(200, { ok: true, rows: await getAnnouncementRecipients(b.id) }));
    case "ankuendigung-gelesen": return out((await supabase.rpc("mark_announcement_read", { p_id: b.id, p_acknowledge: b.acknowledge })).error);
    case "kommunikation-einstellungen": {
      const { data, error } = await supabase.from("communication_settings").update({
        staff_to_staff_messages: b.staffToStaff, message_retention_months: b.messageRetentionMonths, notification_retention_months: b.notificationRetentionMonths,
      }).eq("id", true).select("id");
      if (!error && !data?.length) return apply(json(403, { ok: false, message: "Für diese Aktion fehlt die Berechtigung." }));
      return out(error);
    }
  }
}
