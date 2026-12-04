import { MyLeave } from "@/components/dashboard/staff/MyLeave";
import { MyLeaveLive } from "@/components/dashboard/personal/MyLeaveLive";
import { DemoBanner, EmptyState, PageHeader } from "@/components/dashboard/ui";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { DEMO, DEMO_STAFF_ID, getEmployee, listLeaveForEmployee } from "@/features/dashboard/repository";
import { getMyStaffData, getOptions } from "@/features/staff/repository";
import { salonToday } from "@/features/staff/time";

const HEADER = { eyebrow: "Mein Bereich", title: "Urlaub", description: "Urlaub beantragen und den Status deiner Anträge sehen." };

async function LiveMyLeave() {
  const ctx = await getAuthContext();
  const employeeId = ctx.enabled && ctx.access ? ctx.access.employeeId : null;
  const today = salonToday();
  const year = Number(today.slice(0, 4));
  if (!employeeId) return <><PageHeader {...HEADER} /><EmptyState title="Kein Personaldatensatz verknüpft" /></>;
  const [mine, options] = await Promise.all([getMyStaffData(employeeId, year), getOptions()]);
  return (
    <>
      <PageHeader {...HEADER} />
      <MyLeaveLive balance={mine.balance} requests={mine.requests} types={options.absenceTypes} today={today} year={year} />
    </>
  );
}

export default async function StaffLeavePage() {
  if (authEnabled()) return <LiveMyLeave />;
  const me = (await getEmployee(DEMO_STAFF_ID))!;
  const leave = await listLeaveForEmployee(me.id);
  return (
    <>
      <PageHeader {...HEADER} />
      <DemoBanner />
      <MyLeave initial={leave} entitlement={me.vacationDaysYear} today={DEMO.today} employeeId={me.id} />
    </>
  );
}
