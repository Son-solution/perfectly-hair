import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { getSupabasePublicEnv } from "@/lib/env";
import { createSupabasePublicClient } from "@/lib/supabase/public";

/**
 * Published website content from the database (Step 11). Read with the ANONYMOUS key only,
 * so RLS guarantees that nothing unpublished (drafts, hidden services, profiles without
 * consent, internal notes) can ever reach the public site or its cache.
 *
 * Cached ('use cache', tag "content"); every admin change calls revalidateTag("content").
 * On a database error the function returns null and the repository keeps the approved
 * baseline from src/content/data (short cache life, so the next request retries).
 */
export type RemoteContent = {
  business: Record<string, unknown> | null;
  location: Record<string, unknown> | null;
  hours: { weekday: number; opens: string; closes: string }[];
  booking: Record<string, unknown> | null;
  walkIn: { audience: string; weekday: number }[];
  closures: { starts_on: string; ends_on: string; label: string }[];
  categories: Record<string, unknown>[];
  services: Record<string, unknown>[];
  prices: Record<string, unknown>[];
  profiles: Record<string, unknown>[];
  media: Record<string, unknown>[];
  documents: { key: string; published: unknown }[];
  storageBase: string;
};

export async function getRemoteContent(): Promise<RemoteContent | null> {
  "use cache";
  cacheTag("content");
  try {
    const sb = createSupabasePublicClient();
    const { data: loc, error: le } = await sb.from("locations")
      .select("id, name, street, postal_code, city, country, phone_display, phone_e164, email").eq("is_default", true).maybeSingle();
    if (le) throw le;
    const locId = (loc?.id as string | undefined) ?? "00000000-0000-0000-0000-000000000000";
    const today = new Date().toISOString().slice(0, 10);
    const [biz, hrs, book, walk, exc, cat, svc, pr, prof, med, docs] = await Promise.all([
      sb.from("business_settings").select("name, short_name, tagline, description, social, bookings_enabled, owner_name, vat_id, chamber, registration_number").maybeSingle(),
      sb.from("opening_hours").select("weekday, opens, closes").eq("location_id", locId),
      sb.from("booking_settings").select("mode, online_booking_active, approval_mode, cancellation_policy, walk_in_enabled, walk_in_title, walk_in_text, walk_in_booking_notice").eq("location_id", locId).maybeSingle(),
      sb.from("walk_in_rules").select("audience, weekday").eq("location_id", locId),
      sb.from("opening_exceptions").select("starts_on, ends_on, kind, label").eq("location_id", locId).eq("kind", "closed").gte("ends_on", today).order("starts_on").limit(20),
      sb.from("service_categories").select("id, audience, label, numeral, sort_order, is_visible, eyebrow, title, title_italic, intro, teaser, hero_image_id, detail_image_id, principles").order("sort_order"),
      sb.from("services").select("id, name, description, sort_order, status, is_visible, is_bookable").order("sort_order"),
      sb.from("service_prices").select("service_id, audience, location_id, price_cents, price_is_from, price_kurz_cents, price_mittel_cents, price_lang_cents, duration_min").is("location_id", null),
      sb.from("employee_public_profiles").select("slug, display_name, role_label, bio, photo_media_id, specializations, sort_order, is_bookable").order("sort_order"),
      sb.from("media_assets").select("id, storage_path, alt, width, height, position, sort_order"),
      sb.from("site_content").select("key, published"),
    ]);
    for (const r of [biz, hrs, book, walk, exc, cat, svc, pr, prof, med, docs]) if (r.error) throw r.error;
    cacheLife("hours");
    return {
      business: (biz.data as Record<string, unknown>) ?? null,
      location: (loc as Record<string, unknown>) ?? null,
      hours: ((hrs.data ?? []) as { weekday: number; opens: string; closes: string }[]),
      booking: (book.data as Record<string, unknown>) ?? null,
      walkIn: (walk.data ?? []) as { audience: string; weekday: number }[],
      closures: (exc.data ?? []) as { starts_on: string; ends_on: string; label: string }[],
      categories: (cat.data ?? []) as Record<string, unknown>[],
      services: (svc.data ?? []) as Record<string, unknown>[],
      prices: (pr.data ?? []) as Record<string, unknown>[],
      profiles: (prof.data ?? []) as Record<string, unknown>[],
      media: (med.data ?? []) as Record<string, unknown>[],
      documents: (docs.data ?? []) as { key: string; published: unknown }[],
      storageBase: `${getSupabasePublicEnv().url}/storage/v1/object/public/website-media/`,
    };
  } catch {
    cacheLife("minutes");
    return null;
  }
}
