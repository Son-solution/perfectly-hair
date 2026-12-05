import Link from "next/link";
import { notFound } from "next/navigation";
import { EmployeeProfile } from "@/components/dashboard/admin/EmployeeProfile";
import { EmployeeRecord } from "@/components/dashboard/personal/EmployeeRecord";
import { DemoBanner } from "@/components/dashboard/ui";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import {
  DEMO, getEmployee, getServiceCatalogue, listAppointments, listAttendance, listEmployees, listLeave,
  listPayrollAdjustments, listPayrollProfiles,
} from "@/features/dashboard/repository";
import { getEmployeeExtras } from "@/features/staff/extras";
import { getOptions, getStaffEmployee } from "@/features/staff/repository";
import { salonToday } from "@/features/staff/time";

export async function generateStaticParams() {
  return (await listEmployees()).map((e) => ({ id: e.id }));
}

/** Real employee record (Supabase Auth active). */
async function LiveRecord({ id }: { id: string }) {
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const ctx = await getAuthContext();
  const perms = ctx.enabled && ctx.access ? ctx.access.permissions : [];
  const today = salonToday();
  const year = Number(today.slice(0, 4));
  const manage = perms.includes("employees.manage");
  const [record, options, extras] = await Promise.all([getStaffEmployee(id, year), getOptions(), manage ? getEmployeeExtras(id) : Promise.resolve(null)]);
  if (!record) notFound();
  return (
    <>
      <Link href="/admin/employees" className="mb-4 inline-flex text-xs text-dash-muted hover:text-dash-text">← Alle Mitarbeiter</Link>
      <EmployeeRecord {...record} options={options} year={year} today={today} extras={extras}
        can={{ manage: perms.includes("employees.manage"), leave: perms.includes("leave.manage"), roles: perms.includes("roles.manage") }} />
    </>
  );
}

export default async function EmployeeProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (authEnabled()) return <LiveRecord id={id} />;
  const employee = await getEmployee(id);
  if (!employee) notFound();
  const [appointments, attendance, leave, profiles, adjustments, services] = await Promise.all([
    listAppointments(), listAttendance(), listLeave(), listPayrollProfiles(), listPayrollAdjustments(), getServiceCatalogue(),
  ]);
  return (
    <>
      <Link href="/admin/employees" className="mb-4 inline-flex text-xs text-dash-muted hover:text-dash-text">← Alle Mitarbeiter</Link>
      <DemoBanner />
      <EmployeeProfile
        employee={employee}
        today={DEMO.today}
        appointments={appointments.filter((a) => a.employeeId === id)}
        attendance={attendance.filter((r) => r.employeeId === id)}
        leave={leave.filter((l) => l.employeeId === id)}
        payroll={profiles.find((p) => p.employeeId === id) ?? null}
        adjustments={adjustments.filter((a) => a.employeeId === id)}
        services={Object.entries(services).map(([sid, s]) => ({ id: sid, name: s.name }))}
      />
    </>
  );
}
