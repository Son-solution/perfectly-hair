#!/usr/bin/env node
/**
 * Short owner command for the final pre-production test run (wraps authorize-test-run.mjs; all of
 * its checks stay in force). Run from the project folder:
 *
 *   node supabase/scripts/owner-authorize.mjs <project id> --owner-approved
 *
 * - loads .env.local, finds supabase.exe in the npx cache (or uses SUPABASE_CLI_BIN),
 * - takes the typed project id as PH_CONFIRM_TARGET (must match .env.local and the database marker),
 * - runs the read-only check, then grants ONE authorisation for 180 minutes (owner approval).
 * Without --owner-approved only the read-only check runs.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const [target, ...flags] = process.argv.slice(2);
if (!/^[a-z0-9]{20}$/.test(target ?? "")) { console.error("Aufruf: node supabase/scripts/owner-authorize.mjs <Projekt-ID> --owner-approved"); process.exit(2); }

function findCli() {
  if (process.env.SUPABASE_CLI_BIN && existsSync(process.env.SUPABASE_CLI_BIN)) return process.env.SUPABASE_CLI_BIN;
  const cache = join(process.env.LOCALAPPDATA ?? "", "npm-cache", "_npx");
  if (!existsSync(cache)) return null;
  for (const d of readdirSync(cache)) {
    for (const rel of [["@supabase", "cli-windows-x64", "bin", "supabase.exe"], ["supabase", "bin", "supabase.exe"]]) {
      const p = join(cache, d, "node_modules", ...rel);
      if (existsSync(p)) return p;
    }
  }
  return null;
}
const cli = findCli();
if (!cli) { console.error("supabase.exe nicht gefunden (npx-Cache). Einmal ausführen: npx supabase --version"); process.exit(3); }

const env = { ...process.env, SUPABASE_CLI_BIN: cli, PH_CONFIRM_TARGET: target };
const tool = join(root, "supabase", "scripts", "authorize-test-run.mjs");
const run = (args) => spawnSync(process.execPath, [`--env-file=${join(root, ".env.local")}`, tool, ...args], { env, stdio: "inherit", cwd: root }).status;

if (run(["--check"]) !== 0) process.exit(3);
if (!flags.includes("--owner-approved")) { console.log("Nur geprüft. Für die Freigabe: --owner-approved anhängen."); process.exit(0); }
process.exit(run(["--owner-approved", "--reason=Final pre-production regression run before launch (owner approved)", "--minutes=180"]) ?? 1);
