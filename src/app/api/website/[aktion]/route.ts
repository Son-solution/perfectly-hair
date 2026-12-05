import { z } from "zod";
import { json } from "@/features/auth/http";
import { actionRoute, defineAction } from "@/features/admin/action-route";
import { LEGAL_KEYS, validateDocument } from "@/features/admin/cms";

/**
 * Website CMS (Step 11): drafts → preview → publication (versioned) → rollback.
 * website.manage + MFA. Every draft is validated server-side (schema, protected layout,
 * safe links, existing images). Only publication changes the public site (revalidate).
 */
const key = z.string().regex(/^(page:[a-z0-9-]{0,40}|site:settings|gallery)$/);
const mediaId = z.string().regex(/^[a-z0-9][a-z0-9-]*$/).max(80);
const WEB = { permissions: ["website.manage" as const], mfa: true };

export const POST = actionRoute({
  bucket: "website_actor",
  actions: {
    entwurf: defineAction({
      ...WEB, schema: z.object({ key, content: z.unknown() }),
      run: async (b, { supabase }) => {
        const v = await validateDocument(b.key, b.content);
        if ("error" in v) return { response: json(400, { ok: false, message: v.error }) };
        return { error: (await supabase.rpc("save_content_draft", { p_key: b.key, p_content: v.value })).error };
      },
    }),
    verwerfen: defineAction({
      ...WEB, schema: z.object({ key }),
      run: async (b, { supabase }) => ({ error: (await supabase.rpc("discard_content_draft", { p_key: b.key })).error }),
    }),
    veroeffentlichen: defineAction({
      ...WEB, schema: z.object({ key, note: z.string().trim().max(300).optional(), legalConfirmed: z.boolean().default(false) }),
      run: async (b, { supabase }) => {
        if (LEGAL_KEYS.includes(b.key) && !b.legalConfirmed) return { response: json(400, { ok: false, message: "Rechtstexte bitte erst nach rechtlicher Prüfung veröffentlichen und dies bestätigen." }) };
        // the stored draft is validated again (it may predate a schema or media change)
        const { data: cur } = await supabase.from("site_content").select("draft").eq("key", b.key).maybeSingle();
        if (cur?.draft) {
          const v = await validateDocument(b.key, cur.draft);
          if ("error" in v) return { response: json(400, { ok: false, message: v.error }) };
        }
        const { data, error } = await supabase.rpc("publish_content", { p_key: b.key, p_note: b.note ?? null, p_legal_confirmed: b.legalConfirmed });
        return { error, data: { version: data }, revalidate: ["content"] };
      },
    }),
    wiederherstellen: defineAction({
      ...WEB, schema: z.object({ key, version: z.number().int().positive() }),
      run: async (b, { supabase }) => ({ error: (await supabase.rpc("restore_content_version", { p_key: b.key, p_version: b.version })).error }),
    }),
    versionen: defineAction({
      ...WEB, schema: z.object({ key }),
      run: async (b, { supabase }) => {
        const { data, error } = await supabase.from("site_content_versions").select("version, note, legal_confirmed, created_at, created_by").eq("key", b.key).order("version", { ascending: false }).limit(50);
        return { error, data: { rows: data ?? [] } };
      },
    }),
    medium: defineAction({
      ...WEB,
      schema: z.object({ id: mediaId, alt: z.string().trim().min(3, "Bitte einen Alternativtext (mind. 3 Zeichen) angeben.").max(200), focal: z.string().regex(/^[0-9]{1,3}% [0-9]{1,3}%$/).nullable(), sortOrder: z.number().int().min(0).max(10000) }),
      run: async (b, { supabase }) => {
        const { data, error } = await supabase.from("media_assets").update({ alt: b.alt, position: b.focal, sort_order: b.sortOrder }).eq("id", b.id).select("id");
        if (!error && !data?.length) return { response: json(404, { ok: false, message: "Bild nicht gefunden." }) };
        return { error, revalidate: ["content"] };
      },
    }),
    "medium-loeschen": defineAction({
      ...WEB, schema: z.object({ id: mediaId }),
      run: async (b, { supabase }) => {
        const { data: path, error } = await supabase.rpc("delete_media", { p_id: b.id });
        if (error) return { error };
        const rm = await supabase.storage.from("website-media").remove([path as string]);
        return { revalidate: ["content"], data: rm.error ? { warning: "Der Eintrag wurde gelöscht, die Datei konnte nicht entfernt werden." } : {} };
      },
    }),
  },
});
