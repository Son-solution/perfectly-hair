import Link from "next/link";
import { Suspense } from "react";
import { AddEmployee, AddEmployeeFromUrl } from "@/components/dashboard/admin/AddEmployee";
import { Avatar, Badge, Card, DemoBanner, PageHeader, Table, Td, Th } from "@/components/dashboard/ui";
import { effective, fmtDuration, monthTotals } from "@/features/dashboard/calc";
import { ROLE_LABEL } from "@/features/dashboard/domain";
import { DEMO, listAttendance, listEmployees } from "@/features/dashboard/repository";
import { CreateEmployee, CreateEmployeeFromUrl } from "@/components/dashboard/personal/CreateEmployee";
import { EmptyState } from "@/components/dashboard/ui";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { getOptions, listStaffEmployees } from "@/features/staff/repository";
import { EMPLOYMENT_STATUS_LABEL, type StaffEmployee } from "@/features/staff/types";

/** Real employee directory (Supabase Auth active). The demo view below stays for preview/demo. */
async function LiveEmployees() {
  const ctx = await getAuthContext();
  const perms = ctx.enabled && ctx.access ? ctx.access.permissions : [];
  const [employees, options] = await Promise.all([listStaffEmployees(), getOptions()]);
  const typeLabel = (k: string | null) => options.employmentTypes.find((t) => t.key === k)?.label ?? "–";
  const access = (e: StaffEmployee) => !e.account ? "Kein Zugang" : !e.account.active ? "Gesperrt" : e.account.invitationAccepted ? "Aktiv" : "Eingeladen";
  const canManage = perms.includes("employees.manage");
  const canRoles = perms.includes("roles.manage");
  const visible = employees.filter((e) => !e.archivedAt);
  const archived = employees.length - visible.length;
  return (
    <>
      <PageHeader eyebrow="Betrieb" title="Mitarbeiter" description="Personaldaten, Zugänge, Dienstpläne und Abwesenheiten."
        actions={canManage && <Suspense fallback={<CreateEmployee types={options.employmentTypes} canInviteAdmins={canRoles} />}><CreateEmployeeFromUrl types={options.employmentTypes} canInviteAdmins={canRoles} /></Suspense>} />
      <Card>
        {visible.length === 0 ? (
          <EmptyState title="Noch keine Mitarbeiter" text="Legen Sie den ersten Mitarbeiter an. Zugänge werden per Einladung vergeben." />
        ) : (
          <Table label="Mitarbeiterverzeichnis">
            <thead><tr><Th>Name</Th><Th>Position</Th><Th>Beschäftigung</Th><Th>Vertrag</Th><Th>Zugang</Th></tr></thead>
            <tbody>
              {visible.map((e) => (
                <tr key={e.id} className="hover:bg-dash-raised">
                  <Td>
                    <Link href={`/admin/employees/${e.id}`} className="flex items-center gap-3 font-medium underline-offset-4 hover:underline">
                      <Avatar name={`${e.firstName} ${e.lastName}`} size={32} />
                      <span>{e.firstName} {e.lastName}<span className="block text-xs font-normal text-dash-muted">{e.email ?? "keine E-Mail"}</span></span>
                    </Link>
                  </Td>
                  <Td>{e.position ?? <span className="text-dash-muted">offen</span>}</Td>
                  <Td>{typeLabel(e.employmentType)}<span className="block text-xs text-dash-muted">{EMPLOYMENT_STATUS_LABEL[e.status]}</span></Td>
                  <Td className="tabular-nums">{e.contractHoursWeek !== null ? `${e.contractHoursWeek.toLocaleString("de-DE")} h/Woche` : <span className="text-dash-muted">offen</span>}</Td>
                  <Td><Badge tone={access(e) === "Aktiv" ? "solid" : access(e) === "Gesperrt" ? "strike" : "dashed"}>{access(e)}</Badge>
                    {e.account && e.account.role !== "staff" && <span className="block text-xs text-dash-muted">{ROLE_LABEL[e.account.role]}</span>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {archived > 0 && <p className="mt-4 text-xs text-dash-muted">{archived} archivierte(r) Mitarbeiter ausgeblendet.</p>}
      </Card>
    </>
  );
}

export default async function EmployeesPage() {
  if (authEnabled()) return <LiveEmployees />;
  const [employees, attendance] = await Promise.all([listEmployees(), listAttendance()]);
  const month = DEMO.today.slice(0, 7);
  return (
    <>
      <PageHeader
        eyebrow="Betrieb"
        title="Mitarbeiter"
        description="Verzeichnis, Rollen, Dienstpläne und Stunden im laufenden Monat."
        actions={<Suspense fallback={<AddEmployee />}><AddEmployeeFromUrl /></Suspense>}
      />
      <DemoBanner />
      <Card>
        <Table label="Mitarbeiterverzeichnis">
          <thead><tr><Th>Name</Th><Th>Position</Th><Th>Rolle</Th><Th>Vertrag</Th><Th>Stunden (Monat)</Th><Th>Status heute</Th></tr></thead>
          <tbody>
            {employees.map((e) => {
              const t = monthTotals(e, attendance, month, DEMO.today);
              const rec = attendance.find((r) => r.employeeId === e.id && r.date === DEMO.today);
              const inNow = rec && effective(rec).clockIn && !effective(rec).clockOut;
              return (
                <tr key={e.id} className="hover:bg-dash-raised">
                  <Td>
                    <Link href={`/admin/employees/${e.id}`} className="flex items-center gap-3 font-medium underline-offset-4 hover:underline">
                      <Avatar name={`${e.firstName} ${e.lastName}`} size={32} />
                      <span>{e.firstName} {e.lastName}<span className="block text-xs font-normal text-dash-muted">{e.email}</span></span>
                    </Link>
                  </Td>
                  <Td>{e.position}</Td>
                  <Td><Badge tone={e.role === "staff" ? "muted" : "outline"}>{ROLE_LABEL[e.role]}</Badge></Td>
                  <Td className="tabular-nums">{e.contractHoursWeek} h/Woche</Td>
                  <Td className="tabular-nums">
                    {fmtDuration(t.worked)}
                    <span className="block text-xs text-dash-muted">Soll {fmtDuration(t.scheduled)} · {t.overtime >= 0 ? "+" : ""}{fmtDuration(t.overtime)}</span>
                  </Td>
                  <Td><Badge tone={inNow ? "solid" : "dashed"}>{inNow ? "Eingestempelt" : "Nicht im Dienst"}</Badge></Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      </Card>
    </>
  );
}
