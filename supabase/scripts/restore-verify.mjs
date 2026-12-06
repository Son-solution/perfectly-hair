#!/usr/bin/env node
/**
 * Restore rehearsal on a TEMPORARY, isolated Supabase Free project (Step 12.7,
 * docs/BACKUP_RESTORE.md §7). Never production: every writing step requires the database marker
 * 'restore', the typed project id, a project id different from SUPABASE_PRODUCTION_PROJECT_REF,
 * and refuses when production variables are loaded. Every writing SQL transaction re-checks the
 * marker inside the database.
 *
 *   PH_CONFIRM_TARGET=<temp id> node --env-file=.env.restore.local supabase/scripts/restore-verify.mjs <command> [options]
 *
 * .env.restore.local (git-ignored, deleted after the rehearsal):
 *   RESTORE_SUPABASE_URL, RESTORE_PUBLISHABLE_KEY, RESTORE_SECRET_KEY, RESTORE_DB_URL,
 *   SUPABASE_PRODUCTION_PROJECT_REF (production id — only used to refuse it)
 *
 * Commands
 *   check                    read-only: identity, marker, migrations, row counts
 *   init-marker              writes marker 'restore' once (fresh temporary project after `db push`)
 *   seed                     synthetic data + temporary test super admin WITH verified TOTP factor +
 *                            one synthetic Storage file; credentials are saved ENCRYPTED with the backup
 *                            password (rehearsal-credentials-*.json.enc in PH_BACKUP_DIR)
 *   wipe --yes-wipe=<id>     deletes ALL data of the temporary project (marker kept), Auth users and files
 *   import --backup=<dir>    restores data + Auth + Storage from an encrypted backup into the wiped project
 *   verify --backup=<dir> [--credentials=<file.enc>]
 *                            counts, migrations, schema snapshot, RLS, audit immutability, Storage
 *                            checksums, marker, and (with credentials) password + TOTP sign-in, role, anon RLS
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createDecryptStream, createEncryptStream } from "./lib/backup-crypto.mjs";
import {
  compareCounts, decideRestoreTarget, decryptToBuffer, hasher, insideRepo, readPassword, REPO_ROOT, serverUnixSeconds, totp,
} from "./lib/backup-common.mjs";
import { checkTools, maskDb, psqlJson, psqlScript, spawnTool } from "./lib/pg-tools.mjs";
import { mask } from "./lib/target-guard.mjs";

const [command, ...rest] = process.argv.slice(2);
const opt = (n) => rest.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? null;
const E = {
  url: process.env.RESTORE_SUPABASE_URL, anon: process.env.RESTORE_PUBLISHABLE_KEY,
  secret: process.env.RESTORE_SECRET_KEY, db: process.env.RESTORE_DB_URL,
  productionRef: process.env.SUPABASE_PRODUCTION_PROJECT_REF, confirm: process.env.PH_CONFIRM_TARGET,
};
const die = (msg, code = 3) => { console.error(`ABBRUCH: ${maskDb(String(msg), E.db ?? "")}`); process.exit(code); };
const COMMANDS = ["check", "init-marker", "seed", "wipe", "import", "verify"];
if (!COMMANDS.includes(command)) { console.error(`Befehl: ${COMMANDS.join(" | ")}`); process.exit(2); }
const EXCLUDED = ["private.environment", "private.test_run_authorizations"];
// Objects created by our migrations must match exactly; platform-managed sections (extensions,
// roles, default ACLs, Supabase event triggers) can differ between projects and are reported only.
const STRICT_SECTIONS = ["relation", "function", "policy", "trigger_on_auth"];

// ---- guard ---------------------------------------------------------------------------------
const tools = checkTools();
if (!tools.ok) die(`PostgreSQL-Werkzeuge: ${tools.problems.join("; ")}`);
if (!E.url || !E.db || !E.secret || !E.anon) die("RESTORE_SUPABASE_URL, RESTORE_PUBLISHABLE_KEY, RESTORE_SECRET_KEY und RESTORE_DB_URL müssen gesetzt sein (.env.restore.local).");
let marker = null;
try { marker = (await psqlJson(E.db, "select environment, project_ref as ref from private.environment"))[0] ?? null; }
catch (e) { die(`Zielprojekt nicht lesbar (Migrationen angewendet?): ${e.message}`); }
const verdict = decideRestoreTarget({
  supabaseUrl: E.url, dbUrl: E.db, confirm: E.confirm, productionRef: E.productionRef, marker,
  onVercel: !!(process.env.VERCEL || process.env.VERCEL_ENV),
  productionVarsLoaded: !!(process.env.SUPABASE_DB_URL || process.env.SUPABASE_SECRET_KEY || process.env.NEXT_PUBLIC_SUPABASE_URL),
  allowMissingMarker: command === "init-marker",
});
if (!verdict.ok) die(verdict.reason);
const REF = verdict.ref;
console.log(`Ziel: temporäres Projekt ${mask(REF)} (Kennung: ${marker?.environment ?? "fehlt"}); Produktion ${mask(E.productionRef)} ausgeschlossen.`);

/** SQL prefix for every writing transaction: the database itself must confirm 'restore'. */
const dbGuard = `do $g$ begin
  if (select environment from private.environment) is distinct from 'restore' or (select project_ref from private.environment) is distinct from '${REF}' then
    raise exception 'RESTORE_GUARD: Ziel ist kein Wiederherstellungsprojekt (%).', coalesce((select environment from private.environment), 'ohne Kennung');
  end if; end $g$;\n`;

const adminHeaders = { apikey: E.secret, Authorization: `Bearer ${E.secret}` };
async function api(path, { method = "GET", headers = {}, body, token, key = E.anon } = {}) {
  const h = { apikey: key, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers };
  if (body !== undefined && !(body instanceof Uint8Array)) h["Content-Type"] = "application/json";
  const res = await fetch(`${E.url}${path}`, { method, headers: h, body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body) });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* binary or empty */ }
  return { status: res.status, ok: res.ok, json, text };
}
const adminApi = (path, o = {}) => api(path, { ...o, key: E.secret, headers: { ...adminHeaders, ...(o.headers ?? {}) } });
const objPath = (bucket, name) => `/storage/v1/object/${encodeURIComponent(bucket)}/${name.split("/").map(encodeURIComponent).join("/")}`;

async function dataTables() {
  return (await psqlJson(E.db, `select n.nspname || '.' || c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r','p') and n.nspname in ('public','private','audit') order by 1`)).map((r) => r.name).filter((t) => !EXCLUDED.includes(t));
}
async function counts(names) {
  const q = names.map((t) => { const [s, n] = t.split("."); return `select '${t}' as name, (select count(*) from "${s}"."${n}")::bigint as n`; }).join(" union all ");
  return Object.fromEntries((await psqlJson(E.db, q)).map((r) => [r.name, Number(r.n)]));
}
const migrations = async () => (await psqlJson(E.db, "select version from supabase_migrations.schema_migrations order by version")).map((r) => r.version);
const storageObjects = () => psqlJson(E.db, "select bucket_id as bucket, name from storage.objects order by 1, 2");
function loadBackup() {
  const dir = opt("backup");
  if (!dir || !existsSync(join(dir, "manifest.json"))) die("--backup=<Ordner mit manifest.json> fehlt.");
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  if (manifest.format !== "perfectly-hair-backup/1") die("Unbekanntes Backup-Format.");
  if (manifest.source?.project_ref === REF && command === "import") die("Backup stammt aus diesem Projekt selbst – für die Probe zuerst 'wipe'.");
  return { dir: resolve(dir), manifest };
}

// ---- commands ------------------------------------------------------------------------------
if (command === "check") {
  const t = await dataTables();
  const c = await counts([...t, "auth.users", "auth.mfa_factors"]);
  const m = await migrations();
  console.log(`Migrationen: ${m.length} (letzte ${m.at(-1) ?? "–"}); Tabellen mit Daten: ${Object.values(c).filter((n) => n > 0).length}; auth.users: ${c["auth.users"]}; verifizierte Faktoren: ${c["auth.mfa_factors"]}; Storage-Dateien: ${(await storageObjects()).length}.`);
  process.exit(0);
}

if (command === "init-marker") {
  if (marker) die("Kennung existiert bereits.");
  const r = await psqlScript(E.db, `insert into private.environment (environment, project_ref, pre_launch, note) values ('restore', '${REF}', false, 'Temporäres Projekt für die Wiederherstellungsprobe – nach der Probe löschen');`);
  if (r.code !== 0) die(r.stderr);
  console.log("Kennung 'restore' geschrieben.");
  process.exit(0);
}

if (command === "wipe") {
  if (opt("yes-wipe") !== REF) die("Bestätigung fehlt: --yes-wipe=<Projekt-ID des temporären Projekts>.");
  const t = await dataTables();
  // 1. database data (replica mode: append-only/immutability triggers are part of the data being discarded)
  const r = await psqlScript(E.db, `${dbGuard}set local session_replication_role = replica;\ntruncate table ${t.map((x) => `"${x.split(".")[0]}"."${x.split(".")[1]}"`).join(", ")} restart identity;\n`);
  if (r.code !== 0) die(`Leeren fehlgeschlagen: ${r.stderr}`);
  // 2. Auth users through the Auth admin API (cascades identities, factors, sessions)
  for (;;) {
    const list = await adminApi("/auth/v1/admin/users?page=1&per_page=200");
    if (!list.ok) die(`Auth-Liste: HTTP ${list.status}`);
    const users = list.json?.users ?? [];
    if (!users.length) break;
    for (const u of users) { const d = await adminApi(`/auth/v1/admin/users/${u.id}`, { method: "DELETE" }); if (!d.ok) die(`Auth-Löschung: HTTP ${d.status}`); }
  }
  // 3. Storage files through the Storage API
  const objs = await storageObjects();
  for (const bucket of [...new Set(objs.map((o) => o.bucket))]) {
    const names = objs.filter((o) => o.bucket === bucket).map((o) => o.name);
    for (let i = 0; i < names.length; i += 100) {
      const d = await adminApi(`/storage/v1/object/${encodeURIComponent(bucket)}`, { method: "DELETE", body: { prefixes: names.slice(i, i + 100) } });
      if (!d.ok) die(`Storage-Löschung (${bucket}): HTTP ${d.status}`);
    }
  }
  const after = await counts([...t, "auth.users"]);
  const left = Object.entries(after).filter(([, n]) => n > 0);
  if (left.length || (await storageObjects()).length) die(`Nicht leer: ${left.map(([k, n]) => `${k}=${n}`).join(", ")}`);
  console.log(`Geleert: ${t.length} Tabellen, Auth-Benutzer und Storage-Dateien. Kennung 'restore' bleibt.`);
  process.exit(0);
}

if (command === "seed") {
  const c = await counts(["auth.users", "public.customers", "public.employees"]);
  if (Object.values(c).some((n) => n > 0)) die("Ziel enthält bereits Benutzer/Kunden/Mitarbeiter – 'seed' nur auf einem frischen temporären Projekt.");
  const base = resolve(process.env.PH_BACKUP_DIR || join(homedir(), "PerfectlyHair-Backups"));
  if (insideRepo(base, REPO_ROOT)) die("PH_BACKUP_DIR liegt im Repository.");
  const password = await readPassword("Backup-Passwort (verschlüsselt die Test-Zugangsdaten): ", { confirm: true });
  const email = `restore-probe-${randomBytes(4).toString("hex")}@example.com`;
  const userPassword = randomBytes(18).toString("base64url");
  const adminEmployee = randomUUID();
  // synthetic, fictional data only (reserved example domains)
  const r = await psqlScript(E.db, `${dbGuard}
    insert into public.employees (id, first_name, last_name, email, position, employment_type, audiences) values
      ('${adminEmployee}', 'Probe', 'Administrator', '${email}', 'Inhaber (Test)', 'vollzeit', '{}'),
      (gen_random_uuid(), 'Mara', 'Beispiel', 'mara.beispiel@example.invalid', 'Friseurin', 'vollzeit', '{damen,kinder}'),
      (gen_random_uuid(), 'Jonas', 'Muster', 'jonas.muster@example.invalid', 'Friseur', 'teilzeit', '{herren}');
    insert into public.customers (first_name, last_name, phone_display, email, audience, source, legal_basis) values
      ('Erika', 'Testkundin', '0611 0000001', 'erika@example.invalid', 'damen', 'telefon', 'vertragsanbahnung'),
      ('Max', 'Testkunde', '0611 0000002', 'max@example.invalid', 'herren', 'vor_ort', 'vertragsanbahnung');
    insert into public.account_invitations (email, role, employee_id, expires_at) values ('${email}', 'super_admin', '${adminEmployee}', now() + interval '1 hour');`);
  if (r.code !== 0) die(`Synthetische Daten: ${r.stderr}`);
  const created = await adminApi("/auth/v1/admin/users", { method: "POST", body: { email, password: userPassword, email_confirm: true } });
  if (!created.ok) die(`Test-Administrator: HTTP ${created.status} ${created.text.slice(0, 200)}`);
  const userId = created.json.id;
  const role = (await psqlJson(E.db, `select role from public.profiles where id = '${userId}'`))[0]?.role;
  if (role !== "super_admin") die(`Profil nicht als super_admin angelegt (${role ?? "kein Profil"}).`);
  const signIn = await api("/auth/v1/token?grant_type=password", { method: "POST", body: { email, password: userPassword } });
  if (!signIn.ok) die(`Anmeldung: HTTP ${signIn.status}`);
  const enroll = await api("/auth/v1/factors", { method: "POST", token: signIn.json.access_token, body: { factor_type: "totp", friendly_name: "Wiederherstellungsprobe" } });
  if (!enroll.ok) die(`TOTP-Registrierung: HTTP ${enroll.status} ${enroll.text.slice(0, 200)}`);
  const factorId = enroll.json.id, totpSecret = enroll.json.totp?.secret;
  const challenge = await api(`/auth/v1/factors/${factorId}/challenge`, { method: "POST", token: signIn.json.access_token, body: {} });
  const code = totp(totpSecret, await serverUnixSeconds(E.url));
  const verified = await api(`/auth/v1/factors/${factorId}/verify`, { method: "POST", token: signIn.json.access_token, body: { challenge_id: challenge.json?.id, code } });
  if (!verified.ok) die(`TOTP-Bestätigung: HTTP ${verified.status}`);
  // one synthetic file in a private bucket
  const pdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
  const up = await adminApi(objPath("hr-documents", `${adminEmployee}/wiederherstellungsprobe.pdf`), { method: "POST", body: pdf, headers: { "Content-Type": "application/pdf", "x-upsert": "false" } });
  if (!up.ok) die(`Storage-Testdatei: HTTP ${up.status} ${up.text.slice(0, 200)}`);
  mkdirSync(base, { recursive: true });
  const ts = new Date((await serverUnixSeconds(E.url)) * 1000).toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const credFile = join(base, `rehearsal-credentials-${ts}.json.enc`);
  await pipeline(Readable.from([Buffer.from(JSON.stringify({ project_ref: REF, email, password: userPassword, totp_secret: totpSecret, factor_id: factorId, user_id: userId }))]),
    await createEncryptStream(password), createWriteStream(credFile, { flags: "wx" }));
  console.log(`Synthetische Daten angelegt: 3 Mitarbeitende, 2 Kunden, Test-super_admin mit verifiziertem TOTP-Faktor, 1 Storage-Datei.`);
  console.log(`Test-Zugangsdaten (verschlüsselt): ${credFile}`);
  process.exit(0);
}

if (command === "import") {
  const { dir, manifest } = loadBackup();
  const t = await dataTables();
  const c = await counts([...t, "auth.users"]);
  const nonEmpty = Object.entries(c).filter(([, n]) => n > 0);
  if (nonEmpty.length || (await storageObjects()).length) die(`Ziel ist nicht leer (zuerst 'wipe'): ${nonEmpty.slice(0, 5).map(([k, n]) => `${k}=${n}`).join(", ")}`);
  const m = await migrations();
  if (JSON.stringify(m) !== JSON.stringify(manifest.migrations)) die(`Migrationsstand weicht ab: Ziel ${m.length}, Backup ${manifest.migrations.length}. Erst dieselben Migrationen anwenden.`);
  const password = await readPassword("Backup-Passwort: ");
  console.log("Importiere Daten + Auth (eine Transaktion) …");
  // Explicit transaction: COMMIT is sent only after the whole file decrypted, authenticated and
  // matched the manifest checksum. Any failure ends the input without COMMIT → full rollback.
  const { child, done } = spawnTool("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"], E.db, { stdin: "pipe" });
  child.stdout.resume();
  const h = hasher();
  async function* feed() {
    yield Buffer.from(`begin;\n${dbGuard}set local session_replication_role = replica;\n`);
    const dec = createDecryptStream(password);
    const src = createReadStream(join(dir, "data.sql.enc"));
    src.on("error", (e) => dec.destroy(e));
    for await (const c of src.pipe(dec).pipe(h)) yield c;
    const got = h.result();
    if (got.sha256 !== manifest.files["data.sql.enc"]?.sha256) throw new Error("Prüfsumme der Daten passt nicht zum Manifest.");
    yield Buffer.from("\ncommit;\n");
  }
  const feeding = pipeline(Readable.from(feed()), child.stdin).then(() => null, (e) => e);
  const [res, feedErr] = await Promise.all([done, feeding]);
  if (feedErr) die(`Import abgebrochen, nichts übernommen: ${feedErr.message}`);
  if (res.code !== 0) die(`Import fehlgeschlagen (nichts übernommen): ${res.stderr.trim().slice(0, 800)}`);
  // storage files
  const index = JSON.parse((await decryptToBuffer(join(dir, "storage-index.json.enc"), password)).toString("utf8"));
  for (const f of index) {
    const data = await decryptToBuffer(join(dir, f.file), password);
    const up = await adminApi(objPath(f.bucket, f.path), { method: "POST", body: new Uint8Array(data), headers: { "Content-Type": f.mimetype || "application/octet-stream", "x-upsert": "false" } });
    if (!up.ok) die(`Storage-Upload fehlgeschlagen (${f.bucket}): HTTP ${up.status}`);
  }
  console.log(`Import abgeschlossen: Daten + Auth, ${index.length} Storage-Dateien. Weiter mit 'verify'.`);
  process.exit(0);
}

if (command === "verify") {
  const { dir, manifest } = loadBackup();
  const password = await readPassword("Backup-Passwort: ");
  const started = Date.now();
  const report = { at: new Date((await serverUnixSeconds(E.url)) * 1000).toISOString(), target: mask(REF), source: { environment: manifest.source.environment, created_at: manifest.created_at }, checks: [] };
  const check = (name, ok, detail = "") => { report.checks.push({ name, ok, detail }); console.log(`${ok ? "OK  " : "FEHL"} ${name}${detail ? ` — ${detail}` : ""}`); };

  const actual = await counts(Object.keys(manifest.tables));
  const diffs = compareCounts(manifest.tables, actual);
  check("Zeilen je Tabelle", diffs.length === 0, diffs.length ? diffs.slice(0, 10).map((d) => `${d.table}: ${d.actual}/${d.expected}`).join(", ") : `${Object.keys(manifest.tables).length} Tabellen, ${Object.values(manifest.tables).reduce((a, n) => a + n, 0)} Zeilen`);
  const m = await migrations();
  check("Migrationsstand", JSON.stringify(m) === JSON.stringify(manifest.migrations), `${m.length} Migrationen`);

  const snapshotSql = readFileSync(join(REPO_ROOT, "supabase", "scripts", "sql", "schema-snapshot.sql"), "utf8").replace(/^--.*$/gm, "").trim().replace(/;\s*$/, "");
  const target = await psqlJson(E.db, snapshotSql);
  const source = JSON.parse((await decryptToBuffer(join(dir, "schema-snapshot.json.enc"), password)).toString("utf8"));
  const key = (r) => `${r.section}|${r.name}|${JSON.stringify(r.detail)}`;
  const strict = (rows) => new Set(rows.filter((r) => STRICT_SECTIONS.includes(r.section)).map(key));
  const [s, tg] = [strict(source), strict(target)];
  const missing = [...s].filter((k) => !tg.has(k)), extra = [...tg].filter((k) => !s.has(k));
  check("Schema (Tabellen, RLS, Rechte, Funktionen, Policies, Auth-Trigger)", !missing.length && !extra.length,
    missing.length || extra.length ? `fehlt ${missing.length}, zusätzlich ${extra.length}: ${[...missing, ...extra].slice(0, 3).map((k) => k.split("|").slice(0, 2).join(" ")).join("; ")}` : `${s.size} Objekte identisch`);
  const info = (rows) => new Set(rows.filter((r) => !STRICT_SECTIONS.includes(r.section)).map(key));
  const infoDiff = [...info(source)].filter((k) => !info(target).has(k)).length;
  if (infoDiff) console.log(`Info: ${infoDiff} Unterschiede bei Erweiterungsversionen/Rollen/Standardrechten (projektabhängig, nicht sicherheitsrelevant geprüft).`);

  const rlsOff = await psqlJson(E.db, "select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity");
  check("RLS auf allen public-Tabellen", rlsOff.length === 0, rlsOff.map((r) => r.relname).join(", "));
  const probe = await psqlScript(E.db, "update audit.log set reason = reason where id = (select min(id) from audit.log);\n");
  const auditRows = (await psqlJson(E.db, "select count(*)::int n from audit.log"))[0].n;
  check("Audit-Protokoll unveränderlich", auditRows === 0 || (probe.code !== 0 && /unveränderlich/.test(probe.stderr)), auditRows === 0 ? "leer – nicht prüfbar" : "Änderung abgewiesen");
  const mk = (await psqlJson(E.db, "select environment, project_ref from private.environment"))[0];
  check("Umgebungskennung bleibt 'restore'", mk?.environment === "restore" && mk?.project_ref === REF);

  const index = JSON.parse((await decryptToBuffer(join(dir, "storage-index.json.enc"), password)).toString("utf8"));
  let storageOk = 0;
  for (const f of index) {
    const res = await fetch(`${E.url}${objPath(f.bucket, f.path)}`, { headers: adminHeaders });
    if (!res.ok) continue;
    const h = hasher();
    await pipeline(Readable.fromWeb(res.body), h, new Writable({ write(_c, _e, cb) { cb(); } }));
    if (h.result().sha256 === f.sha256) storageOk += 1;
  }
  check("Storage-Dateien (Prüfsummen)", storageOk === index.length, `${storageOk}/${index.length}`);

  const credPath = opt("credentials");
  if (credPath) {
    const cred = JSON.parse((await decryptToBuffer(credPath, password)).toString("utf8"));
    const signIn = await api("/auth/v1/token?grant_type=password", { method: "POST", body: { email: cred.email, password: cred.password } });
    check("Anmeldung mit wiederhergestelltem Passwort-Hash", signIn.ok, `HTTP ${signIn.status}`);
    if (signIn.ok) {
      const challenge = await api(`/auth/v1/factors/${cred.factor_id}/challenge`, { method: "POST", token: signIn.json.access_token, body: {} });
      const code = totp(cred.totp_secret, await serverUnixSeconds(E.url));
      const v = await api(`/auth/v1/factors/${cred.factor_id}/verify`, { method: "POST", token: signIn.json.access_token, body: { challenge_id: challenge.json?.id, code } });
      check("Zweiter Faktor (TOTP) nach Wiederherstellung", v.ok, v.ok ? "AAL2 erreicht" : `HTTP ${v.status} – Faktor muss ggf. neu eingerichtet werden (siehe BACKUP_RESTORE §8)`);
      if (v.ok) {
        const prof = await api(`/rest/v1/profiles?select=role&id=eq.${cred.user_id}`, { token: v.json.access_token });
        check("Rolle super_admin nach Wiederherstellung", prof.ok && prof.json?.[0]?.role === "super_admin", `HTTP ${prof.status}`);
      }
    }
    const anon = await api("/rest/v1/customers?select=id&limit=1");
    check("Anonymer Zugriff auf Kundendaten gesperrt (RLS)", !anon.ok || (Array.isArray(anon.json) && anon.json.length === 0), `HTTP ${anon.status}`);
  } else {
    console.log("Info: ohne --credentials keine Anmelde-/TOTP-Prüfung (Backup ohne Test-Administrator).");
  }
  report.duration_seconds = Math.round((Date.now() - started) / 1000);
  report.ok = report.checks.every((c) => c.ok);
  const out = join(dir, `verify-report-${report.at.replace(/[-:]/g, "").slice(0, 15)}Z.json`);
  writeFileSync(out, JSON.stringify(report, null, 2), { flag: "wx" });
  console.log(`${report.ok ? "ERGEBNIS: BESTANDEN" : "ERGEBNIS: NICHT BESTANDEN"} (${report.checks.filter((c) => c.ok).length}/${report.checks.length}); Bericht: ${out}`);
  process.exit(report.ok ? 0 : 1);
}
