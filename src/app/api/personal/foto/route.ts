import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authEnabled } from "@/features/auth/config";
import { requireApi } from "@/features/auth/guards";
import { forbiddenOrigin, json, sameOrigin } from "@/features/auth/http";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { loadAuthContext } from "@/features/auth/session";
import { detectType, readUpload, toWebp } from "@/features/admin/files";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Internal employee photo (bucket "employee-photos", private). Never published automatically:
 * the website team page only uses images from the public media library, chosen explicitly
 * together with a recorded consent.
 *  POST (multipart): manager uploads JPG/PNG/WebP → square 600 px WebP without metadata.
 *  DELETE ?employeeId=: remove the photo.
 *  GET ?employeeId=: 60-second signed URL (own photo or employees.view).
 */
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

export async function POST(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const { supabase, apply } = createRouteClient(request);
  const guard = requireApi(await loadAuthContext(supabase), { permissions: ["employees.manage"], mfa: true });
  if (!guard.ok) return apply(guard.response);
  if (!(await withinRateLimit("foto_upload", guard.userId, 60, 3600))) return apply(json(429, { ok: false, message: "Zu viele Uploads. Bitte später erneut versuchen." }));
  const form = await request.formData().catch(() => null);
  const employeeId = String(form?.get("employeeId") ?? "");
  if (!form || !uuid.safeParse(employeeId).success) return apply(json(400, { ok: false, message: "Ungültige Anfrage." }));
  const up = await readUpload(form.get("file"), 8 * 1024 * 1024);
  if ("error" in up) return apply(json(400, { ok: false, message: up.error }));
  const type = detectType(up.buf);
  if (type !== "image/jpeg" && type !== "image/png" && type !== "image/webp") return apply(json(400, { ok: false, message: "Erlaubt sind JPG, PNG und WebP." }));
  let img;
  try { img = await toWebp(up.buf, { maxWidth: 600, maxHeight: 600, square: true }); } catch { return apply(json(400, { ok: false, message: "Das Bild konnte nicht gelesen werden." })); }

  const { data: emp } = await supabase.from("employees").select("photo_path").eq("id", employeeId).maybeSingle();
  const path = `${employeeId}/${randomUUID()}.webp`;
  const { error: upErr } = await supabase.storage.from("employee-photos").upload(path, img.data, { contentType: "image/webp", upsert: false });
  if (upErr) return apply(json(403, { ok: false, message: "Das Foto konnte nicht gespeichert werden (Berechtigung)." }));
  const { data: rows, error } = await supabase.from("employees").update({ photo_path: path }).eq("id", employeeId).select("id");
  if (error || !rows?.length) {
    await supabase.storage.from("employee-photos").remove([path]);
    return apply(json(403, { ok: false, message: "Das Foto konnte nicht gespeichert werden." }));
  }
  if (emp?.photo_path) await supabase.storage.from("employee-photos").remove([emp.photo_path as string]);
  return apply(json(201, { ok: true }));
}

export async function DELETE(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const employeeId = request.nextUrl.searchParams.get("employeeId") ?? "";
  if (!uuid.safeParse(employeeId).success) return json(400, { ok: false, message: "Ungültige Anfrage." });
  const { supabase, apply } = createRouteClient(request);
  const guard = requireApi(await loadAuthContext(supabase), { permissions: ["employees.manage"], mfa: true });
  if (!guard.ok) return apply(guard.response);
  const { data: emp } = await supabase.from("employees").select("photo_path").eq("id", employeeId).maybeSingle();
  const { error } = await supabase.from("employees").update({ photo_path: null }).eq("id", employeeId);
  if (error) return apply(json(403, { ok: false, message: "Für diese Aktion fehlt die Berechtigung." }));
  if (emp?.photo_path) await supabase.storage.from("employee-photos").remove([emp.photo_path as string]);
  return apply(json(200, { ok: true }));
}

export async function GET(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  const employeeId = request.nextUrl.searchParams.get("employeeId") ?? "";
  if (!uuid.safeParse(employeeId).success) return new NextResponse("Ungültige Anfrage.", { status: 400 });
  const { supabase, apply } = createRouteClient(request);
  const guard = requireApi(await loadAuthContext(supabase));
  if (!guard.ok) return apply(guard.response);
  const { data: emp } = await supabase.from("employees").select("photo_path").eq("id", employeeId).maybeSingle();
  if (!emp?.photo_path) return apply(new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } }));
  const { data: signed } = await supabase.storage.from("employee-photos").createSignedUrl(emp.photo_path as string, 60);
  if (!signed) return apply(new NextResponse(null, { status: 403, headers: { "Cache-Control": "no-store" } }));
  const res = NextResponse.redirect(signed.signedUrl, 303);
  res.headers.set("Cache-Control", "no-store");
  return apply(res);
}
