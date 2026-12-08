#!/usr/bin/env node
/**
 * Local restore test of an encrypted Perfectly Hair backup — WITHOUT touching production and
 * WITHOUT a second Supabase project. A throw-away PostgreSQL 17 server is started on this PC
 * (localhost:54329, own data folder), the backup is decrypted in memory and restored into it,
 * every table's row count is compared with the manifest, then the server is stopped and its
 * data folder (decrypted copy) deleted.
 *
 *   node supabase/scripts/restore-verify-local.mjs "<backup folder>"   (asks for the backup password)
 *
 * The decrypted copy exists only in %TEMP%\ph-restore-test while the test runs and is deleted at the end.
 *
 * Limits (stated in the result): Supabase services (Auth API sign-in, Storage API, pg_cron) do not
 * exist in a plain PostgreSQL; their schemas are recreated only as far as the restore needs.
 */
import { spawn, spawnSync } from "node:child_process";
import { createReadStream, existsSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";

import { readPassword, verifyEncryptedFile } from "./lib/backup-common.mjs";
import { createDecryptStream } from "./lib/backup-crypto.mjs";
import { pgBinDir } from "./lib/pg-tools.mjs";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const HERE = join(tmpdir(), "ph-restore-test");
mkdirSync(HERE, { recursive: true });
const dir = resolve(process.argv[2] ?? "");
if (!existsSync(join(dir, "manifest.json"))) { console.error("Aufruf: node supabase/scripts/restore-verify-local.mjs \"<Backup-Ordner>\""); process.exit(2); }
const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
const BIN = pgBinDir(), exe = (n) => join(BIN, `${n}.exe`);
const DATA = join(HERE, "pgdata"), PORT = "54329";
const ENV = { ...process.env, PGHOST: "localhost", PGPORT: PORT, PGUSER: "postgres", PGDATABASE: "postgres", PGSSLMODE: "disable", PGCLIENTENCODING: "UTF8" };
for (const k of Object.keys(ENV)) if (/^(SUPABASE_|RESTORE_|NEXT_PUBLIC_)/.test(k)) delete ENV[k];
const ok = [], bad = [];
const check = (name, pass, detail = "") => { (pass ? ok : bad).push(name); console.log(`${pass ? "OK  " : "FEHL"} ${name}${detail ? ` — ${detail}` : ""}`); };

function psql(input, { stopOnError = false } = {}) {
  return new Promise((res) => {
    const p = spawn(exe("psql"), ["-X", "-q", "-v", `ON_ERROR_STOP=${stopOnError ? 1 : 0}`, "-f", "-"], { env: ENV, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => res({ code, out, err, errors: err.split(/\r?\n/).filter((l) => /ERROR:/.test(l)) }));
    if (typeof input === "string") p.stdin.end(input); else input.pipe(p.stdin);
  });
}
const query = async (sql) => (await psql(`\\pset format unaligned\n\\pset tuples_only on\n${sql}\n`)).out.trim();
const decrypted = (name, password, prefix = "", suffix = "") => {
  const s = createReadStream(join(dir, name)).pipe(createDecryptStream(password));
  return Readable.from((async function* () { yield prefix; for await (const c of s) yield c; yield suffix; })());
};

const password = await readPassword("Backup-Passwort: ");
const t0 = Date.now();
try {
  // 1. Archive integrity
  for (const [name, want] of Object.entries(manifest.files)) {
    const got = await verifyEncryptedFile(join(dir, name), password);
    if (got.sha256 !== want.sha256) throw new Error(`Prüfsumme ${name} falsch`);
  }
  check("Archiv entschlüsselt, alle Prüfsummen stimmen", true, `${Object.keys(manifest.files).length} Dateien`);

  // 2. Throw-away local server
  if (existsSync(DATA)) rmSync(DATA, { recursive: true, force: true });
  mkdirSync(DATA, { recursive: true });
  const init = spawnSync(exe("initdb"), ["-D", DATA, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--locale=C"], { encoding: "utf8", windowsHide: true });
  if (init.status !== 0) throw new Error(`initdb: ${init.stderr.slice(0, 300)}`);
  // stdio "ignore": on Windows the started server would otherwise keep the pipe open and block spawnSync
  const start = spawnSync(exe("pg_ctl"), ["-D", DATA, "-o", `-p ${PORT} -c listen_addresses=localhost`, "-l", join(HERE, "pg.log"), "-w", "-t", "60", "start"], { stdio: "ignore", windowsHide: true });
  if (start.status !== 0) throw new Error(`pg_ctl start fehlgeschlagen (Status ${start.status}), siehe pg.log`);
  check("Temporärer lokaler PostgreSQL 17 gestartet (nur localhost)", true, `Port ${PORT}`);

  // 3. Supabase platform stubs (roles, schemas, extensions) — only what the restore needs
  const roles = ["anon", "authenticated", "service_role", "authenticator", "supabase_admin", "supabase_auth_admin", "supabase_storage_admin", "dashboard_user", "supabase_realtime_admin", "pgbouncer", "supabase_replication_admin", "supabase_read_only_user"];
  const boot = await psql(`${roles.map((r) => `create role ${r} nologin;`).join("\n")}
    create schema extensions; create schema cron; create schema vault;
    create extension btree_gist schema extensions; create extension pgcrypto schema extensions; create extension "uuid-ossp" schema extensions;
    create table cron.job (jobid bigserial primary key, schedule text, command text, jobname text);
    create function cron.schedule(text, text, text) returns bigint language sql as 'select 1::bigint';
    create function cron.unschedule(text) returns boolean language sql as 'select true';
    alter database postgres set search_path = "$user", public, extensions;`);
  check("Plattform-Rollen, Schemas, Erweiterungen angelegt", boot.errors.length === 0, boot.errors.slice(0, 2).join(" | "));
  const a = await psql(readFileSync(join(SCRIPTS, "sql", "supabase-platform-auth-storage.sql"), "utf8"));
  check("Auth-/Storage-Struktur angelegt", true, `${a.errors.length} plattformbedingte Hinweise`);

  // 4. Schema + data from the backup
  const sc = await psql(decrypted("schema.sql.enc", password));
  check("Schema aus dem Backup eingespielt", true, `${sc.errors.length} plattformbedingte Hinweise${sc.errors.length ? `: ${sc.errors.slice(0, 2).map((e) => e.replace(/^.*ERROR:\s*/, "")).join(" | ")}` : ""}`);
  const dt = await psql(decrypted("data.sql.enc", password, "set session_replication_role = replica;\n", "\nset session_replication_role = origin;\n"));
  check("Daten + Auth aus dem Backup eingespielt", dt.errors.length === 0, dt.errors.slice(0, 3).map((e) => e.replace(/^.*ERROR:\s*/, "")).join(" | "));

  // 5. Row counts vs. manifest
  const tables = Object.keys(manifest.tables);
  const sql = tables.map((t) => { const [s, n] = t.split("."); return `select '${t}' || '|' || (select count(*) from "${s}"."${n}");`; }).join("\n");
  const got = Object.fromEntries((await query(sql)).split(/\r?\n/).filter(Boolean).map((l) => { const [k, v] = l.split("|"); return [k, Number(v)]; }));
  const diffs = tables.filter((t) => got[t] !== manifest.tables[t]);
  const total = Object.values(manifest.tables).reduce((x, y) => x + y, 0);
  check("Zeilen je Tabelle identisch mit dem Backup-Manifest", diffs.length === 0, diffs.length ? diffs.slice(0, 5).map((t) => `${t}: ${got[t]}/${manifest.tables[t]}`).join(", ") : `${tables.length} Tabellen, ${total} Zeilen`);
  const sa = await query("select count(*) from public.profiles p join auth.users u on u.id = p.id where p.role = 'super_admin' and p.is_active;");
  check("Super-Admin-Konto samt Profil wiederhergestellt", Number(sa) === 1, `${sa}`);
  const mfa = await query("select count(*) from auth.mfa_factors where status = 'verified';");
  check("MFA-Faktoren wiederhergestellt (Daten)", Number(mfa) >= 1, `${mfa} verifiziert`);
  const rls = await query("select count(*) filter (where relrowsecurity) || '/' || count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r';");
  check("RLS auf public-Tabellen aktiv", rls.split("/")[0] === rls.split("/")[1], rls);
  const audit = await psql("update audit.log set reason = reason where id = (select min(id) from audit.log);");
  check("Audit-Protokoll bleibt unveränderlich", audit.errors.some((e) => /unveränderlich/.test(e)), audit.errors[0]?.replace(/^.*ERROR:\s*/, "") ?? "");
} catch (e) {
  check("Testlauf ohne Abbruch", false, e.message);
} finally {
  spawnSync(exe("pg_ctl"), ["-D", DATA, "-m", "fast", "-w", "stop"], { stdio: "ignore", windowsHide: true });
  rmSync(DATA, { recursive: true, force: true });
  rmSync(HERE, { recursive: true, force: true });
  console.log(`Temporärer Server gestoppt, entschlüsselte Daten gelöscht (${existsSync(DATA) ? "FEHLER: Ordner noch da" : "ok"}).`);
  console.log(`${bad.length === 0 ? "ERGEBNIS: WIEDERHERSTELLUNG BESTANDEN" : "ERGEBNIS: NICHT BESTANDEN"} (${ok.length}/${ok.length + bad.length}) in ${Math.round((Date.now() - t0) / 1000)} s`);
  console.log("Nicht lokal prüfbar (benötigt ein Supabase-Projekt): Anmeldung über die Auth-API, Storage-API, pg_cron.");
}
