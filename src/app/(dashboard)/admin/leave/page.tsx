import { LeaveBoard } from "@/components/dashboard/admin/LeaveBoard";
import { LeaveAdmin } from "@/components/dashboard/personal/LeaveAdmin";
import { DemoBanner, PageHeader } from "@/components/dashboard/ui";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { DEMO, listEmployees, listLeave } from "@/features/dashboard/repository";
import { listLeaveOverview } from "@/features/staff/repository";
import { salonToday } from "@/features/staff/time";

const HEADER = { eyebrow: "Betrieb", title: "Abwesenheiten", description: "Urlaubsanträge genehmigen, Krankheitstage dokumentieren und die Besetzung im Kalender planen." };

async function LiveLeave() {
  await getAuthContext();
  const today = salonToday();
  const year = Number(today.slice(0, 4));
  const { requests, balances } = await listLeaveOverview(year);
  return (
    <>
      <PageHeader {...HEADER} />
      <LeaveAdmin requests={requests} balances={balances} year={year} today={today} />
    </>
  );
}

export default async function AdminLeavePage() {
  if (authEnabled()) return <LiveLeave />;
  const [leave, employees] = await Promise.all([listLeave(), listEmployees()]);
  return (
    <>
      <PageHeader {...HEADER} />
      <DemoBanner />
      <LeaveBoard initial={leave} employees={employees} today={DEMO.today} actor={DEMO.admin} />
    </>
  );
}
