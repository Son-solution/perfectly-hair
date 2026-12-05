#!/usr/bin/env node
/**
 * Guarded migration trial + rollback rehearsal (Step 12.1). Everything runs inside ONE
 * transaction that always ends with an exception → nothing is kept.
 *   node --env-file=.env.local supabase/scripts/trial-migration.mjs <migration.sql> [--rollback=<down.sql>] [test.sql …]
 *     · migration + listed test bodies          (does the migration work with all suites?)
 *     · with --rollback: schema snapshot before == after (migration + rollback)
 * Guard: same rules as run-pgtap.mjs (database verdict + project ids + PH_CONFIRM_TARGET).
 * --bootstrap-guard-migration exists only for the guard migration itself, before it exists.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { sql, sqlFile } from "./lib/db.mjs";
import { assertTarget } from "./lib/target-guard.mjs";

const args = process.argv.slice(2);
const sqlArgs = args.filter((a) => a.endsWith(".sql") && !a.startsWith("--"));
const migration = sqlArgs[0];
const tests = sqlArgs.slice(1);
const rollback = args.find((a) => a.startsWith("--rollback="))?.split("=")[1];
const bootstrap = args.includes("--bootstrap-guard-migration");
if (!migration) { console.error("usage: trial-migration.mjs <migration.sql> [--rollback=<down.sql>] [test.sql …]"); process.exit(2); }
if (rollback && tests.length) { console.error("run the rollback rehearsal and the test suites as separate trials (each has its own plan)"); process.exit(2); }

let ref = null;
if (!bootstrap) {
  try { ref = (await assertTarget({ tool: "trial", mode: "test", sql })).ref; } catch { process.exit(3); }
} else {
  console.log("bootstrap trial of the guard migration (the generated block refuses if the guard already exists)");
}
const strip = (f) => readFileSync(f, "utf8").replace(/^\s*begin;\s*$/im, "").replace(/^\s*rollback;\s*$/im, "");
const snapshot = readFileSync("supabase/scripts/sql/schema-snapshot.sql", "utf8").replace(/;\s*$/, "").replace(/^--.*$/gm, "");
const parts = ["begin;"];
if (rollback) parts.push("create extension if not exists pgtap with schema extensions;", "set local search_path = public, extensions;", "select plan(1);", `create temporary table snap0 as ${snapshot};`);
parts.push(readFileSync(migration, "utf8"));
for (const t of tests) parts.push(strip(t));
if (rollback) {
  parts.push(readFileSync(rollback, "utf8"), `create temporary table snap1 as ${snapshot};`);
  parts.push("select set_eq('select section || '' '' || name || '' '' || detail::text from snap0', 'select section || '' '' || name || '' '' || detail::text from snap1', 'rollback restores the exact previous schema');", "select * from finish();");
}
parts.push("rollback;");

const dir = mkdtempSync(join(tmpdir(), "ph-trial-"));
try {
  const wrapped = join(dir, "trial.wrapped.sql"), out = join(dir, "trial.remote.sql");
  writeFileSync(wrapped, parts.join("\n\n"));
  const b = spawnSync(process.execPath, ["supabase/scripts/build-remote-test.mjs", wrapped, out, "--tool=trial", ...(ref ? [`--expect-ref=${ref}`] : []), ...(bootstrap ? ["--bootstrap-guard-migration"] : [])], { encoding: "utf8" });
  if (b.status !== 0) { console.error(b.stderr.slice(0, 300)); process.exit(1); }
  const r = await sqlFile(out);
  const text = (r.out + r.err).replace(/\\n/g, "\n");
  const nok = (text.match(/^not ok /gm) ?? []).length, ok = (text.match(/^ok /gm) ?? []).length;
  const success = /PGTAP-RESULTS \(rolled back\)/.test(text) && nok === 0;
  console.log(success ? `trial OK (rolled back): ${ok} assertions passed` : "trial FAILED (rolled back)");
  if (!success) for (const l of text.split("\n").filter((x) => /not ok|#|FAILED|PRODUCTION_GUARD/.test(x)).slice(0, 15)) console.log("   " + l.slice(0, 240));
  process.exit(success ? 0 : 1);
} finally { rmSync(dir, { recursive: true, force: true }); }
