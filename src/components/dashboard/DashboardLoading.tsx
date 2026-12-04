/** Fallback while the session is checked (same dark sidebar + grey surface as the Shell). */
export function DashboardLoading() {
  return (
    <div className="dash min-h-dvh bg-dash-bg" aria-busy="true" aria-label="Wird geladen">
      <div className="fixed inset-y-0 left-0 hidden w-64 bg-dash-sidebar lg:block" />
      <div className="h-16 border-b border-dash-border bg-dash-header lg:pl-64" />
    </div>
  );
}
