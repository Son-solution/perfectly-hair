import { Suspense } from "react";
import { DashboardShell } from "@/components/dashboard/Shell";
import { DashboardLoading } from "@/components/dashboard/DashboardLoading";
import { requireArea } from "@/features/auth/guards";
import { ROLE_LABEL } from "@/features/dashboard/domain";
import { demoReady } from "@/features/demo/config";
import type { NotificationItem } from "@/components/dashboard/NotificationCenter";
import { fmtDate, fmtTime } from "@/features/dashboard/calc";
import { navBadges, newApplications, openAppointmentRequests, openCorrectionRequests, openLeaveRequests } from "@/features/dashboard/metrics";
import {
  DEMO, listApplications, listAppointments, listAttendance, listEmployees, listLeave,
} from "@/features/dashboard/repository";
import { getAdminLiveData } from "@/features/dashboard/live-overview";
import { salonToday } from "@/features/staff/time";

/** Session check runs at request time inside <Suspense> (Cache Components) and is never cached. */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<DashboardLoading />}>
      <AdminFrame>{children}</AdminFrame>
    </Suspense>
  );
}

async function AdminFrame({ children }: { children: React.ReactNode }) {
  const guard = await requireArea("admin");
  const { badges, notifications } = guard.mode === "auth" ? await liveFrame() : await demoFrame();

  return (
    <DashboardShell
      area="admin"
      userName={guard.mode === "auth" ? guard.access.displayName ?? guard.email ?? "Konto" : "Admin (Demo)"}
      userRole={guard.mode === "auth" ? ROLE_LABEL[guard.access.role] : "Admin · Vorschau"}
      badges={badges}
      notifications={notifications}
      demo={demoReady}
      auth={guard.mode === "auth"}
    >
      {children}
    </DashboardShell>
  );
}

/** Real data (RLS decides what the signed-in admin may see). */
async function liveFrame(): Promise<{ badges: Record<string, number>; notifications: NotificationItem[] }> {
  const d = await getAdminLiveData(salonToday());
  const berlin = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const local = (iso: string) => berlin.format(new Date(iso)).replace(" ", "T");
  const pendingLeave = d.leave.filter((l) => l.status === "beantragt");
  const notifications: NotificationItem[] = [
    ...d.requests.slice(0, 5).map((r): NotificationItem => ({
      id: `n-${r.id}`, kind: "anfrage", title: `Terminanfrage: ${r.customerName}`,
      text: [r.services, r.preferredDate ? `Wunsch ${fmtDate(r.preferredDate)} ${r.preferredTime ?? ""}` : null].filter(Boolean).join(" · "),
      at: local(r.createdAt), href: "/admin/callbacks", read: false,
    })),
    ...d.applications.slice(0, 5).map((a): NotificationItem => ({
      id: `n-${a.id}`, kind: "bewerbung", title: `Neue Bewerbung: ${a.title}`, text: a.name, at: local(a.at), href: `/admin/applications?bewerbung=${a.id}`, read: false,
    })),
    ...pendingLeave.slice(0, 5).map((l): NotificationItem => ({
      id: `n-${l.id}`, kind: "urlaub", title: `Abwesenheitsantrag von ${l.name}`, text: `${fmtDate(l.from)} – ${fmtDate(l.to)}`, at: local(l.at), href: "/admin/leave", read: false,
    })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return {
    badges: { "/admin/callbacks": d.requests.length, "/admin/applications": d.applications.length, "/admin/leave": pendingLeave.length, "/admin/attendance": d.openCorrections },
    notifications,
  };
}

async function demoFrame(): Promise<{ badges: Record<string, number>; notifications: NotificationItem[] }> {
  const [appointments, attendance, leave, applications, employees] = await Promise.all([
    listAppointments(), listAttendance(), listLeave(), listApplications(), listEmployees(),
  ]);
  const badges = navBadges({ appointments, attendance, leave, applications, today: DEMO.today });
  const name = (id: string) => employees.find((e) => e.id === id)?.firstName ?? "Mitarbeiter";

  // Internal notification centre (demo): derived from open items. Phase 5B: `notifications` table.
  const notifications: NotificationItem[] = [
    ...newApplications(applications).map((b): NotificationItem => ({
      id: `n-${b.id}`, kind: "bewerbung", title: `Neue Bewerbung: ${b.position}`, text: `${b.firstName} ${b.lastName}`, at: b.receivedAt, href: "/admin/applications", read: false,
    })),
    ...openAppointmentRequests(appointments, DEMO.today).slice(0, 3).map((a): NotificationItem => ({
      id: `n-${a.id}`, kind: "termin", title: `Terminanfrage: ${a.serviceName}`, text: `${fmtDate(a.start)} ${fmtTime(a.start)} · ${a.customerName}`,
      at: a.history[0]?.at ?? a.start, href: "/admin/callbacks", read: false,
    })),
    ...openCorrectionRequests(attendance).map((r): NotificationItem => ({
      id: `n-${r.id}`, kind: "zeit", title: `Korrekturanfrage von ${name(r.employeeId)}`, text: `Eintrag vom ${fmtDate(r.date)}`,
      at: r.requests.find((q) => q.status === "open")?.at ?? `${r.date}T18:00`, href: "/admin/attendance", read: false,
    })),
    ...openLeaveRequests(leave).map((l): NotificationItem => ({
      id: `n-${l.id}`, kind: "urlaub", title: `Abwesenheitsantrag von ${name(l.employeeId)}`, text: `${fmtDate(l.from)} – ${fmtDate(l.to)}`,
      at: `${l.from}T08:00` < DEMO.now ? `${l.from}T08:00` : "2026-11-23T09:00", href: "/admin/leave", read: true,
    })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  return { badges, notifications };
}
