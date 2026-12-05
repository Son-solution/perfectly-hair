import { SettingsPanel } from "@/components/dashboard/admin/SettingsPanel";
import { SettingsLive } from "@/components/dashboard/settings/SettingsLive";
import { Card, DemoBanner, EmptyState, PageHeader } from "@/components/dashboard/ui";
import { getBusiness, getPage, getSiteSettings } from "@/content/repository";
import { getSettingsBundle, getUsers } from "@/features/admin/repository";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { listEmployees } from "@/features/dashboard/repository";

type SP = Promise<Record<string, string | string[] | undefined>>;
const HEADER = { eyebrow: "Verwaltung", title: "Einstellungen", description: "Salon, Standorte, Öffnungszeiten, Buchungsregeln, Beschäftigungs- und Abwesenheitsarten, Datenschutz, Aufbewahrung sowie Benutzer und Rollen." };
const TABS = ["salon", "zeiten", "buchung", "personal", "regeln", "datenschutz", "benutzer"];

/** Connected settings (Supabase Auth). Every value comes from the database; nothing is mocked. */
async function LiveSettings({ searchParams }: { searchParams: SP }) {
  const ctx = await getAuthContext();
  const access = ctx.enabled ? ctx.access : null;
  const perms = access?.permissions ?? [];
  const caps = {
    settings: perms.includes("settings.manage"), employees: perms.includes("employees.manage"), leave: perms.includes("leave.manage"),
    roles: perms.includes("roles.manage"), attendance: perms.includes("attendance.correct"), payroll: perms.includes("payroll.manage"),
    applications: perms.includes("applications.manage"),
  };
  if (!caps.settings && !caps.employees && !caps.leave) {
    return (<><PageHeader {...HEADER} /><Card><EmptyState title="Kein Zugriff" text="Die Einstellungen sind nur für die Verwaltung sichtbar." /></Card></>);
  }
  const sp = await searchParams;
  const raw = typeof sp.bereich === "string" ? sp.bereich : "salon";
  const [data, users] = await Promise.all([getSettingsBundle(), caps.employees ? getUsers() : Promise.resolve(null)]);
  const tab = TABS.includes(raw) && (raw !== "benutzer" || users) ? raw : "salon";
  return (
    <>
      <PageHeader {...HEADER} />
      <SettingsLive data={data} users={users} caps={caps} me={access?.userId ?? ""} tab={tab} />
    </>
  );
}

export default async function AdminSettingsPage({ searchParams }: { searchParams: SP }) {
  if (authEnabled()) return <LiveSettings searchParams={searchParams} />;
  const [business, employees, settings, karriere] = await Promise.all([getBusiness(), listEmployees(), getSiteSettings(), getPage("karriere")]);
  const form = karriere?.sections.find((s) => s.type === "application-form");
  return (
    <>
      <PageHeader eyebrow="Verwaltung" title="Einstellungen" description="Salon, Buchungsregeln, Arbeitszeiten, Berechtigungen, Benutzer, Benachrichtigungen sowie Website-Hinweise und Formulare." />
      <DemoBanner>Einstellungsmasken als Vorschau – Änderungen werden nicht gespeichert.</DemoBanner>
      <SettingsPanel
        hours={business.hours}
        employees={employees}
        salonName={business.name}
        phone={business.phone.display}
        address={`${business.address.street}, ${business.address.postalCode} ${business.address.city}`}
        site={{
          walkIn: business.walkIn,
          features: settings.features,
          bookingMode: business.booking.mode,
          onlineBookingEngineReady: business.booking.onlineBookingActive,
          notificationEmail: settings.notificationEmail,
          application: form?.type === "application-form" ? { positions: form.positions, employmentOptions: form.employmentOptions, cvMaxMb: form.cvMaxMb } : null,
        }}
      />
    </>
  );
}
