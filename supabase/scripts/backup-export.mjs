#!/usr/bin/env node
/**
 * Encrypted backup export (Step 12.7, docs/BACKUP_RESTORE.md §7). READ-ONLY on the source.
 *
 *   Production (default):
 *     PH_CONFIRM_TARGET=<production id> node --env-file=.env.local supabase/scripts/backup-export.mjs [--check]
 *   Rehearsal source (temporary project, marker 'restore'):
 *     PH_CONFIRM_TARGET=<temp id> node --env-file=.env.restore.local supabase/scripts/backup-export.mjs --source=restore [--check]
 *
 * --check  only verifies tools, target, privileges and prints row counts (writes nothing).
 *
 * Writes ONE new folder below PH_BACKUP_DIR (default %USERPROFILE%\PerfectlyHair-Backups, never
 * inside the repository) containing only encrypted files plus a manifest without personal data:
 *   manifest.json            counts per table, checksums, migrations, tool versions (no personal data)
 *   schema.sql.enc           pg_dump --schema-only of public, private, audit (drift check; Git is the source of truth)
 *   data.sql.enc             pg_dump --data-only of public, private, audit + auth.users/identities/mfa_factors
 *                            (excluding private.environment and private.test_run_authorizations)
 *   schema-snapshot.json.enc catalog snapshot (supabase/scripts/sql/schema-snapshot.sql)
 *   storage-index.json.enc   bucket/path/size/type/checksum of every Storage file
 *   storage/NNNNNN.enc       every Storage file (bucket contents are not in database dumps)
 * The password is asked twice on the terminal (or PH_BACKUP_PASSWORD_FILE for automation) and
 * never stored. Plaintext never touches the disk. Afterwards every file is decrypted once in
 * memory and its checksum compared (archive readable with this password).
 */
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createEncryptStream } from "./lib/backup-crypto.mjs";
import { copyCounter, decideExportSource, hasher, insideRepo, readPassword, REPO_ROOT, verifyEncryptedFile } from "./lib/backup-common.mjs";
import { checkTools, maskDb, psqlJson, spawnTool } from "./lib/pg-tools.mjs";
import { mask } from "./lib/target-guard.mjs";

const args = process.argv.slice(2);
const source = (args.find((a) => a.startsWith("--source="))?.slice(9)) ?? "production";
const checkOnly = args.includes("--check");
if (!["production", "restore"].includes(source)) { console.error("--source=production|restore"); process.exit(2); }

const env = source === "production"
  ? { url: process.env.NEXT_PUBLIC_SUPABASE_URL, db: process.env.SUPABASE_DB_URL, secret: process.env.SUPABASE_SECRET_KEY }
  : { url: process.env.RESTORE_SUPABASE_URL, db: process.env.RESTORE_DB_URL, secret: process.env.RESTORE_SECRET_KEY };
const die = (msg, code = 3) => { console.error(`ABBRUCH: ${maskDb(msg, env.db ?? "")}`); process.exit(code); };

// Tables whose DATA is never exported: the target keeps its own environment marker.
const EXCLUDED = ["private.environment", "private.test_run_authorizations"];
const AUTH_TABLES = ["auth.users", "auth.identities", "auth.mfa_factors"];

// ---- 1. tools ---------------------------------------------------------------------------
const tools = checkTools();
if (!tools.ok) die(`PostgreSQL-Werkzeuge: ${tools.problems.join("; ")}`);
console.log(`Werkzeuge: pg_dump ${tools.versions.pg_dump}, psql ${tools.versions.psql}; DLLs vollständig (${tools.dlls.local.length} lokal, ${tools.dlls.system.length} System).`);
if (!env.url || !env.db) die(source === "production" ? "NEXT_PUBLIC_SUPABASE_URL / SUPABASE_DB_URL fehlen." : "RESTORE_SUPABASE_URL / RESTORE_DB_URL fehlen.");

// ---- 2. source identity (read-only) -----------------------------------------------------
let marker = null;
try {
  const rows = await psqlJson(env.db, "select environment, project_ref as ref, pre_launch from private.environment");
  marker = rows[0] ?? null;
} catch (e) { die(`Umgebungskennung nicht lesbar: ${e.message}`); }
const verdict = decideExportSource({ supabaseUrl: env.url, dbUrl: env.db, confirm: process.env.PH_CONFIRM_TARGET, expect: source, marker, onVercel: !!(process.env.VERCEL || process.env.VERCEL_ENV) });
if (!verdict.ok) die(verdict.reason);
console.log(`Quelle: ${marker.environment} (Projekt ${mask(verdict.ref)}, pre_launch ${marker.pre_launch}) — nur Lesezugriff.`);

// Tables, privileges and exact counts in ONE read-only transaction.
const tables = await psqlJson(env.db, `
  select n.nspname || '.' || c.relname as name, has_table_privilege(c.oid, 'select') as readable
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p') and (n.nspname in ('public', 'private', 'audit') or (n.nspname || '.' || c.relname) = any (array['${AUTH_TABLES.join("','")}']))
   order by 1`);
const exportTables = tables.filter((t) => !EXCLUDED.includes(t.name));
const unreadable = exportTables.filter((t) => !t.readable).map((t) => t.name);
if (unreadable.length) die(`Keine Leserechte für: ${unreadable.join(", ")}`);
for (const t of AUTH_TABLES) if (!tables.some((x) => x.name === t)) die(`Tabelle ${t} fehlt.`);
const countSql = exportTables.map((t) => { const [s, n] = t.name.split("."); return `select '${t.name}' as name, (select count(*) from "${s}"."${n}")::bigint as n`; }).join(" union all ");
const liveCounts = Object.fromEntries((await psqlJson(env.db, countSql)).map((r) => [r.name, Number(r.n)]));
const storageObjects = await psqlJson(env.db, "select bucket_id as bucket, name, (metadata->>'size')::bigint as size, metadata->>'mimetype' as mimetype from storage.objects order by bucket_id, name");
const migrations = (await psqlJson(env.db, "select version from supabase_migrations.schema_migrations order by version")).map((r) => r.version);
const nonEmpty = Object.entries(liveCounts).filter(([, n]) => n > 0);
console.log(`Tabellen: ${exportTables.length} (+${EXCLUDED.length} ausgeschlossen), davon mit Daten: ${nonEmpty.length}; Zeilen gesamt: ${nonEmpty.reduce((a, [, n]) => a + n, 0)}; auth.users: ${liveCounts["auth.users"]}; Storage-Dateien: ${storageObjects.length}; Migrationen: ${migrations.length}.`);
if (checkOnly) { console.log("--check: nichts geschrieben."); process.exit(0); }

// ---- 3. destination (outside the repository) --------------------------------------------
const base = resolve(process.env.PH_BACKUP_DIR || join(homedir(), "PerfectlyHair-Backups"));
if (insideRepo(base, REPO_ROOT)) die("PH_BACKUP_DIR liegt im Repository – Backups dürfen nie in Git landen.");
const serverNow = (await psqlJson(env.db, "select to_char(now() at time zone 'utc', 'YYYYMMDD\"T\"HH24MISS\"Z\"') as ts, now() as at"))[0];
const folder = join(base, `ph-backup-${serverNow.ts}-${source}`);
if (existsSync(folder)) die(`Ordner existiert bereits: ${folder}`);
if (storageObjects.length && !env.secret) die("Storage-Dateien vorhanden, aber kein Secret Key für den Download gesetzt.");

const password = await readPassword("Backup-Passwort (min. 16 Zeichen, nur im Passwortmanager speichern): ", { confirm: true });
mkdirSync(join(folder, "storage"), { recursive: true });
const files = {};

async function encryptInto(name, readable, extra = []) {
  const h = hasher();
  const out = join(folder, name);
  await pipeline(readable, ...extra, h, await createEncryptStream(password), createWriteStream(out, { flags: "wx" }));
  files[name] = h.result();
  return files[name];
}
async function dumpInto(name, dumpArgs, extra = []) {
  const { child, done } = spawnTool("pg_dump", dumpArgs, env.db);
  const piping = encryptInto(name, child.stdout, extra);
  const [r] = await Promise.all([done, piping]);
  if (r.code !== 0) die(`pg_dump (${name}) fehlgeschlagen: ${r.stderr.trim().slice(0, 600)}`);
}

// ---- 4. dumps ----------------------------------------------------------------------------
console.log("Exportiere Schema …");
await dumpInto("schema.sql.enc", ["--schema-only", "-n", "public", "-n", "private", "-n", "audit", "--no-owner", "--quote-all-identifiers"]);
console.log("Exportiere Daten (public, private, audit, Auth) …");
const counter = copyCounter();
const tableArgs = exportTables.flatMap((t) => ["-t", `"${t.name.split(".")[0]}"."${t.name.split(".")[1]}"`]);
await dumpInto("data.sql.enc", ["--data-only", "--no-owner", "--no-privileges", "--quote-all-identifiers", ...tableArgs], [counter]);
const dumpedCounts = {};
for (const t of exportTables) dumpedCounts[t.name] = counter.counts[t.name] ?? 0;

console.log("Schema-Snapshot …");
const snapshotSql = readFileSync(join(REPO_ROOT, "supabase", "scripts", "sql", "schema-snapshot.sql"), "utf8").replace(/^--.*$/gm, "").trim().replace(/;\s*$/, "");
const snapshot = await psqlJson(env.db, snapshotSql);
const snapshotFile = await encryptInto("schema-snapshot.json.enc", Readable.from([Buffer.from(JSON.stringify(snapshot))]));

// ---- 5. storage files ----------------------------------------------------------------------
const index = [];
if (storageObjects.length) {
  console.log(`Lade ${storageObjects.length} Storage-Dateien …`);
  let i = 0;
  for (const o of storageObjects) {
    i += 1;
    const res = await fetch(`${env.url}/storage/v1/object/${encodeURIComponent(o.bucket)}/${o.name.split("/").map(encodeURIComponent).join("/")}`,
      { headers: { apikey: env.secret, Authorization: `Bearer ${env.secret}` } });
    if (!res.ok || !res.body) die(`Storage-Download fehlgeschlagen (${o.bucket}, Datei ${i}): HTTP ${res.status}`);
    const name = `storage/${String(i).padStart(6, "0")}.enc`;
    const r = await encryptInto(name, Readable.fromWeb(res.body));
    index.push({ file: name, bucket: o.bucket, path: o.name, mimetype: o.mimetype, size: r.bytes, sha256: r.sha256 });
  }
}
await encryptInto("storage-index.json.enc", Readable.from([Buffer.from(JSON.stringify(index))]));

// ---- 6. manifest (no personal data) + read-back verification -------------------------------
const mismatched = Object.entries(dumpedCounts).filter(([t, n]) => liveCounts[t] !== n).map(([t]) => t);
const manifest = {
  format: "perfectly-hair-backup/1",
  created_at: serverNow.at,
  source: { environment: marker.environment, project_ref: verdict.ref, pre_launch: marker.pre_launch },
  tools: tools.versions,
  encryption: "PHBK v1: scrypt (N=2^17, r=8, p=1) + AES-256-GCM in 1 MiB authenticated records",
  files,
  tables: dumpedCounts,
  live_counts_note: mismatched.length ? `Zähler vor dem Export wichen ab (gleichzeitige Änderungen): ${mismatched.join(", ")}` : "identisch mit dem Export",
  excluded_table_data: EXCLUDED,
  migrations,
  schema_snapshot_sha256: snapshotFile.sha256,
  storage: { files: index.length, bytes: index.reduce((a, x) => a + x.size, 0) },
  not_included: [
    "Supabase-Auth-Konfiguration (SMTP, Vorlagen, Site-/Redirect-URLs, MFA-Einstellungen) – Checkliste docs/BACKUP_RESTORE.md §2",
    "API-Schlüssel, JWT-Geheimnis, Datenbankpasswort (neues Projekt = neue Schlüssel; alle Sitzungen ungültig)",
    "auth.sessions / refresh_tokens (bewusst: nach einer Wiederherstellung meldet sich jeder neu an)",
    "Vercel-, Cloudflare-Turnstile- und Resend-Einstellungen",
    "Schema: kommt aus supabase/migrations (Git); schema.sql dient nur dem Drift-Vergleich",
  ],
};
writeFileSync(join(folder, "manifest.json"), JSON.stringify(manifest, null, 2), { flag: "wx" });
writeFileSync(join(folder, "LIESMICH.txt"), [
  "Perfectly Hair – verschlüsseltes Backup.",
  "Alle *.enc-Dateien sind mit dem Backup-Passwort verschlüsselt (Passwortmanager des Eigentümers).",
  "Wiederherstellung nur mit supabase/scripts/restore-verify.mjs in ein TEMPORÄRES Projekt (docs/BACKUP_RESTORE.md).",
  "Diesen Ordner vollständig kopieren (USB-Stick im Salon + zweiter Ort). Nie unverschlüsselt weitergeben.",
  "",
].join("\r\n"), { flag: "wx" });

console.log("Prüfe Lesbarkeit aller verschlüsselten Dateien …");
for (const [name, want] of Object.entries(files)) {
  const got = await verifyEncryptedFile(join(folder, name), password);
  if (got.sha256 !== want.sha256 || got.bytes !== want.bytes) die(`Prüfung fehlgeschlagen: ${name}`);
}
console.log(`FERTIG: ${Object.keys(files).length} verschlüsselte Dateien, ${Object.values(dumpedCounts).reduce((a, n) => a + n, 0)} Zeilen, ${index.length} Storage-Dateien.`);
console.log(`Ordner: ${folder}`);
if (mismatched.length) console.log(`Hinweis: ${manifest.live_counts_note}`);
