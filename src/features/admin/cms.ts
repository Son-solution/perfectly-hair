import "server-only";
import { z } from "zod";
import { getSiteSettings, listAllGallery, listAllPages, listMedia } from "@/content/repository";
import { galleryItem, page, siteSettings, type Page } from "@/content/schema";
import { baseStore } from "@/content/store";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Lightweight website CMS (Step 11): structured JSON documents validated by the same Zod
 * schemas as the content files. Layout, section types, order and animations stay in code;
 * only texts, visibility, SEO fields, image choices and gallery items are editable.
 */
export const LEGAL_KEYS = ["page:impressum", "page:datenschutz"];

export type CmsDoc = { key: string; draft: unknown; published: unknown; publishedVersion: number | null; publishedAt: string | null; draftUpdatedAt: string | null };
export type CmsMedia = { id: string; src: string | null; alt: string; credit: boolean; db: boolean; width: number | null; height: number | null; sizeBytes: number | null; focal: string | null; sortOrder: number; usage: string[] };
export type CmsBundle = {
  docs: CmsDoc[];
  pages: Page[];
  settings: unknown;
  gallery: unknown[];
  media: CmsMedia[];
  storage: { bucket: string; files: number; bytes: number }[];
};

type Row = Record<string, unknown>;

export async function getCmsBundle(): Promise<CmsBundle> {
  const sb = await createSupabaseServerClient();
  const [docs, med, sto, pages, settings, gallery, all] = await Promise.all([
    sb.from("site_content").select("key, draft, published, published_version, published_at, draft_updated_at"),
    sb.rpc("media_overview"),
    sb.rpc("storage_usage"),
    listAllPages(), getSiteSettings(), listAllGallery(), listMedia(),
  ]);
  if (docs.error || med.error) throw new Error("Website-Inhalte konnten nicht geladen werden.");
  const dbMedia = new Map(((med.data ?? []) as Row[]).map((m) => [m.id as string, m]));
  return {
    docs: ((docs.data ?? []) as Row[]).map((d) => ({
      key: d.key as string, draft: d.draft ?? null, published: d.published ?? null, publishedVersion: (d.published_version as number) ?? null,
      publishedAt: (d.published_at as string) ?? null, draftUpdatedAt: (d.draft_updated_at as string) ?? null,
    })),
    pages, settings, gallery,
    media: all.map((m) => {
      const d = dbMedia.get(m.id);
      return {
        id: m.id, src: m.src ?? null, alt: m.alt, credit: !!m.credit, db: !!d, width: m.width ?? null, height: m.height ?? null,
        sizeBytes: d ? Number(d.size_bytes) : null, focal: m.position ?? null, sortOrder: d ? Number(d.sort_order) : 0, usage: d ? ((d.usage as string[]) ?? []) : [],
      };
    }),
    storage: ((sto.data ?? []) as Row[]).map((s) => ({ bucket: s.bucket as string, files: Number(s.files), bytes: Number(s.bytes) })),
  };
}

const SAFE_HREF = /^(\/[A-Za-z0-9\-/_#?=&.]*|tel:|mailto:[^\s<>"']+$|https:\/\/[^\s<>"']+$)/;

/** Walks a document and collects problems: unsafe links, unknown images. */
function scan(value: unknown, media: Set<string>, path: string, out: string[]) {
  if (Array.isArray(value)) { value.forEach((v, i) => scan(v, media, `${path}[${i}]`, out)); return; }
  if (!value || typeof value !== "object") return;
  for (const [k, v] of Object.entries(value as Row)) {
    if (k === "href" && typeof v === "string" && !SAFE_HREF.test(v)) out.push(`Unzulässiger Link (${v.slice(0, 60)}). Erlaubt: interne Seiten, tel:, mailto: und https://-Adressen.`);
    if ((k === "imageId" || k === "insetImageId") && typeof v === "string" && v && !media.has(v)) out.push(`Unbekanntes Bild „${v}“.`);
    if (k === "imageIds" && Array.isArray(v)) v.forEach((x) => { if (typeof x === "string" && !media.has(x)) out.push(`Unbekanntes Bild „${x}“.`); });
    scan(v, media, `${path}.${k}`, out);
  }
}

/** Validates a CMS document before it is stored as a draft. Returns the parsed value or an error text. */
export async function validateDocument(key: string, content: unknown): Promise<{ value: unknown } | { error: string }> {
  // images: approved files + the media library read FRESH (not from the public cache)
  const sb = await createSupabaseServerClient();
  const { data: dbMedia } = await sb.from("media_assets").select("id");
  const media = new Set([...baseStore().media.keys(), ...((dbMedia ?? []) as { id: string }[]).map((m) => m.id)]);
  const problems: string[] = [];
  if (key === "site:settings") {
    const r = siteSettings.safeParse(content);
    if (!r.success) return { error: "Die Einstellungen sind unvollständig oder ungültig." };
    return { value: r.data };
  }
  if (key === "gallery") {
    const r = z.array(galleryItem).max(200).safeParse(content);
    if (!r.success) return { error: "Die Galerie enthält ungültige Einträge (z. B. fehlende Bild-ID)." };
    if (new Set(r.data.map((g) => g.id)).size !== r.data.length) return { error: "Jeder Galerie-Eintrag braucht eine eindeutige ID." };
    scan(r.data, media, "gallery", problems);
    return problems.length ? { error: problems[0] } : { value: r.data };
  }
  const m = /^page:([a-z0-9-]{0,40})$/.exec(key);
  if (!m) return { error: "Unbekannter Inhalt." };
  const base = (await listAllPages()).find((p) => p.slug === m[1]);
  if (!base) return { error: "Diese Seite gibt es nicht." };
  const r = page.safeParse(content);
  if (!r.success) return { error: "Die Seite ist unvollständig oder ungültig (bitte Pflichtfelder prüfen)." };
  const p = r.data;
  if (p.slug !== base.slug) return { error: "Die Adresse einer Seite kann nicht geändert werden." };
  // layout protection: same sections in the same order with the same types
  if (p.sections.length !== base.sections.length || p.sections.some((s, i) => s.id !== base.sections[i].id || s.type !== base.sections[i].type)) {
    return { error: "Aufbau und Reihenfolge der Abschnitte sind geschützt und können hier nicht geändert werden." };
  }
  if (LEGAL_KEYS.includes(key) && (!p.visible || p.status !== "published")) return { error: "Rechtstexte müssen sichtbar bleiben." };
  scan(p, media, key, problems);
  return problems.length ? { error: problems[0] } : { value: p };
}
