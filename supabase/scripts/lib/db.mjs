/**
 * SQL through the Supabase CLI against SUPABASE_DB_URL (no Docker). The URL is passed only as
 * an argument to the CLI process and is never printed; error output is masked.
 * Requires SUPABASE_CLI_BIN (path to supabase.exe) and SUPABASE_DB_URL (from .env.local).
 */
import { spawn } from "node:child_process";

/** Masks the DB URL and its parts (password, user, host) in every output. */
function mask(s) {
  const db = process.env.SUPABASE_DB_URL || "";
  let parts = [db];
  try { const u = new URL(db); parts = [db, u.password, decodeURIComponent(u.password), u.username, decodeURIComponent(u.username), u.hostname]; } catch { /* keep db */ }
  return parts.filter((x) => x && x.length > 3).reduce((acc, x) => acc.split(x).join("***"), String(s ?? ""));
}

/**
 * Errors raised while ESTABLISHING the connection (before any statement is sent). Retrying them
 * cannot run a statement twice. The development PC reaches the pooler through a VPN whose path
 * drops connections intermittently (2026-12-06: ~4 of 11 attempts timed out or were cut).
 */
const CONNECT_ERROR = /failed to connect to postgres|failed to connect to `host=|Connection timed out|Connection terminated unexpectedly|connection refused|connection reset|i\/o timeout|no route to host/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(args, { attempts = 6 } = {}) {
  let last;
  for (let i = 1; i <= attempts; i++) {
    last = await runOnce(args);
    if (last.code === 0 || !CONNECT_ERROR.test(`${last.err}\n${last.out}`) || i === attempts) return last;
    process.stderr.write(`Verbindung zur Datenbank fehlgeschlagen (Versuch ${i}/${attempts}) – neuer Versuch …\n`);
    await sleep(2000 * i);
  }
  return last;
}

function runOnce(args) {
  const CLI = process.env.SUPABASE_CLI_BIN, DB = process.env.SUPABASE_DB_URL;
  if (!CLI || !DB) return Promise.reject(new Error("SUPABASE_CLI_BIN und SUPABASE_DB_URL müssen gesetzt sein."));
  return new Promise((resolve, reject) => {
    const env = { ...process.env, SUPABASE_YES: "1" };
    delete env.SUPABASE_DB_URL; delete env.SUPABASE_SECRET_KEY;
    const p = spawn(CLI, [...args, `--remote=${DB}`], { env });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, out: mask(out), err: mask(err) }));
    p.on("error", (e) => reject(new Error(mask(e.message))));
  });
}

/**
 * Finds the CLI's JSON result inside stdout and normalises it to { rows } or { error }.
 * The Supabase CLI prints two formats for `db query -o json`:
 *   - in a normal terminal: a raw JSON array of row objects, e.g. [ { "project_ref": "…" } ]
 *   - when it detects an AI agent (CLAUDECODE / AI_AGENT set): an object
 *     { "boundary": …, "rows": [ … ], "warning": … }
 * Other text before or after (e.g. update notices) is ignored: every balanced {...} or [...]
 * block is tried in order until one is a result. Values are returned exactly as parsed (no
 * trimming or normalisation). Returns null if no result is found.
 */
export function extractCliJson(text) {
  const s = String(text ?? "");
  for (let start = 0; start < s.length; start++) {
    const open = s[start];
    if (open !== "{" && open !== "[") continue;
    const end = balancedEnd(s, start);
    if (end < 0) continue;
    let v;
    try { v = JSON.parse(s.slice(start, end + 1)); } catch { continue; }
    if (Array.isArray(v) && v.every((r) => r && typeof r === "object" && !Array.isArray(r))) return { rows: v };
    if (v && typeof v === "object" && !Array.isArray(v) && (Array.isArray(v.rows) || "error" in v)) return v;
  }
  return null;
}

/** Index of the bracket closing the one at `start` (strings and escapes respected), or -1. */
function balancedEnd(s, start) {
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{" || c === "[") depth++;
    else if ((c === "}" || c === "]") && --depth === 0) return i;
  }
  return -1;
}

/** Single statement; returns rows. readOnly uses the CLI's read-only transaction. */
export async function sql(query, { readOnly = false, expectRows = false } = {}) {
  const r = await run(["db", "query", "--yes", "-o", "json", ...(readOnly ? ["--read-only"] : []), query]);
  const parsed = extractCliJson(r.out);
  if (r.code !== 0 || parsed?.error) throw new Error(`SQL fehlgeschlagen: ${String(parsed?.error?.message || r.err || r.out).slice(0, 300)}`);
  // Queries that must return a result set fail loudly on unexpected CLI output (no silent []).
  if (expectRows && !Array.isArray(parsed?.rows)) throw new Error(`Unerwartete CLI-Ausgabe (Exit ${r.code}): ${JSON.stringify(String(r.out || r.err).slice(0, 300))}`);
  return Array.isArray(parsed?.rows) ? parsed.rows : [];   // statements without result rows (INSERT, DO) → []
}

/** Executes a (generated) SQL file; returns { code, out, err } without throwing. */
export const sqlFile = (path) => run(["db", "query", "--yes", "-f", path]);
