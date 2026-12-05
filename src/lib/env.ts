import { z } from "zod";
import { supabaseAccess } from "./supabase/access";

/**
 * Environment access with validation.
 *
 * Phase 1: Supabase/Resend are NOT configured. Nothing reads these at build time,
 * so the site builds without credentials. Accessors throw a clear error only when
 * a feature that needs them is actually used.
 */

const publicSchema = z.object({
  NEXT_PUBLIC_SITE_URL: z.url().default("http://localhost:3000"),
  NEXT_PUBLIC_SUPABASE_URL: z.url().optional(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1).optional(),
});

// NEXT_PUBLIC_* must be referenced literally so Next.js can inline them in the browser bundle.
const publicEnv = publicSchema.parse({
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL || undefined,
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL || undefined,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || undefined,
});

export const siteUrl = publicEnv.NEXT_PUBLIC_SITE_URL;

/**
 * Deployment gate (Step 12.1): previews and the client demo never reach the production
 * database (see src/lib/supabase/access.ts). Server-only variables are read at runtime.
 */
export function supabaseAccessDecision() {
  return supabaseAccess({
    supabaseUrl: publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    vercel: process.env.VERCEL,
    vercelEnv: process.env.VERCEL_ENV,
    demo: process.env.DEMO_ENVIRONMENT,
    previewRef: process.env.SUPABASE_PREVIEW_PROJECT_REF,
    productionRef: process.env.SUPABASE_PRODUCTION_PROJECT_REF,
  });
}

export function isSupabaseConfigured(): boolean {
  return Boolean(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL &&
      publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY &&
      supabaseAccessDecision().allowed,
  );
}

export function getSupabasePublicEnv(): { url: string; key: string } {
  const url = publicEnv.NEXT_PUBLIC_SUPABASE_URL;
  const key = publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!supabaseAccessDecision().allowed) {
    throw new Error("Supabase ist in dieser Umgebung gesperrt (Vorschau/Demo ohne separates Nicht-Produktionsprojekt).");
  }
  if (!url || !key) {
    throw new Error(
      "Supabase ist nicht konfiguriert: NEXT_PUBLIC_SUPABASE_URL und " +
        "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local setzen (siehe .env.example).",
    );
  }
  return { url, key };
}
