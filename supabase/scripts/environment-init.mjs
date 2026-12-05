#!/usr/bin/env node
/**
 * Writes the environment marker of a database ONCE (Step 12.1). Refuses if a marker exists.
 *   PH_CONFIRM_TARGET=<project id> node --env-file=<env file> supabase/scripts/environment-init.mjs --environment=development|production|restore [--pre-launch] [--note="…"]
 * The project id must be identical in NEXT_PUBLIC_SUPABASE_URL, SUPABASE_DB_URL and
 * PH_CONFIRM_TARGET. Later changes only in the owner's SQL console (confirmation flag).
 */
import { refFromDbUrl, refFromSupabaseUrl, mask } from "./lib/target-guard.mjs";
import { sql } from "./lib/db.mjs";

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? null;
const environment = arg("environment");
const preLaunch = process.argv.includes("--pre-launch");
const note = (arg("note") ?? "").replace(/'/g, "''").slice(0, 300);
if (!["development", "production", "restore"].includes(environment ?? "")) { console.error("--environment=development|production|restore"); process.exit(2); }
if (preLaunch && environment !== "production") { console.error("--pre-launch only for production"); process.exit(2); }
if (process.env.VERCEL || process.env.VERCEL_ENV) { console.error("refused: never on Vercel"); process.exit(3); }
const urlRef = refFromSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL), dbRef = refFromDbUrl(process.env.SUPABASE_DB_URL);
if (!urlRef || urlRef !== dbRef || process.env.PH_CONFIRM_TARGET !== urlRef) { console.error("refused: project ids of URL, DB URL and PH_CONFIRM_TARGET must match"); process.exit(3); }
const existing = await sql("select count(*)::int n from private.environment", { readOnly: true });
if (existing[0]?.n !== 0) { console.error("refused: this database already has an environment marker (change it only in the owner's SQL console)"); process.exit(3); }
await sql(`insert into private.environment (environment, project_ref, pre_launch, note) values ('${environment}', '${urlRef}', ${preLaunch}, ${note ? `'${note}'` : "null"})`);
const row = await sql("select environment, pre_launch from private.environment", { readOnly: true });
console.log(`marker written: ${row[0]?.environment} (pre-launch: ${row[0]?.pre_launch}) for project ${mask(urlRef)}`);
