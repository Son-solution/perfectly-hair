import { Suspense } from "react";
import { AppointmentsBoard } from "@/components/dashboard/admin/AppointmentsBoard";
import { AppointmentsFromUrl } from "@/components/dashboard/admin/AppointmentsFromUrl";
import { DemoBanner, PageHeader } from "@/components/dashboard/ui";
import { getBusiness } from "@/content/repository";
import { DEMO, getServiceCatalogue, listAppointments, listCustomers, listEmployees } from "@/features/dashboard/repository";

import { AppointmentsLive } from "@/components/dashboard/appointments/AppointmentsLive";
import { addDays } from "@/features/appointments/dates";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { listAppointmentsLive } from "@/features/appointments/repository";
import { requestNow, salonToday } from "@/features/staff/time";

const HEADER = { eyebrow: "Betrieb", title: "Termine", description: "Anfragen bestätigen oder ablehnen, telefonische Termine und Laufkundschaft erfassen, Mitarbeiter zuweisen." };

/** Real appointments (Supabase Auth active). ?datum=YYYY-MM-DD selects the day/week/month. */
async function LiveAppointments({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getAuthContext();
  const perms = ctx.enabled && ctx.access ? ctx.access.permissions : [];
  const today = salonToday();
  const sp = await searchParams;
  const raw = Array.isArray(sp.datum) ? sp.datum[0] : sp.datum;
  const anchor = raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : today;
  const data = await listAppointmentsLive(addDays(`${anchor.slice(0, 7)}-01`, -7), addDays(`${anchor.slice(0, 7)}-01`, 45));
  return (
    <>
      <PageHeader {...HEADER} />
      <AppointmentsLive {...data} today={today} anchor={anchor} canCustomers={perms.includes("customers.view")} now={requestNow()} />
    </>
  );
}

export default async function AdminAppointmentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (authEnabled()) return <LiveAppointments searchParams={searchParams} />;
  const [appointments, employees, customers, catalogue, business] = await Promise.all([
    listAppointments(), listEmployees(), listCustomers(), getServiceCatalogue(), getBusiness(),
  ]);
  const props = {
    initial: appointments, employees, today: DEMO.today, actor: DEMO.admin, nowTime: DEMO.now.slice(11, 16),
    customers: customers.map((c) => ({ id: c.id, name: c.name, phone: c.phone })),
    catalogue, hours: business.hours, walkIn: business.walkIn,
  };
  return (
    <>
      <PageHeader eyebrow="Betrieb" title="Termine" description="Anfragen bestätigen oder ablehnen, telefonische Termine und Laufkundschaft erfassen, Mitarbeiter zuweisen." />
      <DemoBanner />
      {/* ?status=… preselects the filter (read on the client) */}
      <Suspense fallback={<AppointmentsBoard {...props} />}>
        <AppointmentsFromUrl {...props} />
      </Suspense>
    </>
  );
}
