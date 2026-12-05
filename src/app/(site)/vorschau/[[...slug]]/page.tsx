import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SectionRenderer } from "@/components/sections/SectionRenderer";
import { getPreviewPage, listAllPages } from "@/content/repository";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Vorschau", robots: { index: false, follow: false } };

/**
 * CMS preview: the page with its DRAFT applied, only for signed-in administrators with
 * website.manage and the second factor (everyone else gets 404). Never cached, never indexed.
 * Drafts are read with the admin's own session (RLS); the public never sees them.
 */
type Params = Promise<{ slug?: string[] }>;

/** Known page paths are prerendered as an empty shell; the draft itself is always loaded per request. */
export async function generateStaticParams() {
  return (await listAllPages()).map((p) => ({ slug: p.slug ? [p.slug] : [] }));
}

export default function PreviewPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<p className="px-6 py-40 text-center text-sm uppercase tracking-[0.2em] text-white/60">Vorschau wird geladen …</p>}>
      <Preview params={params} />
    </Suspense>
  );
}

async function Preview({ params }: { params: Params }) {
  if (!authEnabled()) notFound();
  const ctx = await getAuthContext();
  const a = ctx.enabled ? ctx.access : null;
  if (!a || a.aal !== "aal2" || !a.permissions.includes("website.manage")) notFound();
  const { slug: parts } = await params;
  const slug = (parts ?? []).join("/");
  if (!/^[a-z0-9-]{0,40}$/.test(slug)) notFound();
  const sb = await createSupabaseServerClient();
  const { data } = await sb.from("site_content").select("key, draft").not("draft", "is", null);
  const rows = (data ?? []) as { key: string; draft: unknown }[];
  const pages = Object.fromEntries(rows.filter((r) => r.key.startsWith("page:")).map((r) => [r.key.slice(5), r.draft]));
  const page = await getPreviewPage(slug, { pages, settings: rows.find((r) => r.key === "site:settings")?.draft, gallery: rows.find((r) => r.key === "gallery")?.draft });
  if (!page) notFound();
  const hasDraft = slug in pages;
  return (
    <>
      <div role="status" className="fixed inset-x-0 bottom-0 z-[100] flex items-center justify-center gap-3 bg-black px-4 py-2 text-center text-xs uppercase tracking-[0.2em] text-white">
        Vorschau – {hasDraft ? "Entwurf, noch nicht veröffentlicht" : "kein Entwurf, veröffentlichte Fassung"}
        <a href="/admin/website" className="underline underline-offset-4">Zurück zum Editor</a>
      </div>
      <SectionRenderer page={page} />
    </>
  );
}
