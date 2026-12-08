import type { MetadataRoute } from "next";
import { demoMode } from "@/features/demo/config";
import { siteUrl } from "@/lib/env";

export default function robots(): MetadataRoute.Robots {
  if (demoMode) return { rules: { userAgent: "*", disallow: "/" } }; // client demo: no crawling
  return {
    // internal areas: never crawl (pages also send noindex)
    rules: { userAgent: "*", allow: "/", disallow: ["/admin", "/staff", "/anmelden", "/auth", "/abmelden", "/api", "/vorschau"] },
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
