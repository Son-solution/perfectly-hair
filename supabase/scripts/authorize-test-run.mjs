#!/usr/bin/env node
/**
 * EXPLICIT, time-limited authorisation of destructive test runs on the still EMPTY production
 * database (pre-launch only; Step 12.1). Use only after the owner's written approval.
 *   PH_CONFIRM_TARGET=<project id> node --env-file=.env.local supabase/scripts/authorize-test-run.mjs --owner-approved --reason="…" [--minutes=60]
 *   PH_CONFIRM_TARGET=<project id> node --env-file=.env.local supabase/scripts/authorize-test-run.mjs --revoke
 *   PH_CONFIRM_TARGET=<project id> node --env-file=.env.local supabase/scripts/authorize-test-run.mjs --check   (read-only diagnosis)
 * Needs SUPABASE_CLI_BIN (path to supabase.exe).
 * The database refuses after launch (pre_launch = false), for more than 240 minutes and for
 * any database that is not production. Every authorisation is audited.
 */
import { refFromDbUrl, refFromSupabaseUrl, mask } from "./lib/target-guard.mjs";
import { sql } from "./lib/db.mjs";
import { existsSync } from "node:fs";

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? null;
if (process.env.VERCEL || process.env.VERCEL_ENV) { console.error("refused: never on Vercel"); process.exit(3); }
const urlRef = refFromSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL), dbRef = refFromDbUrl(process.env.SUPABASE_DB_URL);
if (!urlRef || urlRef !== dbRef || process.env.PH_CONFIRM_TARGET !== urlRef) { console.error("refused: project ids of URL, DB URL and PH_CONFIRM_TARGET must match"); process.exit(3); }
if (!process.env.SUPABASE_CLI_BIN || !existsSync(process.env.SUPABASE_CLI_BIN)) { console.error("refused: SUPABASE_CLI_BIN is not set or the file does not exist (path to supabase.exe)"); process.exit(3); }
let marker;
try { marker = await sql("select environment, project_ref, pre_launch from private.environment", { readOnly: true, expectRows: true }); }
catch (e) { console.error(`refused: marker query failed: ${String(e.message).slice(0, 300)}`); process.exit(3); }
if (marker.length !== 1) { console.error(`refused: environment marker missing (rows: ${marker.length})`); process.exit(3); }
if (marker[0].project_ref !== urlRef) { console.error(`refused: environment marker belongs to another project (${mask(marker[0].project_ref)} vs ${mask(urlRef)})`); process.exit(3); }

if (process.argv.includes("--check")) {
  const a = await sql("select count(*)::int n, max(expires_at)::text until from private.test_run_authorizations where revoked_at is null and now() < expires_at", { readOnly: true, expectRows: true });
  console.log(`check ok: project ${mask(urlRef)}, environment ${marker[0].environment}, pre_launch ${marker[0].pre_launch}, active authorisations ${a[0]?.n ?? 0}${a[0]?.until ? ` (until ${a[0].until})` : ""}`);
  process.exit(0);
}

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
