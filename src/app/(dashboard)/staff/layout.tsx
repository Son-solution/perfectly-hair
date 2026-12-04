import { Suspense } from "react";
import { demoReady } from "@/features/demo/config";
import { DashboardShell } from "@/components/dashboard/Shell";
import { DashboardLoading } from "@/components/dashboard/DashboardLoading";
import { requireArea } from "@/features/auth/guards";
import { ROLE_LABEL } from "@/features/dashboard/domain";
import { DEMO_STAFF_ID, getOwnProfile } from "@/features/dashboard/repository";

/** Session check runs at request time inside <Suspense> (Cache Components) and is never cached. */
export default function StaffLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<DashboardLoading />}>
      <StaffFrame>{children}</StaffFrame>
    </Suspense>
  );
}

async function StaffFrame({ children }: { children: React.ReactNode }) {
  const guard = await requireArea("staff");
  const me = await getOwnProfile(DEMO_STAFF_ID);
  const previewName = me ? `${me.firstName} ${me.lastName}` : "Mitarbeiter";
  return (
    <DashboardShell
      area="staff"
      userName={guard.mode === "auth" ? guard.access.displayName ?? guard.email ?? "Konto" : previewName}
      userRole={guard.mode === "auth" ? ROLE_LABEL[guard.access.role] : "Mitarbeiterin · Vorschau"}
      demo={demoReady}
      auth={guard.mode === "auth"}
    >
      {children}
    </DashboardShell>
  );
}
