import { NextResponse, type NextRequest } from "next/server";
import { authEnabled } from "@/features/auth/config";
import { requireApi } from "@/features/auth/guards";
import { loadAuthContext } from "@/features/auth/session";
import { toStatus } from "@/features/communication/repository";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Lightweight synchronisation endpoint (GET): unread counters + latest notification id in ONE
 * database call. Polled by the single client sync (one per browser, visible tabs only, ~60 s);
 * the session token never leaves the httpOnly cookies. No caching.
 */
export async function GET(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  const { supabase, apply } = createRouteClient(request);
  const guard = requireApi(await loadAuthContext(supabase), {});
  if (!guard.ok) return apply(guard.response);
  const { data, error } = await supabase.rpc("notification_status");
  if (error) return apply(NextResponse.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } }));
  return apply(NextResponse.json({ ok: true, status: toStatus(data as Record<string, unknown> | null) }, { headers: { "Cache-Control": "no-store, private" } }));
}
