import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { AnnouncementRow, Contact, ConversationRow, MessageRow, MyAnnouncement, NotificationRow, SyncStatus } from "./types";

/**
 * Communication data for the connected dashboards. Always the signed-in user's session; the
 * database decides (own notifications only, conversation membership, settings.manage).
 */
type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : null);

export const toNotification = (r: Row): NotificationRow => ({
  id: Number(r.id), category: r.category as NotificationRow["category"], priority: r.priority as NotificationRow["priority"], title: r.title as string,
  body: s(r.body), link: s(r.link), createdAt: r.created_at as string, readAt: s(r.read_at),
});
export const toStatus = (j: Row | null): SyncStatus => ({
  unread: Number(j?.unread ?? 0), unreadMessages: Number(j?.unread_messages ?? 0), ackPending: Number(j?.ack_pending ?? 0), latestId: Number(j?.latest_id ?? 0),
});

export async function getNotifications(o: { limit?: number; before?: number | null; category?: string | null; unreadOnly?: boolean } = {}) {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.rpc("my_notifications", { p_limit: o.limit ?? 30, p_before: o.before ?? null, p_category: o.category ?? null, p_unread_only: o.unreadOnly ?? false });
  return ((data ?? []) as Row[]).map(toNotification);
}

export async function getStatus(): Promise<SyncStatus> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.rpc("notification_status");
  return toStatus(data as Row | null);
}

export async function getPreferences() {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from("notification_preferences").select("category, in_app, email");
  return Object.fromEntries(((data ?? []) as Row[]).map((p) => [p.category as string, { inApp: p.in_app === true, email: p.email === true }]));
}

export async function getConversations(archived = false): Promise<ConversationRow[]> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.rpc("my_conversations", { p_archived: archived, p_limit: 100, p_offset: 0 });
  return ((data ?? []) as Row[]).map((c) => ({
    id: c.conversation_id as string, otherUser: c.other_user as string, otherName: c.other_name as string, lastMessageAt: s(c.last_message_at),
    lastBody: s(c.last_body), lastFromMe: c.last_from_me === true, unread: Number(c.unread ?? 0), otherLastReadAt: s(c.other_last_read_at),
    archived: c.archived === true, maySend: c.may_send === true,
  }));
}

export async function getThread(conversationId: string, userId: string, before?: number | null): Promise<MessageRow[]> {
  const supabase = await createSupabaseServerClient();
  let q = supabase.from("messages").select("id, sender_id, body, created_at").eq("conversation_id", conversationId).order("id", { ascending: false }).limit(50);
  if (before) q = q.lt("id", before);
  const { data } = await q;
  return ((data ?? []) as Row[]).reverse().map((m) => ({ id: Number(m.id), fromMe: m.sender_id === userId, body: m.body as string, createdAt: m.created_at as string }));
}

export async function getContacts(): Promise<Contact[]> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.rpc("messaging_contacts");
  return ((data ?? []) as Row[]).map((c) => ({ userId: c.user_id as string, name: c.name as string, role: c.role as string }));
}

export async function getMyAnnouncements(): Promise<MyAnnouncement[]> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.rpc("my_announcements");
  return ((data ?? []) as Row[]).map((a) => ({
    id: a.id as string, title: a.title as string, body: a.body as string, publishedAt: a.published_at as string, expiresAt: s(a.expires_at),
    requiresAck: a.requires_ack === true, readAt: s(a.read_at), acknowledgedAt: s(a.acknowledged_at),
  }));
}

/** Admin (settings.manage): announcements with read/acknowledgement counts, settings, e-mail overview. */
export async function getCommunicationAdmin() {
  const supabase = await createSupabaseServerClient();
  const [ann, rec, settings, email, locations] = await Promise.all([
    supabase.from("announcements").select("*").order("created_at", { ascending: false }).limit(100),
    supabase.from("announcement_recipients").select("announcement_id, read_at, acknowledged_at"),
    supabase.from("communication_settings").select("*").maybeSingle(),
    supabase.rpc("email_overview"),
    supabase.from("locations").select("id, name"),
  ]);
  const stats = new Map<string, { n: number; r: number; a: number }>();
  for (const r of (rec.data ?? []) as Row[]) {
    const k = r.announcement_id as string; const x = stats.get(k) ?? { n: 0, r: 0, a: 0 };
    x.n += 1; if (r.read_at) x.r += 1; if (r.acknowledged_at) x.a += 1; stats.set(k, x);
  }
  const st = (settings.data ?? {}) as Row;
  return {
    announcements: ((ann.data ?? []) as Row[]).map((a): AnnouncementRow => ({
      id: a.id as string, title: a.title as string, body: a.body as string, audience: a.audience as AnnouncementRow["audience"], status: a.status as AnnouncementRow["status"],
      publishAt: s(a.publish_at), expiresAt: s(a.expires_at), requiresAck: a.requires_ack === true, publishedAt: s(a.published_at),
      selected: (a.selected as string[]) ?? [], recipients: stats.get(a.id as string)?.n ?? 0, read: stats.get(a.id as string)?.r ?? 0, acknowledged: stats.get(a.id as string)?.a ?? 0,
    })),
    settings: { staffToStaff: st.staff_to_staff_messages === true, messageRetentionMonths: (st.message_retention_months as number | null) ?? null,
      notificationRetentionMonths: (st.notification_retention_months as number | null) ?? null },
    email: (email.data as Row | null) ?? null,
    locations: ((locations.data ?? []) as Row[]).map((l) => ({ id: l.id as string, name: l.name as string })),
  };
}

export async function getAnnouncementRecipients(id: string) {
  const supabase = await createSupabaseServerClient();
  const [{ data }, contacts] = await Promise.all([
    supabase.from("announcement_recipients").select("user_id, read_at, acknowledged_at").eq("announcement_id", id),
    getContacts(),
  ]);
  const names = new Map(contacts.map((c) => [c.userId, c.name]));
  return ((data ?? []) as Row[]).map((r) => ({ name: names.get(r.user_id as string) ?? "Konto", readAt: s(r.read_at), acknowledgedAt: s(r.acknowledged_at) }));
}
