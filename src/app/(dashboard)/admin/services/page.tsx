import { ServicesEditor } from "@/components/dashboard/admin/ServicesEditor";
import { ServicesLive } from "@/components/dashboard/catalogue/ServicesLive";
import { Card, DemoBanner, EmptyState, PageHeader } from "@/components/dashboard/ui";
import { listAllServices } from "@/content/repository";
import { getCatalogueAdmin } from "@/features/admin/catalogue";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";

const HEADER = {
  eyebrow: "Verwaltung",
  title: "Leistungen & Preise",
  description: "Jede Leistung hat für Herren, Damen und Kinder einen eigenen Preis (optional nach Haarlänge), eine eigene Dauer und kann je Bereich angeboten werden. Jede Preisänderung bleibt in der Historie.",
};

/** Connected catalogue: real database values, saved with price history; the website reads them. */
async function LiveServices() {
  const ctx = await getAuthContext();
  const perms = (ctx.enabled ? ctx.access?.permissions : null) ?? [];
  if (!perms.includes("website.manage") && !perms.includes("employees.manage")) {
    return (<><PageHeader {...HEADER} /><Card><EmptyState title="Kein Zugriff" text="Leistungen und Preise verwaltet die Salonleitung (Berechtigung „Website-Inhalte verwalten“)." /></Card></>);
  }
  const data = await getCatalogueAdmin();
  return (<><PageHeader {...HEADER} /><ServicesLive data={data} canEdit={perms.includes("website.manage")} canQualify={perms.includes("employees.manage")} /></>);
}

export default async function ServicesPage() {
  if (authEnabled()) return <LiveServices />;
  const services = await listAllServices();
  return (
    <>
      <PageHeader {...HEADER} />
      <DemoBanner>Echte Leistungsdaten der Website. Startwerte = offizielle Preisliste des Salons (Damen nach Haarlänge). In der Demo wird nichts gespeichert.</DemoBanner>
      <ServicesEditor initial={services.map((s) => ({ id: s.id, name: s.name, visible: s.visible, order: s.order, source: s.source, prices: s.prices }))} />
    </>
  );
}
