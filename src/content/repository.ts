import "server-only";
import { authEnabled } from "@/features/auth/config";
import { summarizeHours } from "@/lib/hours";
import type { SiteChrome } from "./view";
import { getRemoteContent, type RemoteContent } from "./remote";
import { baseStore, buildStore, type ContentStore, type Drafts } from "./store";
import type { AudienceSlug, Business, Category, Employee, GalleryItem, MediaAsset, Navigation, Page, Service, SiteSettings } from "./schema";

/**
 * Content repository — the ONLY place pages/components get business content from.
 *
 * Baseline: validated content files (src/content/data) = the approved content. With Supabase
 * (live mode) the PUBLISHED database content is merged over it (business data, hours,
 * booking, catalogue, team profiles with consent, media library, CMS documents), cached under
 * the tag "content" and revalidated after every admin change. The protected client demo and
 * the local preview keep using the files only.
 */
const merged = new WeakMap<RemoteContent, ContentStore>();

async function load(): Promise<ContentStore> {
  if (!authEnabled()) return baseStore();
  const remote = await getRemoteContent();
  if (!remote) return baseStore();
  let s = merged.get(remote);
  if (!s) { s = buildStore(remote); merged.set(remote, s); }
  return s;
}

/** CMS preview (admins only, called by the protected preview route): drafts over published content. */
export async function getPreviewPage(slug: string, drafts: Drafts): Promise<Page | null> {
  const s = buildStore(authEnabled() ? await getRemoteContent() : null, drafts);
  const p = s.pages.find((x) => x.slug === slug);
  return p ? { ...p, sections: p.sections.filter((x) => x.visible) } : null;
}

const byOrder = <T extends { order: number }>(a: T, b: T) => a.order - b.order;

/* ------------------------------------------------------------------ public API */

export async function getBusiness(): Promise<Business> {
  return (await load()).business;
}

export async function getNavigation(): Promise<Navigation> {
  return (await load()).navigation;
}

export async function getSiteSettings(): Promise<SiteSettings> {
  return (await load()).settings;
}

export async function getCategories(): Promise<Category[]> {
  return (await load()).categories.filter((c) => c.visible).sort(byOrder);
}

export async function getCategory(slug: AudienceSlug): Promise<Category | undefined> {
  return (await getCategories()).find((c) => c.slug === slug);
}

/** Visible services. With an audience: only services offered for it (`prices[audience].available`). */
export async function getServices(audience?: AudienceSlug | null): Promise<Service[]> {
  return (await load())
    .services.filter((s) => s.visible && (!audience || s.prices[audience].available))
    .sort(byOrder);
}

export async function getEmployees(): Promise<Employee[]> {
  return (await load()).employees.filter((e) => e.visible).sort(byOrder);
}

export async function getGallery(collection: GalleryItem["collection"]): Promise<GalleryItem[]> {
  return (await load()).gallery.filter((g) => g.visible && g.collection === collection).sort(byOrder);
}

export async function getMedia(id: string | null | undefined): Promise<MediaAsset | null> {
  if (!id) return null;
  return (await load()).media.get(id) ?? null;
}

/** Synchronous resolver for use inside a render pass after content is loaded. */
export async function getMediaResolver(): Promise<(id: string) => MediaAsset> {
  const m = (await load()).media;
  return (id: string) => {
    const asset = m.get(id);
    if (!asset) throw new Error(`Unknown media id "${id}"`);
    return asset;
  };
}

export async function getStockMedia(): Promise<MediaAsset[]> {
  return [...(await load()).media.values()].filter((m) => m.credit);
}

/**
 * Pages that can be switched off via `siteSettings.features` (admin setting in Phase 5B).
 * A switched-off page returns 404 (noindex), leaves the sitemap and every navigation list.
 */
const FEATURE_GATED: Record<string, keyof SiteSettings["features"]> = {
  team: "teamPageVisible",
  karriere: "careersPageVisible",
};
function featureEnabled(store: ContentStore, slug: string): boolean {
  const flag = FEATURE_GATED[slug];
  return !flag || store.settings.features[flag];
}
/** Href of a gated page that is currently switched off ("/team" while hidden). */
function isHiddenHref(store: ContentStore, href: string): boolean {
  return href.startsWith("/") && !featureEnabled(store, href.slice(1).split(/[?#]/)[0]);
}

/** Published + visible page, or null (→ notFound). Future: `{ preview: true }` returns drafts. */
export async function getPage(slug: string): Promise<Page | null> {
  const store = await load();
  const p = store.pages.find((x) => x.slug === slug);
  if (!p || p.status !== "published" || !p.visible || !featureEnabled(store, slug)) return null;
  return { ...p, sections: p.sections.filter((s) => s.visible) };
}

export async function getPublishedSlugs(): Promise<string[]> {
  const store = await load();
  return store
    .pages.filter((p) => p.status === "published" && p.visible && !p.seo.noindex && featureEnabled(store, p.slug))
    .map((p) => p.slug);
}

/** Google Maps directions link derived from the stored address (no embed, no cookies). */
export function mapsUrlFor(b: Business): string {
  return (
    "https://www.google.com/maps/search/?api=1&query=" +
    encodeURIComponent(`${b.address.street}, ${b.address.postalCode} ${b.address.city}`)
  );
}

/* ------------------------------------------------------------------ view models */

/** Global chrome (header, menu, footer) as one client-safe object. */
export async function getSiteChrome(): Promise<SiteChrome> {
  const store = await load();
  const { business: b, navigation: n, settings: s, media } = store;
  return {
    name: b.name,
    shortName: b.shortName,
    byline: b.name.replace(b.shortName, "").trim(),
    phone: { display: b.phone.display, href: `tel:${b.phone.e164}` },
    street: b.address.street,
    cityLine: `${b.address.postalCode} ${b.address.city}`,
    addressLine: `${b.address.street}, ${b.address.postalCode} ${b.address.city}`,
    mapsUrl: mapsUrlFor(b),
    hoursLines: summarizeHours(b.hours),
    primaryNav: n.primary.filter((l) => !isHiddenHref(store, l.href)),
    secondaryNav: n.secondary.filter((l) => !isHiddenHref(store, l.href)),
    cta: n.cta,
    legalNav: n.legal,
    menu: n.menu.filter((m) => !isHiddenHref(store, m.href)).map((m) => ({ label: m.label, href: m.href, primary: m.primary, image: media.get(m.imageId)! })),
    footerTagline: s.footerTagline,
    bandWords: s.footerBandWords,
    stockLabel: s.stockLabel,
    placeholderLabel: s.placeholderLabel,
    onlineBookingActive: b.booking.onlineBookingActive,
    walkIn: b.walkIn.enabled ? { title: b.walkIn.title, text: b.walkIn.text } : null,
  };
}

/** All pages incl. drafts/hidden/noindex — for the admin CMS overview only (read-only). */
export async function listAllPages(): Promise<Page[]> {
  return (await load()).pages;
}

/** All services incl. hidden ones — for the admin CMS overview only (read-only). */
export async function listAllServices(): Promise<Service[]> {
  return [...(await load()).services].sort(byOrder);
}

/** Media library — for the admin CMS overview only (read-only). */
export async function listMedia(): Promise<MediaAsset[]> {
  return [...(await load()).media.values()];
}

/** All gallery items incl. hidden ones — for the admin CMS only. */
export async function listAllGallery(): Promise<GalleryItem[]> {
  return [...(await load()).gallery].sort(byOrder);
}
