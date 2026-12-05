#!/usr/bin/env node
/**
 * Guarded pgTAP runner (Step 12.1). Replaces running generated files by hand.
 *   node --env-file=.env.local supabase/scripts/run-pgtap.mjs supabase/tests/*.test.sql
 * Needs SUPABASE_CLI_BIN, SUPABASE_DB_URL, NEXT_PUBLIC_SUPABASE_URL and PH_CONFIRM_TARGET
 * (= project id of the target). Refuses production unless pre-launch + empty + authorised.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { sql, sqlFile } from "./lib/db.mjs";
import { assertTarget } from "./lib/target-guard.mjs";

const files = process.argv.slice(2).filter((a) => a.endsWith(".sql"));
if (!files.length) { console.error("usage: run-pgtap.mjs <test.sql…>"); process.exit(2); }
let target;
try { target = await assertTarget({ tool: "pgtap", mode: "test", sql }); } catch { process.exit(3); }

const dir = mkdtempSync(join(tmpdir(), "ph-pgtap-"));
let failed = 0, total = 0;
try {
  for (const f of files) {
    const out = join(dir, f.replace(/[\\/]/g, "_") + ".remote.sql");
    const b = spawnSync(process.execPath, ["supabase/scripts/build-remote-test.mjs", f, out, "--tool=pgtap", `--expect-ref=${target.ref}`], { encoding: "utf8" });
    if (b.status !== 0) { console.log(`${f}: BUILD FAILED ${b.stderr.slice(0, 200)}`); failed++; continue; }
    let r;
    for (let i = 0; i < 3; i++) { r = await sqlFile(out); if (!/failed to connect/i.test(r.out + r.err)) break; }
    const text = (r.out + r.err).replace(/\\n/g, "\n");
    const ok = (text.match(/^ok /gm) ?? []).length, nok = (text.match(/^not ok /gm) ?? []).length;
    const plan = /1\.\.(\d+)/.exec(text)?.[1];
    total += ok;
    const guardRefused = /PRODUCTION_GUARD/.test(text);
    const good = !guardRefused && nok === 0 && plan && Number(plan) === ok;
    if (!good) failed++;
    console.log(`${f}: ${ok} ok / ${nok} not ok (plan ${plan ?? "?"})${guardRefused ? " – REFUSED BY GUARD" : ""}`);
    if (!good) for (const line of text.split("\n").filter((l) => /^not ok|^#|PRODUCTION_GUARD|FAILED/.test(l)).slice(0, 12)) console.log("   " + line.slice(0, 220));
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(`TOTAL ok: ${total}${failed ? ` – ${failed} suite(s) failed` : ""}`);
process.exit(failed ? 1 : 0);
