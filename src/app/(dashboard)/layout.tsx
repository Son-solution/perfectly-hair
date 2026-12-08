import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { authEnabled } from "@/features/auth/config";
import { dashboardPreviewEnabled } from "@/features/dashboard/preview-gate";

/**
 * Dashboards are reachable only in one of two modes (fail closed otherwise → 404):
 *  - real authentication (Supabase configured, not the client demo): every request is checked
 *    by requireArea() in the admin/staff layouts (session, active profile, role, MFA/AAL2) and
 *    every data access by RLS;
 *  - the design preview with demo data (local development, DASHBOARD_PREVIEW=local, or the
 *    password-protected client demo).
 * A production deployment without a usable Supabase configuration (e.g. Vercel previews,
 * which the deployment gate keeps away from the production database) therefore stays 404 and
 * never falls back to demo data.
 */
export const metadata: Metadata = {
  title: "Verwaltung",
  robots: { index: false, follow: false },
};

export default function DashboardGroupLayout({ children }: { children: React.ReactNode }) {
  if (!authEnabled() && !dashboardPreviewEnabled) notFound();
  return children;
}
