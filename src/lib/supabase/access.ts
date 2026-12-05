/**
 * Which deployments may talk to Supabase at all (Step 12.1). Pure function, unit-tested in
 * src/lib/supabase/access.test.mjs. Fail closed:
 *  - client demo (DEMO_ENVIRONMENT=client-demo): never – the demo shows fictional data only
 *  - Vercel Production: yes
 *  - Vercel Preview / Development: only when explicitly pointed at a SEPARATE non-production
 *    project: SUPABASE_PREVIEW_PROJECT_REF = project of NEXT_PUBLIC_SUPABASE_URL and
 *    SUPABASE_PRODUCTION_PROJECT_REF set and different. Otherwise no database access, even if
 *    production variables were copied into the preview scope by mistake.
 *  - unknown Vercel environment: no
 *  - local machine (no VERCEL): yes – destructive tools are protected separately by the
 *    database environment marker (supabase/scripts/lib/target-guard.mjs)
 * In the browser the server-only variables are undefined → the server decides; the app's
 * browser code does not use Supabase directly (session cookies are httpOnly).
 */
export type AccessInput = {
  supabaseUrl?: string;
  vercel?: string;
  vercelEnv?: string;
  demo?: string;
  previewRef?: string;
  productionRef?: string;
};

export function projectRefOf(url?: string): string | null {
  if (!url) return null;
  try {
    const m = /^([a-z0-9]{20})\.supabase\.co$/.exec(new URL(url).hostname);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export function supabaseAccess(e: AccessInput): { allowed: boolean; reason: string } {
  if (e.demo === "client-demo") return { allowed: false, reason: "demo" };
  if (!e.vercel && !e.vercelEnv) return { allowed: true, reason: "local" };
  if (e.vercelEnv === "production") return { allowed: true, reason: "vercel-production" };
  if (e.vercelEnv === "preview" || e.vercelEnv === "development") {
    const ref = projectRefOf(e.supabaseUrl);
    const ok = !!ref && !!e.previewRef && !!e.productionRef && ref === e.previewRef && ref !== e.productionRef;
    return ok ? { allowed: true, reason: "vercel-preview-separate-project" } : { allowed: false, reason: "vercel-preview-without-separate-project" };
  }
  return { allowed: false, reason: "vercel-unknown-environment" };
}
