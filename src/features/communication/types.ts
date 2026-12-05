/** Communication types and labels (neutral module). */

export type NotificationCategory = "termine" | "personal" | "abwesenheit" | "zeiterfassung" | "bewerbungen" | "lohn" | "nachrichten" | "ankuendigungen" | "konto";
export const CATEGORY_DE: Record<NotificationCategory, string> = {
  termine: "Termine", personal: "Dienstplan & Personal", abwesenheit: "Abwesenheiten", zeiterfassung: "Zeiterfassung", bewerbungen: "Bewerbungen",
  lohn: "Lohnvorbereitung", nachrichten: "Nachrichten", ankuendigungen: "Ankündigungen", konto: "Konto",
};
export const STAFF_CATEGORIES: NotificationCategory[] = ["termine", "personal", "abwesenheit", "zeiterfassung", "lohn", "nachrichten", "ankuendigungen", "konto"];

export type NotificationRow = { id: number; category: NotificationCategory; priority: "niedrig" | "normal" | "hoch"; title: string; body: string | null; link: string | null; createdAt: string; readAt: string | null };
export type SyncStatus = { unread: number; unreadMessages: number; ackPending: number; latestId: number };
export type ConversationRow = {
  id: string; otherUser: string; otherName: string; lastMessageAt: string | null; lastBody: string | null; lastFromMe: boolean;
  unread: number; otherLastReadAt: string | null; archived: boolean; maySend: boolean;
};
export type MessageRow = { id: number; fromMe: boolean; body: string; createdAt: string };
export type Contact = { userId: string; name: string; role: string };
export type AnnouncementRow = {
  id: string; title: string; body: string; audience: "alle" | "ausgewaehlt" | "standort"; status: "entwurf" | "veroeffentlicht" | "archiviert";
  publishAt: string | null; expiresAt: string | null; requiresAck: boolean; publishedAt: string | null; selected: string[];
  recipients: number; read: number; acknowledged: number;
};
export type MyAnnouncement = { id: string; title: string; body: string; publishedAt: string; expiresAt: string | null; requiresAck: boolean; readAt: string | null; acknowledgedAt: string | null };

const fmt = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const when = (iso: string | null) => (iso ? fmt.format(new Date(iso)) : "–");
