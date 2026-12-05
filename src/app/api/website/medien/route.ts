import { randomUUID } from "node:crypto";
import { revalidateTag } from "next/cache";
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
 * Public website media (bucket "website-media"). Upload or safe replacement (same id, new
 * file → every reference keeps working). Images are validated by content, re-encoded as WebP
 * (max. 2000 px, no metadata) – no paid image service. website.manage + MFA.
 */
const mediaId = z.string().regex(/^[a-z0-9][a-z0-9-]{1,60}$/, "Bild-ID: Kleinbuchstaben, Ziffern und Bindestriche.");

export async function POST(request: NextRequest) {
  if (!authEnabled()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request)) return forbiddenOrigin();
  const { supabase, apply } = createRouteClient(request);
  const guard = requireApi(await loadAuthContext(supabase), { permissions: ["website.manage"], mfa: true });
  if (!guard.ok) return apply(guard.response);
  if (!(await withinRateLimit("medien_upload", guard.userId, 120, 3600))) return apply(json(429, { ok: false, message: "Zu viele Uploads. Bitte später erneut versuchen." }));
  const form = await request.formData().catch(() => null);
  if (!form) return apply(json(400, { ok: false, message: "Ungültige Anfrage." }));
  const replace = form.get("replace") === "1";
  const meta = z.object({ id: mediaId, alt: z.string().trim().min(3, "Bitte einen Alternativtext (mind. 3 Zeichen) angeben.").max(200).optional() })
    .safeParse({ id: form.get("id"), alt: form.get("alt") || undefined });
  if (!meta.success) return apply(json(400, { ok: false, message: meta.error.issues[0]?.message ?? "Bitte prüfen Sie die Angaben." }));
  if (!replace && !meta.data.alt) return apply(json(400, { ok: false, message: "Bitte einen Alternativtext angeben." }));
  const up = await readUpload(form.get("file"), 12 * 1024 * 1024);
  if ("error" in up) return apply(json(400, { ok: false, message: up.error }));
  const type = detectType(up.buf);
  if (type !== "image/jpeg" && type !== "image/png" && type !== "image/webp") return apply(json(400, { ok: false, message: "Erlaubt sind JPG, PNG und WebP." }));
  let img;
  try { img = await toWebp(up.buf, { maxWidth: 2000, maxHeight: 2000, quality: 80 }); } catch { return apply(json(400, { ok: false, message: "Das Bild konnte nicht gelesen werden." })); }
  if (img.size > 3 * 1024 * 1024) return apply(json(400, { ok: false, message: "Das Bild ist nach der Optimierung noch zu groß." }));

  const path = `salon/${meta.data.id}-${randomUUID().slice(0, 8)}.webp`;
  const { error: upErr } = await supabase.storage.from("website-media").upload(path, img.data, { contentType: "image/webp", upsert: false, cacheControl: "31536000" });
  if (upErr) return apply(json(403, { ok: false, message: "Das Bild konnte nicht gespeichert werden (Berechtigung)." }));

  if (replace) {
    const { data: old, error } = await supabase.rpc("replace_media_file", { p_id: meta.data.id, p_path: path, p_width: img.width, p_height: img.height, p_size: img.size, p_mime: "image/webp" });
    if (error) { await supabase.storage.from("website-media").remove([path]); return apply(json(400, { ok: false, message: "Das Bild konnte nicht ersetzt werden." })); }
    if (typeof old === "string") await supabase.storage.from("website-media").remove([old]);
  } else {
    const { error } = await supabase.from("media_assets").insert({
      id: meta.data.id, storage_path: path, alt: meta.data.alt, width: img.width, height: img.height, size_bytes: img.size, mime_type: "image/webp",
    });
    if (error) {
      await supabase.storage.from("website-media").remove([path]);
      return apply(json(error.code === "23505" ? 409 : 400, { ok: false, message: error.code === "23505" ? "Diese Bild-ID ist bereits vergeben." : "Das Bild konnte nicht gespeichert werden." }));
    }
  }
  revalidateTag("content", { expire: 0 });
  return apply(json(201, { ok: true, width: img.width, height: img.height, size: img.size }));
}
