import { Card, EmptyState, PageHeader } from "@/components/dashboard/ui";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { getCommunicationAdmin, getContacts, getConversations, getNotifications, getPreferences, getThread } from "@/features/communication/repository";
import { CommunicationLive } from "./CommunicationLive";

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const TABS = ["benachrichtigungen", "nachrichten", "ankuendigungen", "email", "einstellungen"] as const;

/** Server part of /admin/nachrichten and /staff/nachrichten: loads only what the selected tab needs. */
export async function CommunicationPage({ area, searchParams }: { area: "admin" | "staff"; searchParams: SP }) {
  const header = { eyebrow: area === "admin" ? "Betrieb" : "Mein Bereich", title: "Nachrichten", description: "Benachrichtigungen, interne Nachrichten und Ankündigungen – nur Text, nur für die Beteiligten sichtbar." };
  if (!authEnabled()) {
    return (<><PageHeader {...header} /><Card><EmptyState title="Nur mit Anmeldung" text="Nachrichten und Benachrichtigungen stehen in der angemeldeten Version zur Verfügung." /></Card></>);
  }
  const ctx = await getAuthContext();
  const access = ctx.enabled ? ctx.access : null;
  const userId = ctx.enabled ? ctx.userId ?? "" : "";
  const isCommAdmin = area === "admin" && !!access?.permissions.includes("settings.manage");
  const sp = await searchParams;
  const raw = one(sp.bereich) as (typeof TABS)[number];
  const tab = TABS.includes(raw) && (isCommAdmin || (raw !== "ankuendigungen" && raw !== "email")) ? raw : "benachrichtigungen";
  const archived = one(sp.archiv) === "1";
  const sel = one(sp.gespraech);
  const selected = /^[0-9a-f-]{36}$/.test(sel) ? sel : null;
  const [notifications, conversations, thread, contacts, preferences, admin] = await Promise.all([
    tab === "benachrichtigungen" ? getNotifications({ limit: 30 }) : Promise.resolve([]),
    tab === "nachrichten" ? getConversations(archived) : Promise.resolve([]),
    tab === "nachrichten" && selected ? getThread(selected, userId) : Promise.resolve([]),
    tab === "nachrichten" || tab === "ankuendigungen" ? getContacts() : Promise.resolve([]),
    tab === "einstellungen" ? getPreferences() : Promise.resolve({}),
    isCommAdmin && (tab === "ankuendigungen" || tab === "email" || tab === "einstellungen") ? getCommunicationAdmin() : Promise.resolve(null),
  ]);
  return (
    <>
      <PageHeader {...header} />
      <CommunicationLive area={area} tab={tab} isCommAdmin={isCommAdmin} isOwner={access?.role === "super_admin"} notifications={notifications}
        conversations={conversations} archived={archived} selected={selected} thread={thread} contacts={contacts} preferences={preferences} admin={admin} />
    </>
  );
}
