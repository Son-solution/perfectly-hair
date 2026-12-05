import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getSupabasePublicEnv } from "@/lib/env";
import { authCookieOptions } from "./cookies";

/** Paths whose requests carry an auth session (refresh + redirects). Public pages are untouched. */
const AUTH_PREFIXES = ["/admin", "/staff", "/anmelden", "/auth", "/abmelden", "/api/konten", "/api/personal", "/api/termine", "/api/bewerbungen", "/api/zeiterfassung", "/api/lohn", "/api/kommunikation", "/api/verwaltung", "/api/katalog", "/api/berichte", "/api/website", "/vorschau"];
/** Paths that require a signed-in user. */
const PROTECTED_PREFIXES = ["/admin", "/staff"];

const matches = (path: string, prefixes: string[]) => prefixes.some((p) => path === p || path.startsWith(`${p}/`));
export const isAuthPath = (path: string) => matches(path, AUTH_PREFIXES);

const NO_STORE = "private, no-cache, no-store, must-revalidate, max-age=0";

/**
 * Refreshes the Supabase session (rotating tokens are written back as cookies) and redirects
 * signed-out users away from protected areas.
 *
 * This is a convenience layer only. Real authorization happens in the dashboard layouts, in
 * every route handler (src/features/auth/guards.ts) and in Postgres RLS.
 */
export async function updateSession(request: NextRequest): Promise<NextResponse> {
  const { url, key } = getSupabasePublicEnv();
  let response = NextResponse.next({ request });

  const supabase = createServerClient(url, key, {
    cookieOptions: authCookieOptions,
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
        for (const [k, v] of Object.entries(headers ?? {})) response.headers.set(k, v);
      },
    },
  });

  // Do not run code between createServerClient and getClaims (session refresh happens here).
  const { data } = await supabase.auth.getClaims();
  const signedIn = Boolean(data?.claims?.sub);
  const { pathname, search } = request.nextUrl;

  if (!signedIn && matches(pathname, PROTECTED_PREFIXES)) {
    const target = request.nextUrl.clone();
    target.pathname = "/anmelden";
    target.search = "";
    target.searchParams.set("weiter", `${pathname}${search}`);
    const redirect = NextResponse.redirect(target, 307);
    // keep any cookie changes (e.g. cleared, expired session)
    for (const c of response.cookies.getAll()) redirect.cookies.set(c);
    redirect.headers.set("Cache-Control", NO_STORE);
    redirect.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    return redirect;
  }

  // Authenticated and auth pages must never be cached by shared caches.
  response.headers.set("Cache-Control", NO_STORE);
  response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  return response;
}
