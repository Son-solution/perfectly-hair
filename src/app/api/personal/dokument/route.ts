import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authEnabled } from "@/features/auth/config";
import { requireApi } from "@/features/auth/guards";
import { forbiddenOrigin, json, sameOrigin } from "@/features/auth/http";
import { withinRateLimit } from "@/features/auth/rate-limit";
import { loadAuthContext } from "@/features/auth/session";
import { detectType, pdfLooksActive, readUpload } from "@/features/admin/files";
import { createRouteClient } from "@/lib/supabase/route";

/**
 * Private employee documents (bucket "hr-documents", never public).
 *  POST (multipart): upload by a manager (employees.manage + MFA). Type from the content,
 *        passive PDFs/images only, max 10 MB, random file name, row + file or nothing.
 *  GET ?id=: download for managers or the employee (only when shared). The database checks
 *        and logs the access; the file is served via a 60-second signed URL created with the
 *        user's own session (storage policies check again).
 */
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const EXT = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" } as const;

export async function POST(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const { supabase, apply } = createRouteClient(request);
  const guard = requireApi(await loadAuthContext(supabase), { permissions: ["employees.manage"], mfa: true });
  if (!guard.ok) return apply(guard.response);
  if (!(await withinRateLimit("dokument_upload", guard.userId, 60, 3600))) return apply(json(429, { ok: false, message: "Zu viele Uploads. Bitte später erneut versuchen." }));

  const form = await request.formData().catch(() => null);
  if (!form) return apply(json(400, { ok: false, message: "Ungültige Anfrage." }));
  const meta = z.object({
    employeeId: uuid, kind: z.enum(["vertrag", "vereinbarung", "bescheinigung", "sonstiges"]),
    title: z.string().trim().min(2, "Bitte einen Titel angeben.").max(120), shared: z.enum(["0", "1"]),
  }).safeParse({ employeeId: form.get("employeeId"), kind: form.get("kind"), title: form.get("title"), shared: form.get("shared") ?? "0" });
  if (!meta.success) return apply(json(400, { ok: false, message: meta.error.issues[0]?.message ?? "Bitte prüfen Sie die Angaben." }));
  const up = await readUpload(form.get("file"), 10 * 1024 * 1024);
  if ("error" in up) return apply(json(400, { ok: false, message: up.error }));
  const type = detectType(up.buf);
  if (type !== "application/pdf" && type !== "image/jpeg" && type !== "image/png") return apply(json(400, { ok: false, message: "Erlaubt sind PDF, JPG und PNG." }));
  if (type === "application/pdf" && pdfLooksActive(up.buf)) return apply(json(400, { ok: false, message: "Die PDF-Datei enthält aktive Inhalte (z. B. Skripte) und wird aus Sicherheitsgründen nicht angenommen." }));

  const path = `${meta.data.employeeId}/${randomUUID()}.${EXT[type]}`;
  const { error: upErr } = await supabase.storage.from("hr-documents").upload(path, up.buf, { contentType: type, upsert: false });
  if (upErr) return apply(json(403, { ok: false, message: "Die Datei konnte nicht gespeichert werden (Berechtigung)." }));
  const { error } = await supabase.from("employee_documents").insert({
    employee_id: meta.data.employeeId, kind: meta.data.kind, title: meta.data.title, storage_path: path, mime_type: type,
    size_bytes: up.buf.length, shared_with_employee: meta.data.shared === "1",
  });
  if (error) {
    await supabase.storage.from("hr-documents").remove([path]);
    return apply(json(400, { ok: false, message: "Das Dokument konnte nicht gespeichert werden." }));
  }
  return apply(json(201, { ok: true }));
}

export async function GET(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  const id = request.nextUrl.searchParams.get("id") ?? "";
  if (!uuid.safeParse(id).success) return new NextResponse("Ungültige Anfrage.", { status: 400 });
  const { supabase, apply } = createRouteClient(request);
  const guard = requireApi(await loadAuthContext(supabase));
  if (!guard.ok) return apply(guard.response);
  if (!(await withinRateLimit("dokument_download", guard.userId, 120, 3600))) return apply(new NextResponse("Zu viele Abrufe.", { status: 429 }));
  const { data: path, error } = await supabase.rpc("document_access", { p_id: id });
  if (error || typeof path !== "string") return apply(new NextResponse("Kein Zugriff.", { status: 403, headers: { "Cache-Control": "no-store" } }));
  const { data: signed, error: sErr } = await supabase.storage.from("hr-documents").createSignedUrl(path, 60, { download: true });
  if (sErr || !signed) return apply(new NextResponse("Die Datei ist nicht verfügbar.", { status: 404, headers: { "Cache-Control": "no-store" } }));
  const res = NextResponse.redirect(signed.signedUrl, 303);
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return apply(res);
}
