import { NextResponse, type NextRequest } from "next/server";
import { authEnabled } from "@/features/auth/config";
import { forbiddenOrigin, redirectTo, sameOrigin } from "@/features/auth/http";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Sign-out (form POST). Revokes this session's refresh token at Supabase Auth and clears the
 * auth cookies. Other devices of the same user stay signed in (scope "local").
 */
export async function POST(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const { supabase, apply } = createRouteClient(request);
  await supabase.auth.signOut({ scope: "local" });
  const res = apply(redirectTo(request, "/anmelden", { hinweis: "abgemeldet" }));
  // belt and braces: expire any remaining Supabase auth cookie chunks
  for (const c of request.cookies.getAll()) {
    if (c.name.startsWith("sb-") && c.name.includes("-auth-token")) res.cookies.set(c.name, "", { path: "/", maxAge: 0 });
  }
  return res;
}
