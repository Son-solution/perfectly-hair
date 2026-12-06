#!/usr/bin/env node
/**
 * EXPLICIT, time-limited authorisation of destructive test runs on the still EMPTY production
 * database (pre-launch only; Step 12.1). Use only after the owner's written approval.
 *   PH_CONFIRM_TARGET=<project id> node --env-file=.env.local supabase/scripts/authorize-test-run.mjs --owner-approved --reason="…" [--minutes=60]
 *   PH_CONFIRM_TARGET=<project id> node --env-file=.env.local supabase/scripts/authorize-test-run.mjs --revoke
 * The database refuses after launch (pre_launch = false), for more than 240 minutes and for
 * any database that is not production. Every authorisation is audited.
 */
import { refFromDbUrl, refFromSupabaseUrl, mask } from "./lib/target-guard.mjs";
import { sql } from "./lib/db.mjs";

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? null;
if (process.env.VERCEL || process.env.VERCEL_ENV) { console.error("refused: never on Vercel"); process.exit(3); }
const urlRef = refFromSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL), dbRef = refFromDbUrl(process.env.SUPABASE_DB_URL);
if (!urlRef || urlRef !== dbRef || process.env.PH_CONFIRM_TARGET !== urlRef) { console.error("refused: project ids of URL, DB URL and PH_CONFIRM_TARGET must match"); process.exit(3); }
const marker = await sql("select project_ref from private.environment", { readOnly: true }).catch((e) => { console.error(`marker check failed: ${String(e.message).slice(0, 200)}`); return []; });
if (marker[0]?.project_ref !== urlRef) { console.error("refused: environment marker missing or for another project"); process.exit(3); }

if (process.argv.includes("--revoke")) {
  const r = await sql("select private.revoke_test_run_authorizations() n");
  console.log(`revoked ${r[0]?.n ?? 0} active authorisation(s) for ${mask(urlRef)}`);
  process.exit(0);
}
if (!process.argv.includes("--owner-approved")) { console.error("refused: --owner-approved is required (written owner approval for this run)"); process.exit(3); }
const reason = (arg("reason") ?? "").trim();
const minutes = Number(arg("minutes") ?? "60");
if (reason.length < 10) { console.error("--reason (min. 10 characters) is required"); process.exit(2); }
try {
  const r = await sql(`select private.authorize_test_run('${reason.replace(/'/g, "''").slice(0, 300)}', ${Number.isInteger(minutes) ? minutes : 60})::text expires`);
  console.log(`authorised until ${r[0]?.expires} for ${mask(urlRef)}`);
} catch (e) { console.error(String(e.message).slice(0, 300)); process.exit(1); }
