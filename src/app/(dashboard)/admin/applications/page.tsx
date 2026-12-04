import { ApplicationsBoard } from "@/components/dashboard/admin/ApplicationsBoard";
import { Card, DemoBanner, EmptyState, PageHeader } from "@/components/dashboard/ui";
import { DEMO, listApplications } from "@/features/dashboard/repository";

import { ApplicationsLive } from "@/components/dashboard/recruitment/ApplicationsLive";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { getApplication, getRecruitmentOverview, searchApplications } from "@/features/recruitment/repository";

const PAGE_SIZE = 25;
type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const HEADER = { eyebrow: "Verwaltung · vertraulich", title: "Bewerbungen", description: "Stellen, Eingänge aus dem Karriere-Formular, Lebensläufe, Gespräche und Datenschutz. Nur für berechtigte Admins." };
const STATUSES = ["neu", "in_pruefung", "gespraech", "angenommen", "abgelehnt", "zurueckgezogen", "archiviert"];

/** Real recruitment data (Supabase Auth): ?bereich= tab, ?q=&status=&stelle=&seite= list, ?bewerbung= detail. */
async function LiveApplications({ searchParams }: { searchParams: SP }) {
  const ctx = await getAuthContext();
  const perms = ctx.enabled && ctx.access ? ctx.access.permissions : [];
  if (!perms.includes("applications.manage")) {
    return (<><PageHeader {...HEADER} /><Card><EmptyState title="Kein Zugriff" text="Bewerbungen sind vertraulich und nur mit der Berechtigung „Bewerbungen einsehen und bearbeiten“ sichtbar." /></Card></>);
  }
  const sp = await searchParams;
  const tabRaw = one(sp.bereich);
  const tab = tabRaw === "stellen" || tabRaw === "datenschutz" ? tabRaw : "bewerbungen";
  const query = one(sp.q).slice(0, 80);
  const status = STATUSES.includes(one(sp.status)) ? one(sp.status) : "";
  const vacancyRaw = one(sp.stelle);
  const vacancy = vacancyRaw === "initiativ" || /^[0-9a-f-]{36}$/.test(vacancyRaw) ? vacancyRaw : "";
  const page = Math.max(1, Number(one(sp.seite)) || 1);
  const id = one(sp.bewerbung);
  const [list, detail, overview] = await Promise.all([
    searchApplications({ query, status, vacancy, page, pageSize: PAGE_SIZE }),
    /^[0-9a-f-]{36}$/.test(id) ? getApplication(id) : Promise.resolve(null),
    getRecruitmentOverview(),
  ]);
  return (
    <>
      <PageHeader {...HEADER} />
      <ApplicationsLive tab={tab} rows={list.applications} total={list.total} page={page} pageSize={PAGE_SIZE} query={query} status={status}
        vacancy={vacancy} detail={detail} overview={overview} canConvert={perms.includes("employees.manage")} />
    </>
  );
}

export default async function ApplicationsPage({ searchParams }: { searchParams: SP }) {
  if (authEnabled()) return <LiveApplications searchParams={searchParams} />;
  const applications = await listApplications();
  return (
    <>
      <PageHeader eyebrow="Verwaltung · vertraulich" title="Bewerbungen" description="Eingänge aus dem Karriere-Formular: Übersicht, Details, Status und interne Notizen. Nur für Admins." />
      <DemoBanner>Fiktive Bewerbungen. Das öffentliche Formular ist noch nicht aktiv; es werden keine Daten oder Dateien empfangen. Speicherung, privater Datei-Bucket und E-Mail-Hinweis folgen mit Phase 5B.</DemoBanner>
      <ApplicationsBoard initial={applications} today={DEMO.today} actor={DEMO.admin} />
    </>
  );
}
