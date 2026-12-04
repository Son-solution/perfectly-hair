import "server-only";
import { createServerClient } from "@supabase/ssr";
import type { NextRequest, NextResponse } from "next/server";
import { getSupabasePublicEnv } from "@/lib/env";
import { authCookieOptions } from "./cookies";

type CookieWrite = { name: string; value: string; options: Record<string, unknown> };

/**
 * Supabase client for Route Handlers. Cookie writes (sign-in, refresh, MFA upgrade,
 * sign-out) are collected and applied explicitly to the response that is returned, so they
 * can never get lost on a redirect.
 */
export function createRouteClient(request: NextRequest) {
  const { url, key } = getSupabasePublicEnv();
  const writes: CookieWrite[] = [];
  const headers: Record<string, string> = {};

  const supabase = createServerClient(url, key, {
    cookieOptions: authCookieOptions,
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, cacheHeaders) {
        for (const c of cookiesToSet) {
          request.cookies.set(c.name, c.value);
          writes.push({ name: c.name, value: c.value, options: c.options as Record<string, unknown> });
        }
        Object.assign(headers, cacheHeaders ?? {});
      },
    },
  });

  /** Apply collected cookie writes + no-store headers to the outgoing response. */
  function apply<T extends NextResponse>(res: T): T {
    for (const w of writes) res.cookies.set(w.name, w.value, w.options);
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
    res.headers.set("Cache-Control", "private, no-cache, no-store, must-revalidate, max-age=0");
    res.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    return res;
  }

  return { supabase, apply };
}
