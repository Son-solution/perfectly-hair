import { MyAnnouncements } from "@/components/dashboard/communication/MyAnnouncements";
import { Card, EmptyState, PageHeader } from "@/components/dashboard/ui";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { getMyAnnouncements } from "@/features/communication/repository";

const HEADER = { eyebrow: "Mein Bereich", title: "Ankündigungen", description: "Mitteilungen der Salonleitung. Wo eine Bestätigung erbeten ist, bitte ausdrücklich bestätigen." };

export default async function StaffAnnouncementsPage() {
  if (!authEnabled()) return (<><PageHeader {...HEADER} /><Card><EmptyState title="Nur mit Anmeldung" /></Card></>);
  // session first: connection() keeps this per-user page out of prerendering
  const ctx = await getAuthContext();
  if (!ctx.enabled || !ctx.userId) return (<><PageHeader {...HEADER} /><Card><EmptyState title="Bitte anmelden" /></Card></>);
  const items = await getMyAnnouncements();
  return (<><PageHeader {...HEADER} /><MyAnnouncements initial={items} /></>);
}
