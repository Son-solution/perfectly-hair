import { z } from "zod";
import { actionRoute, defineAction } from "@/features/admin/action-route";
import { getPriceHistory } from "@/features/admin/catalogue";

/**
 * Service catalogue (Step 11): services with all prices in one transaction (save_service →
 * price history), order, archive, category texts, employee qualifications. Website content
 * caches are revalidated after every change, so the public price lists update immediately.
 */
const sid = z.string().regex(/^[a-z0-9][a-z0-9-]*$/).max(80);
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const cents = z.number().int().min(0).max(100000).nullable();
const WEBSITE = { permissions: ["website.manage" as const], mfa: true };

const price = z.object({
  audience: z.enum(["herren", "damen", "kinder"]), locationId: uuid.nullable(), priceCents: cents, priceIsFrom: z.boolean(),
  kurz: cents, mittel: cents, lang: cents, durationMin: z.number().int().min(5).max(480).nullable(),
}).refine((p) => {
  const l = [p.kurz, p.mittel, p.lang].filter((v): v is number => v !== null);
  return l.length === 0 || p.priceCents === Math.min(...l);
}, "Bei Preisen nach Haarlänge ist der Grundpreis immer der niedrigste Längenpreis.");

export const POST = actionRoute({
  bucket: "katalog_actor",
  actions: {
    speichern: defineAction({
      ...WEBSITE,
      schema: z.object({
        id: sid.optional(), name: z.string().trim().min(2, "Bitte einen Namen angeben.").max(120), description: z.string().trim().max(1000).nullable(),
        status: z.enum(["active", "inactive", "archived"]), isVisible: z.boolean(), isBookable: z.boolean(), sortOrder: z.number().int().min(0).max(10000).optional(),
        prices: z.array(price).max(30), reason: z.string().trim().max(300).optional(),
      }),
      run: async (b, { supabase }) => {
        const { data, error } = await supabase.rpc("save_service", { p: {
          id: b.id ?? null, name: b.name, description: b.description, status: b.status, is_visible: b.isVisible, is_bookable: b.isBookable,
          sort_order: b.sortOrder ?? null, reason: b.reason ?? "",
          prices: b.prices.map((p) => ({ audience: p.audience, location_id: p.locationId, price_cents: p.priceCents, price_is_from: p.priceIsFrom, kurz: p.kurz, mittel: p.mittel, lang: p.lang, duration_min: p.durationMin })),
        } });
        return { error, data: { id: data }, revalidate: ["content"] };
      },
    }),
    reihenfolge: defineAction({
      ...WEBSITE, schema: z.object({ order: z.array(sid).min(1).max(300) }),
      run: async (b, { supabase }) => {
        for (const [i, id] of b.order.entries()) {
          const { error } = await supabase.from("services").update({ sort_order: (i + 1) * 10 }).eq("id", id);
          if (error) return { error };
        }
        return { revalidate: ["content"] };
      },
    }),
    kategorie: defineAction({
      ...WEBSITE,
      schema: z.object({
        id: sid, label: z.string().trim().min(2).max(60), isVisible: z.boolean(), eyebrow: z.string().trim().min(1).max(120), title: z.string().trim().min(1).max(120),
        titleItalic: z.string().trim().min(1).max(160), intro: z.string().trim().min(1).max(1000), teaser: z.string().trim().min(1).max(300),
        heroImageId: sid, detailImageId: sid, principles: z.array(z.object({ title: z.string().trim().min(1).max(80), text: z.string().trim().min(1).max(400) })).max(6),
      }),
      run: async (b, { supabase }) => ({
        error: (await supabase.from("service_categories").update({
          label: b.label, is_visible: b.isVisible, eyebrow: b.eyebrow, title: b.title, title_italic: b.titleItalic, intro: b.intro, teaser: b.teaser,
          hero_image_id: b.heroImageId, detail_image_id: b.detailImageId, principles: b.principles,
        }).eq("id", b.id)).error,
        revalidate: ["content"],
      }),
    }),
    qualifikationen: defineAction({
      permissions: ["employees.manage"], mfa: true, schema: z.object({ serviceId: sid, employeeIds: z.array(uuid).max(200) }),
      run: async (b, { supabase }) => {
        const { data: cur, error: e0 } = await supabase.from("employee_services").select("employee_id").eq("service_id", b.serviceId);
        if (e0) return { error: e0 };
        const have = new Set((cur ?? []).map((r) => r.employee_id as string));
        const want = new Set(b.employeeIds);
        const del = [...have].filter((x) => !want.has(x));
        if (del.length) { const d = await supabase.from("employee_services").delete().eq("service_id", b.serviceId).in("employee_id", del); if (d.error) return { error: d.error }; }
        const add = [...want].filter((x) => !have.has(x)).map((employee_id) => ({ employee_id, service_id: b.serviceId }));
        return { error: add.length ? (await supabase.from("employee_services").insert(add)).error : null };
      },
    }),
    historie: defineAction({
      permissions: ["website.manage"], schema: z.object({ serviceId: sid }),
      run: async (b) => ({ data: { rows: await getPriceHistory(b.serviceId) } }),
    }),
  },
});
