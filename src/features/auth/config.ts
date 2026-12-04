import "server-only";
import { demoMode } from "@/features/demo/config";
import { isSupabaseConfigured } from "@/lib/env";

/**
 * Supabase Auth is active whenever Supabase is configured, except in the protected client
 * demo (which has its own password gate and only fictional data).
 */
export const authEnabled = (): boolean => !demoMode && isSupabaseConfigured();
