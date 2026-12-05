import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** Catalogue data for Admin → Leistungen & Preise (connected). Reads with the user's session. */
export type CatPrice = {
  id: string; audience: "herren" | "damen" | "kinder"; locationId: string | null; priceCents: number | null; priceIsFrom: boolean;
  kurz: number | null; mittel: number | null; lang: number | null; durationMin: number | null;
};
export type CatService = {
  id: string; name: string; description: string | null; source: string; sortOrder: number; status: "active" | "inactive" | "archived";
  isVisible: boolean; isBookable: boolean; prices: CatPrice[]; employeeIds: string[];
};
export type CatCategory = {
  id: string; audience: string; label: string; numeral: string; sortOrder: number; isVisible: boolean; eyebrow: string; title: string;
  titleItalic: string; intro: string; teaser: string; heroImageId: string; detailImageId: string; principles: { title: string; text: string }[];
};
export type CatalogueAdmin = {
  services: CatService[]; categories: CatCategory[]; locations: { id: string; name: string; isDefault: boolean }[];
  employees: { id: string; name: string }[];
};
export type PriceHistoryRow = { audience: string; locationId: string | null; priceCents: number | null; priceIsFrom: boolean; kurz: number | null; mittel: number | null; lang: number | null; durationMin: number | null; validFrom: string; validTo: string | null };

type Row = Record<string, unknown>;
const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function getCatalogueAdmin(): Promise<CatalogueAdmin> {
  const sb = await createSupabaseServerClient();
  const [sv, pr, cat, loc, emp, es] = await Promise.all([
    sb.from("services").select("*").order("sort_order"),
    sb.from("service_prices").select("*"),
    sb.from("service_categories").select("*").order("sort_order"),
    sb.from("locations").select("id, name, is_default").eq("is_active", true).order("is_default", { ascending: false }),
    sb.from("employees").select("id, first_name, last_name").eq("is_active", true).order("last_name"),
    sb.from("employee_services").select("employee_id, service_id"),
  ]);
  for (const r of [sv, pr, cat, loc]) if (r.error) throw new Error("Daten konnten nicht geladen werden (Leistungen).");
  const prices = (pr.data ?? []) as Row[];
  const assign = (es.data ?? []) as Row[];
  return {
    services: ((sv.data ?? []) as Row[]).map((s) => ({
      id: s.id as string, name: s.name as string, description: (s.description as string) ?? null, source: s.source as string,
      sortOrder: Number(s.sort_order), status: s.status as CatService["status"], isVisible: s.is_visible === true, isBookable: s.is_bookable === true,
      prices: prices.filter((p) => p.service_id === s.id).map((p) => ({
        id: p.id as string, audience: p.audience as CatPrice["audience"], locationId: (p.location_id as string) ?? null, priceCents: n(p.price_cents),
        priceIsFrom: p.price_is_from === true, kurz: n(p.price_kurz_cents), mittel: n(p.price_mittel_cents), lang: n(p.price_lang_cents), durationMin: n(p.duration_min),
      })),
      employeeIds: assign.filter((a) => a.service_id === s.id).map((a) => a.employee_id as string),
    })),
    categories: ((cat.data ?? []) as Row[]).map((c) => ({
      id: c.id as string, audience: c.audience as string, label: c.label as string, numeral: c.numeral as string, sortOrder: Number(c.sort_order),
      isVisible: c.is_visible === true, eyebrow: c.eyebrow as string, title: c.title as string, titleItalic: c.title_italic as string,
      intro: c.intro as string, teaser: c.teaser as string, heroImageId: c.hero_image_id as string, detailImageId: c.detail_image_id as string,
      principles: (c.principles as CatCategory["principles"]) ?? [],
    })),
    locations: ((loc.data ?? []) as Row[]).map((l) => ({ id: l.id as string, name: l.name as string, isDefault: l.is_default === true })),
    employees: ((emp.data ?? []) as Row[]).map((e) => ({ id: e.id as string, name: `${e.first_name} ${e.last_name}` })),
  };
}

export async function getPriceHistory(serviceId: string): Promise<PriceHistoryRow[]> {
  const sb = await createSupabaseServerClient();
  const { data, error } = await sb.from("service_price_history").select("*").eq("service_id", serviceId).order("valid_from", { ascending: false }).limit(100);
  if (error) throw new Error("Preishistorie konnte nicht geladen werden.");
  return ((data ?? []) as Row[]).map((h) => ({
    audience: h.audience as string, locationId: (h.location_id as string) ?? null, priceCents: n(h.price_cents), priceIsFrom: h.price_is_from === true,
    kurz: n(h.price_kurz_cents), mittel: n(h.price_mittel_cents), lang: n(h.price_lang_cents), durationMin: n(h.duration_min),
    validFrom: h.valid_from as string, validTo: (h.valid_to as string) ?? null,
  }));
}
