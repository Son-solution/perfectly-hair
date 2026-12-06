/**
 * PostgreSQL 17 client tools (pg_dump, psql) for backup/restore (Step 12.7). Official EDB
 * binaries ZIP, unpacked outside the repository (default C:\Users\<user>\tools\pg17\pgsql\bin,
 * override with PH_PG_BIN). Connection credentials are passed ONLY through the child process
 * environment (PGHOST/PGPASSWORD/…) — never as command-line arguments, never printed.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const REQUIRED_TOOLS = ["pg_dump", "psql"];
export const REQUIRED_MAJOR = 17;

export function pgBinDir() {
  return process.env.PH_PG_BIN || join(homedir(), "tools", "pg17", "pgsql", "bin");
}
const exe = (name) => join(pgBinDir(), process.platform === "win32" ? `${name}.exe` : name);

/** Imported DLL names of a Windows PE file (import table), lower-case. */
export function peImports(path) {
  const b = readFileSync(path);
  if (b.readUInt16LE(0) !== 0x5a4d) throw new Error("kein PE-Programm");
  const pe = b.readUInt32LE(0x3c);
  if (b.readUInt32LE(pe) !== 0x4550) throw new Error("PE-Signatur fehlt");
  const nSections = b.readUInt16LE(pe + 6), optSize = b.readUInt16LE(pe + 20), opt = pe + 24;
  const magic = b.readUInt16LE(opt), dd = opt + (magic === 0x20b ? 112 : 96);
  const sections = [];
  for (let i = 0, s = opt + optSize; i < nSections; i++, s += 40) {
    sections.push({ va: b.readUInt32LE(s + 12), vsize: b.readUInt32LE(s + 8), raw: b.readUInt32LE(s + 20), rsize: b.readUInt32LE(s + 16) });
  }
  const off = (rva) => { const s = sections.find((x) => rva >= x.va && rva < x.va + Math.max(x.vsize, x.rsize)); return s ? rva - s.va + s.raw : -1; };
  const names = new Set();
  for (const [dir, size] of [[dd + 8, 20], [dd + 13 * 8, 32]]) {   // import table, delay-load import table
    const rva = b.readUInt32LE(dir);
    if (!rva) continue;
    for (let p = off(rva); p >= 0 && p + size <= b.length; p += size) {
      const nameRva = size === 20 ? b.readUInt32LE(p + 12) : b.readUInt32LE(p + 4);
      if (!nameRva) break;
      const o = off(nameRva); if (o < 0) break;
      names.add(b.toString("latin1", o, b.indexOf(0, o)).toLowerCase());
    }
  }
  return [...names];
}

const SYSTEM_DIRS = () => [join(process.env.SystemRoot || "C:\\Windows", "System32")];

/** Verifies presence, version and (on Windows) every DLL dependency, transitively. */
export function checkTools() {
  const dir = pgBinDir();
  const problems = [], versions = {};
  for (const t of REQUIRED_TOOLS) {
    if (!existsSync(exe(t))) { problems.push(`${t} fehlt in ${dir}`); continue; }
    const r = spawnSync(exe(t), ["--version"], { encoding: "utf8" });
    const m = /\(PostgreSQL\)\s+(\d+)\.(\d+)/.exec(r.stdout || "");
    versions[t] = m ? `${m[1]}.${m[2]}` : "?";
    if (!m || Number(m[1]) !== REQUIRED_MAJOR) problems.push(`${t}: Version ${versions[t]} statt ${REQUIRED_MAJOR}.x`);
  }
  const dlls = { local: [], system: [], missing: [] };
  if (process.platform === "win32" && !problems.length) {
    const seen = new Set(), queue = REQUIRED_TOOLS.map((t) => exe(t));
    while (queue.length) {
      const file = queue.shift();
      let imports = [];
      try { imports = peImports(file); } catch (e) { problems.push(`${file}: ${e.message}`); continue; }
      for (const dll of imports) {
        if (seen.has(dll)) continue;
        seen.add(dll);
        if (dll.startsWith("api-ms-win-") || dll.startsWith("ext-ms-")) { dlls.system.push(dll); continue; }  // OS API sets
        const local = join(dir, dll);
        if (existsSync(local)) { dlls.local.push(dll); queue.push(local); continue; }
        if (SYSTEM_DIRS().some((d) => existsSync(join(d, dll)))) { dlls.system.push(dll); continue; }
        dlls.missing.push(dll);
      }
    }
    if (dlls.missing.length) problems.push(`fehlende DLLs: ${dlls.missing.join(", ")}`);
  }
  return { ok: problems.length === 0, dir, versions, dlls, problems };
}

/** Child environment carrying the connection; secrets of the app are removed. */
export function pgEnv(dbUrl) {
  let u;
  try { u = new URL(dbUrl); } catch { throw new Error("Datenbank-URL ungültig."); }
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(SUPABASE_|RESTORE_|NEXT_PUBLIC_SUPABASE|PH_BACKUP_PASSWORD)/.test(k)) delete env[k];
  Object.assign(env, {
    PGHOST: u.hostname, PGPORT: u.port || "5432", PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: decodeURIComponent(u.pathname.slice(1) || "postgres"),
    PGSSLMODE: "require", PGAPPNAME: "ph-backup", PGCONNECT_TIMEOUT: "30", PGCLIENTENCODING: "UTF8",
  });
  return env;
}

/** Removes every part of the connection string from a text. */
export function maskDb(text, dbUrl) {
  let parts = [dbUrl];
  try { const u = new URL(dbUrl); parts = [dbUrl, u.password, decodeURIComponent(u.password), u.username, decodeURIComponent(u.username), u.hostname]; } catch { /* keep */ }
  return parts.filter((x) => x && x.length > 3).reduce((acc, x) => acc.split(x).join("***"), String(text ?? ""));
}

/** Spawns a tool; stdout is returned as a stream, stderr is collected (masked). */
export function spawnTool(name, args, dbUrl, { stdin = "ignore" } = {}) {
  const child = spawn(exe(name), args, { env: pgEnv(dbUrl), stdio: [stdin, "pipe", "pipe"], windowsHide: true });
  let err = "";
  child.stderr.on("data", (d) => { if (err.length < 20000) err += d; });
  const done = new Promise((resolve, reject) => {
    child.on("error", (e) => reject(new Error(maskDb(e.message, dbUrl))));
    child.on("close", (code) => resolve({ code, stderr: maskDb(err, dbUrl) }));
  });
  return { child, done };
}

/** Runs SQL through psql and returns parsed JSON rows. The query must yield one JSON value. */
export async function psqlJson(dbUrl, query, { readOnly = true } = {}) {
  const wrapped = `${readOnly ? "begin transaction read only;" : "begin;"}\nselect coalesce(jsonb_agg(t), '[]'::jsonb)::text from (${query}) t;\n${readOnly ? "rollback;" : "commit;"}\n`;
  const { child, done } = spawnTool("psql", ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-f", "-"], dbUrl, { stdin: "pipe" });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stdin.end(wrapped);
  const { code, stderr } = await done;
  if (code !== 0) throw new Error(`SQL fehlgeschlagen: ${stderr.trim().slice(0, 400)}`);
  const line = out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith("[")).pop();
  return line ? JSON.parse(line) : [];
}

/** Runs a SQL script (string) through psql in one transaction; returns { code, stderr, stdout }. */
export async function psqlScript(dbUrl, script) {
  const { child, done } = spawnTool("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "--single-transaction", "-f", "-"], dbUrl, { stdin: "pipe" });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stdin.end(script);
  const r = await done;
  return { ...r, stdout: maskDb(out, dbUrl) };
}
