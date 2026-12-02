/**
 * Per-audience pricing helpers (pure, client-safe). Every service has its own price, "ab"-flag
 * and duration for Herren, Damen and Kinder (see `audiencePrice` in src/content/schema.ts).
 * Optionally an audience price is split by hair length (Kurz / Mittel / Lang).
 */
import { formatPrice } from "./format";

export const AUDIENCES = ["herren", "damen", "kinder"] as const;
export type AudienceKey = (typeof AUDIENCES)[number];
export const AUDIENCE_LABEL: Record<AudienceKey, string> = { herren: "Herren", damen: "Damen", kinder: "Kinder" };

export const LENGTHS = ["kurz", "mittel", "lang"] as const;
export type LengthKey = (typeof LENGTHS)[number];
export const LENGTH_LABEL: Record<LengthKey, string> = { kurz: "Kurz", mittel: "Mittel", lang: "Lang" };
export type LengthPricesLike = Record<LengthKey, number | null>;

export type AudiencePriceLike = {
  available: boolean; priceCents: number | null; priceIsFrom: boolean; durationMin: number | null;
  lengths: LengthPricesLike | null;
};
export type PricedService = { prices: Record<AudienceKey, AudiencePriceLike> };

/**
 * Compact label: "20 €", "ab 10 €", "Preis auf Anfrage" — or null when the service is not
 * offered for the audience. Length-based prices collapse to "ab <lowest>".
 */
export function priceLabel(p: AudiencePriceLike): string | null {
  if (!p.available) return null;
  if (p.priceCents === null) return "Preis auf Anfrage";
  return formatPrice(p.priceCents, p.priceIsFrom || p.lengths !== null);
}

/** Per-length labels ("33 €", "ab 67 €", null = not offered for this length), or null without lengths. */
export function lengthLabels(p: AudiencePriceLike): Record<LengthKey, string | null> | null {
  if (!p.available || !p.lengths) return null;
  const l = p.lengths;
  return {
    kurz: l.kurz === null ? null : formatPrice(l.kurz, p.priceIsFrom),
    mittel: l.mittel === null ? null : formatPrice(l.mittel, p.priceIsFrom),
    lang: l.lang === null ? null : formatPrice(l.lang, p.priceIsFrom),
  };
}

export const isOfferedFor = (s: PricedService, a: AudienceKey) => s.prices[a].available;
export const offeredAudiences = (s: PricedService) => AUDIENCES.filter((a) => s.prices[a].available);

/** Audience-neutral summary for places without an audience context: "ab 15 €" (lowest price). */
export function priceSummary(s: PricedService): string {
  const offered = offeredAudiences(s).map((a) => s.prices[a]);
  const known = offered.filter((p) => p.priceCents !== null);
  if (!known.length) return "Preis auf Anfrage";
  const min = Math.min(...known.map((p) => p.priceCents!));
  const allSame = known.length === offered.length && known.every((p) => p.priceCents === min && !p.priceIsFrom && !p.lengths);
  return allSame ? formatPrice(min) : formatPrice(min, true);
}
