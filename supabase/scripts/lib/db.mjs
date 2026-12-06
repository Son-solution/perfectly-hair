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

function run(args) {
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
 * Finds the CLI's JSON result object inside stdout. The CLI may print other text before or after
 * it (e.g. update notices, untrusted-data warnings); each balanced {...} block is tried until one
 * parses to an object with `rows` or `error`. Returns null if none is found.
 */
export function extractCliJson(text) {
  const s = String(text ?? "");
  for (let start = s.indexOf("{"); start >= 0; start = s.indexOf("{", start + 1)) {
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        try {
          const o = JSON.parse(s.slice(start, i + 1));
          if (o && typeof o === "object" && ("rows" in o || "error" in o)) return o;
        } catch { /* not this block */ }
        break;
      }
    }
  }
  return null;
}

/** Single statement; returns rows. readOnly uses the CLI's read-only transaction. */
export async function sql(query, { readOnly = false, expectRows = false } = {}) {
  const r = await run(["db", "query", "--yes", "-o", "json", ...(readOnly ? ["--read-only"] : []), query]);
  const parsed = extractCliJson(r.out);
  if (r.code !== 0 || parsed?.error) throw new Error(`SQL fehlgeschlagen: ${String(parsed?.error?.message || r.err || r.out).slice(0, 300)}`);
  // Queries that must return a result set fail loudly on unexpected CLI output (no silent []).
  if (expectRows && !Array.isArray(parsed?.rows)) throw new Error(`Unerwartete CLI-Ausgabe (Exit ${r.code}): ${String(r.out || r.err).replace(/s+/g, " ").slice(0, 300)}`);
  return Array.isArray(parsed?.rows) ? parsed.rows : [];   // statements without result rows (INSERT, DO) → []
}

/** Executes a (generated) SQL file; returns { code, out, err } without throwing. */
export const sqlFile = (path) => run(["db", "query", "--yes", "-f", path]);
