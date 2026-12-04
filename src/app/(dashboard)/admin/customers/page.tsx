import { Suspense } from "react";
import { CustomersBoard, CustomersFromUrl } from "@/components/dashboard/admin/CustomersBoard";
import { DemoBanner, PageHeader } from "@/components/dashboard/ui";
import { can } from "@/features/dashboard/permissions";
import { DEMO, listAppointments, listCustomers, listEmployees } from "@/features/dashboard/repository";

import { CustomersLive } from "@/components/dashboard/appointments/CustomersLive";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { getCustomer, searchCustomers } from "@/features/appointments/repository";

const PAGE_SIZE = 25;
type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** Real customers (Supabase Auth active): ?q= search, ?seite= page, ?kunde= profile. */
async function LiveCustomers({ searchParams }: { searchParams: SP }) {
  const ctx = await getAuthContext();
  const perms = ctx.enabled && ctx.access ? ctx.access.permissions : [];
  const sp = await searchParams;
  const query = one(sp.q).slice(0, 80);
  const page = Math.max(1, Number(one(sp.seite)) || 1);
  const id = one(sp.kunde);
  const canNotes = perms.includes("customers.notes");
  const [{ customers, total }, detail] = await Promise.all([
    searchCustomers(query, page, PAGE_SIZE),
    /^[0-9a-f-]{36}$/.test(id) ? getCustomer(id, canNotes) : Promise.resolve(null),
  ]);
  return (
    <>
      <PageHeader eyebrow="Betrieb" title="Kunden" description="Profile, Kontaktdaten, Terminhistorie, interne Notizen und Datenschutz (Auskunft, Widerruf, Löschung)." />
      <CustomersLive rows={customers} total={total} page={page} pageSize={PAGE_SIZE} query={query} detail={detail} canNotes={canNotes} />
    </>
  );
}

export default async function CustomersPage({ searchParams }: { searchParams: SP }) {
  if (authEnabled()) return <LiveCustomers searchParams={searchParams} />;
  const [customers, appointments, employees] = await Promise.all([listCustomers(), listAppointments(), listEmployees()]);
  const props = {
    customers, appointments, today: DEMO.today, actor: DEMO.admin,
    staffNames: Object.fromEntries(employees.map((e) => [e.id, `${e.firstName} ${e.lastName}`])),
    // Preview role = admin. Phase 5B: from the session + RLS on `customer_notes`.
    canNotes: can("admin", "customers.notes"),
  };
  return (
    <>
      <PageHeader eyebrow="Betrieb" title="Kunden" description="Profile, Kontaktdaten, Termin- und Besuchshistorie sowie interne Notizen." />
      <DemoBanner>Fiktive Kundendaten. In Phase 5B nur mit Einwilligung gespeichert; Löschung/Auskunft nach DSGVO Art. 15–17.</DemoBanner>
      <Suspense fallback={<CustomersBoard {...props} />}>
        <CustomersFromUrl {...props} />
      </Suspense>
    </>
  );
}
