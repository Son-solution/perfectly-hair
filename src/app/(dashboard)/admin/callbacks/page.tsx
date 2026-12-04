import { Suspense } from "react";
import { AppointmentsBoard } from "@/components/dashboard/admin/AppointmentsBoard";
import { DemoBanner, PageHeader } from "@/components/dashboard/ui";
import { getBusiness } from "@/content/repository";
import { DEMO, getServiceCatalogue, listAppointments, listCustomers, listEmployees } from "@/features/dashboard/repository";

import { LiveAppointmentsPage } from "@/components/dashboard/appointments/LiveAppointmentsPage";
import { authEnabled } from "@/features/auth/config";

type SP = Promise<Record<string, string | string[] | undefined>>;
const HEADER = {
  eyebrow: "Betrieb",
  title: "Terminanfragen",
  description: "Alle offenen Anfragen – aus dem Website-Formular und telefonisch vorgemerkt. Bestätigen, ablehnen oder zuweisen; ein Termin entsteht erst nach Prüfung, nie automatisch.",
};

/**
 * The request inbox. Since Step 7 this is the SAME data and interface as "Termine" (view
 * "Anfragen"); the former separate callback board and its demo data were removed.
 */
export default async function CallbacksPage({ searchParams }: { searchParams: SP }) {
  if (authEnabled()) return <LiveAppointmentsPage searchParams={searchParams} header={HEADER} initialView="anfragen" />;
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
      <PageHeader {...HEADER} />
      <DemoBanner>Fiktive Anfragen (dieselben wie unter „Termine“, Filter „Angefragt“).</DemoBanner>
      <Suspense fallback={null}>
        <AppointmentsBoard {...props} initialStatus="pending" />
      </Suspense>
    </>
  );
}
