import "server-only";
import { z } from "zod";
import { business as businessData, navigation as navigationData, siteSettings as settingsData } from "./data/business";
import { categories as categoryData, employees as employeeData, gallery as galleryData, services as serviceData } from "./data/catalogue";
import { media as mediaData } from "./data/media";
import { pages as pageData } from "./data/pages";
import type { RemoteContent } from "./remote";
import {
  business, category, employee, galleryItem, mediaAsset, navigation, page, service, siteSettings,
  type Business, type Category, type Employee, type GalleryItem, type MediaAsset, type Navigation, type Page, type Service, type SiteSettings,
} from "./schema";

/**
 * Content store = approved baseline (src/content/data, validated once) + published database
 * overlay (Step 11). Every overlay part is validated with the SAME Zod schema; an invalid or
 * inconsistent part is dropped (baseline kept) instead of breaking the site.
 */
export type ContentStore = {
  business: Business;
  navigation: Navigation;
  settings: SiteSettings;
  categories: Category[];
  services: Service[];
  employees: Employee[];
  gallery: GalleryItem[];
  media: Map<string, MediaAsset>;
  pages: Page[];
};
export type Drafts = { pages?: Record<string, unknown>; settings?: unknown; gallery?: unknown };

let baseline: ContentStore | null = null;

export function baseStore(): ContentStore {
  if (baseline) return baseline;
  const mediaList = z.array(mediaAsset).parse(mediaData);
  const s: ContentStore = {
    business: business.parse(businessData),
    navigation: navigation.parse(navigationData),
    settings: siteSettings.parse(settingsData),
    categories: z.array(category).parse(categoryData),
    services: z.array(service).parse(serviceData),
    employees: z.array(employee).parse(employeeData),
    gallery: z.array(galleryItem).parse(galleryData),
    media: new Map(mediaList.map((m) => [m.id, m])),
    pages: z.array(page).parse(pageData),
  };
  const missing = referenceErrors(s);
  if (missing.length) throw new Error(`Content reference errors:\n${missing.join("\n")}`);
  baseline = s;
  return s;
}

/** Referential integrity: every imageId / employeeId must exist (like foreign keys). */
export function referenceErrors(s: Pick<ContentStore, "categories" | "gallery" | "employees" | "navigation" | "services" | "pages" | "media">): string[] {
  const missing: string[] = [];
  const img = (ref: string | null | undefined, where: string) => { if (ref && !s.media.has(ref)) missing.push(`${where} → media "${ref}"`); };
  s.categories.forEach((c) => { img(c.heroImageId, `category ${c.id}`); img(c.detailImageId, `category ${c.id}`); });
  s.gallery.forEach((g) => img(g.imageId, `gallery ${g.id}`));
  s.employees.forEach((e) => img(e.imageId, `employee ${e.id}`));
  s.navigation.menu.forEach((m) => img(m.imageId, `menu ${m.href}`));
  const staff = new Set(s.employees.map((e) => e.id));
  s.services.forEach((sv) => sv.employeeIds.forEach((e) => { if (!staff.has(e)) missing.push(`service ${sv.id} → employee "${e}"`); }));
  for (const p of s.pages) {
    for (const sec of p.sections) {
      const where = `page "${p.slug}" section ${sec.id}`;
      if ("imageId" in sec) img(sec.imageId as string | null, where);
      if ("imageIds" in sec) (sec.imageIds as string[]).forEach((i) => img(i, where));
      if (sec.type === "hero-cinematic") sec.slides.forEach((sl) => { img(sl.imageId, where); img(sl.insetImageId, where); });
    }
  }
  return missing;
}

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
const hm = (v: unknown) => String(v).slice(0, 5);
const seedOf = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 1000;

/** Merges the published database content (and, for previews, drafts) over the baseline. */
export function buildStore(remote: RemoteContent | null, drafts?: Drafts): ContentStore {
  const base = baseStore();
  if (!remote && !drafts) return base;
  const s: ContentStore = { ...base, media: new Map(base.media) };

  if (remote) {
    // media library (public bucket) – uploaded photos are genuine salon photos (no "Symbolbild")
    for (const m of remote.media) {
      const asset = mediaAsset.safeParse({
        id: m.id, src: `${remote.storageBase}${m.storage_path}`, alt: m.alt, width: m.width ?? undefined, height: m.height ?? undefined,
        position: m.position ?? undefined, seed: seedOf(String(m.id)),
      });
      if (asset.success) s.media.set(asset.data.id, asset.data);
    }

    // business data, hours, booking, walk-in (database = source of truth)
    const b = remote.business, l = remote.location, bk = remote.booking;
    if (b) {
      const hours = base.business.hours.map((h) => {
        const iv = remote.hours.filter((x) => Number(x.weekday) === h.weekday).sort((u, v) => String(u.opens).localeCompare(String(v.opens)));
        return { ...h, opens: iv.length ? hm(iv[0].opens) : null, closes: iv.length ? hm(iv[iv.length - 1].closes) : null };
      });
      const rules = (["herren", "damen", "kinder"] as const)
        .map((a) => ({ audience: a, weekdays: remote.walkIn.filter((w) => w.audience === a).map((w) => Number(w.weekday)).sort() }))
        .filter((r) => r.weekdays.length > 0);
      const candidate = {
        ...base.business,
        name: str(b.name) ?? base.business.name, shortName: str(b.short_name) ?? base.business.shortName,
        tagline: str(b.tagline) ?? base.business.tagline, description: str(b.description) ?? base.business.description,
        social: Array.isArray(b.social) ? (b.social as { label: string; href: string }[]).filter((x) => x?.label && /^https:\/\//.test(x.href ?? "")) : base.business.social,
        address: l ? { street: str(l.street) ?? base.business.address.street, postalCode: str(l.postal_code) ?? base.business.address.postalCode, city: str(l.city) ?? base.business.address.city, country: str(l.country) ?? base.business.address.country } : base.business.address,
        phone: l && str(l.phone_display) && str(l.phone_e164) ? { display: String(l.phone_display), e164: String(l.phone_e164) } : base.business.phone,
        email: (l && str(l.email)) ?? base.business.email,
        hours,
        holidays: remote.closures.map((c) => ({ date: c.starts_on, label: c.label })),
        booking: bk ? {
          mode: b.bookings_enabled === false ? "DISABLED" : (bk.mode as Business["booking"]["mode"]),
          onlineBookingActive: bk.online_booking_active === true,
          cancellationPolicy: str(bk.cancellation_policy),
          approvalMode: (str(bk.approval_mode) as Business["booking"]["approvalMode"]) ?? null,
        } : base.business.booking,
        walkIn: bk ? {
          enabled: bk.walk_in_enabled === true && rules.length > 0, rules: rules.length ? rules : base.business.walkIn.rules,
          title: str(bk.walk_in_title) ?? base.business.walkIn.title, text: str(bk.walk_in_text) ?? base.business.walkIn.text,
          bookingNotice: str(bk.walk_in_booking_notice) ?? base.business.walkIn.bookingNotice,
        } : base.business.walkIn,
        legal: { ownerName: str(b.owner_name), vatId: str(b.vat_id), chamber: str(b.chamber), registrationNumber: str(b.registration_number) },
      };
      const parsed = business.safeParse(candidate);
      if (parsed.success) s.business = parsed.data;
    }

    // categories and the catalogue (anon RLS returns only active + visible services)
    if (remote.categories.length) {
      const cats = z.array(category).safeParse(remote.categories.map((c: Row) => ({
        id: c.id, slug: c.audience, label: c.label, numeral: c.numeral, order: c.sort_order, visible: c.is_visible, eyebrow: c.eyebrow,
        title: c.title, titleItalic: c.title_italic, intro: c.intro, teaser: c.teaser, heroImageId: c.hero_image_id, detailImageId: c.detail_image_id,
        principles: c.principles ?? [],
      })));
      if (cats.success) s.categories = cats.data;
    }
    if (remote.services.length || remote.prices.length) {
      const none = { available: false, priceCents: null, priceIsFrom: false, durationMin: null, lengths: null };
      const svcs = z.array(service).safeParse(remote.services.map((v: Row) => {
        const priceOf = (a: string) => {
          const p = remote.prices.find((x) => x.service_id === v.id && x.audience === a);
          if (!p) return none;
          const len = p.price_kurz_cents !== null || p.price_mittel_cents !== null || p.price_lang_cents !== null
            ? { kurz: (p.price_kurz_cents as number | null) ?? null, mittel: (p.price_mittel_cents as number | null) ?? null, lang: (p.price_lang_cents as number | null) ?? null } : null;
          return { available: true, priceCents: (p.price_cents as number | null) ?? null, priceIsFrom: p.price_is_from === true, durationMin: (p.duration_min as number | null) ?? null, lengths: len };
        };
        const old = base.services.find((x) => x.id === v.id);
        return {
          id: v.id, name: v.name, description: str(v.description), prices: { herren: priceOf("herren"), damen: priceOf("damen"), kinder: priceOf("kinder") },
          employeeIds: [], source: old?.source ?? "salon", order: Number(v.sort_order), visible: v.is_visible === true && v.status === "active",
        };
      }));
      if (svcs.success) s.services = svcs.data;
    }

    // team: only published profiles with recorded consent (RLS), photos only from the public library
    const team = z.array(employee).safeParse(remote.profiles.map((p: Row) => ({
      id: p.slug, name: p.display_name, role: str(p.role_label), bio: str(p.bio),
      imageId: p.photo_media_id && s.media.has(String(p.photo_media_id)) ? p.photo_media_id : null,
      specializations: (p.specializations as string[]) ?? [], audiences: [], order: Number(p.sort_order ?? 0), visible: true, bookable: p.is_bookable === true,
    })));
    if (team.success) s.employees = team.data;
  }

  // CMS documents: published (or, in the preview, the draft)
  const doc = (key: string) => {
    const d = remote?.documents.find((x) => x.key === key);
    return d?.published ?? undefined;
  };
  const settings = siteSettings.safeParse(drafts?.settings ?? doc("site:settings"));
  if (settings.success) s.settings = settings.data;
  const gallery = z.array(galleryItem).safeParse(drafts?.gallery ?? doc("gallery"));
  if (gallery.success) s.gallery = gallery.data;
  s.pages = base.pages.map((p) => {
    const raw = drafts?.pages?.[p.slug] ?? doc(`page:${p.slug}`);
    if (raw === undefined) return p;
    const parsed = page.safeParse(raw);
    return parsed.success && parsed.data.slug === p.slug ? parsed.data : p;
  });

  // integrity: drop overlay parts that reference missing images (baseline stays valid)
  if (referenceErrors(s).length) {
    for (const key of ["pages", "gallery", "employees", "categories"] as const) {
      if (referenceErrors(s).length === 0) break;
      (s as Record<string, unknown>)[key] = base[key];
    }
    if (referenceErrors(s).length) return base;
  }
  return s;
}
