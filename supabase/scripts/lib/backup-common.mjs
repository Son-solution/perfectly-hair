/**
 * Shared pieces of backup-export.mjs and restore-verify.mjs (Step 12.7). Pure helpers are
 * unit-tested in backup-common.test.mjs.
 */
import { createHash, createHmac } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { relative, resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { refFromDbUrl, refFromSupabaseUrl } from "./target-guard.mjs";
import { createDecryptStream, MIN_PASSWORD_LENGTH } from "./backup-crypto.mjs";

export const REPO_ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const REF = /^[a-z0-9]{20}$/;

/** True if `dir` is the repository or inside it (backups must never land in Git). */
export function insideRepo(dir, repoRoot = REPO_ROOT) {
  const rel = relative(resolve(repoRoot), resolve(dir));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Source check for an export. Read-only on the source, but the source must be exactly the
 * database the operator named (typed project id) and carry the expected marker.
 */
export function decideExportSource({ supabaseUrl, dbUrl, confirm, expect, marker, onVercel }) {
  const no = (reason) => ({ ok: false, reason });
  if (onVercel) return no("Backups laufen nie auf Vercel.");
  if (!["production", "restore"].includes(expect)) return no("Unbekannte Quelle.");
  const urlRef = refFromSupabaseUrl(supabaseUrl), dbRef = refFromDbUrl(dbUrl);
  if (!urlRef || !dbRef) return no("Projekt-ID aus Supabase-URL oder Datenbank-URL nicht ermittelbar.");
  if (urlRef !== dbRef) return no("Supabase-URL und Datenbank-URL gehören zu verschiedenen Projekten.");
  if (confirm !== urlRef) return no("PH_CONFIRM_TARGET fehlt oder passt nicht zur Quelldatenbank.");
  if (!marker || marker.ref !== urlRef) return no("Umgebungskennung fehlt oder gehört zu einem anderen Projekt.");
  if (marker.environment !== expect) return no(`Quelle ist '${marker.environment}', erwartet '${expect}'.`);
  return { ok: true, ref: urlRef };
}

/**
 * Target check for every WRITING restore step. Only a database marked 'restore', named by the
 * operator, and different from the production project id is ever written to.
 */
export function decideRestoreTarget({ supabaseUrl, dbUrl, confirm, productionRef, marker, onVercel, productionVarsLoaded, allowMissingMarker = false }) {
  const no = (reason) => ({ ok: false, reason });
  if (onVercel) return no("Wiederherstellung läuft nie auf Vercel.");
  if (productionVarsLoaded) return no("Produktions-Variablen sind geladen (SUPABASE_DB_URL / SUPABASE_SECRET_KEY / NEXT_PUBLIC_SUPABASE_URL). Nur --env-file=.env.restore.local verwenden.");
  if (!REF.test(productionRef ?? "")) return no("SUPABASE_PRODUCTION_PROJECT_REF fehlt (Projekt-ID der Produktion, um sie sicher auszuschließen).");
  const urlRef = refFromSupabaseUrl(supabaseUrl), dbRef = refFromDbUrl(dbUrl);
  if (!urlRef || !dbRef) return no("Projekt-ID aus RESTORE_SUPABASE_URL oder RESTORE_DB_URL nicht ermittelbar.");
  if (urlRef !== dbRef) return no("RESTORE_SUPABASE_URL und RESTORE_DB_URL gehören zu verschiedenen Projekten.");
  if (urlRef === productionRef) return no("Ziel ist die PRODUKTION – niemals.");
  if (confirm !== urlRef) return no("PH_CONFIRM_TARGET fehlt oder passt nicht zum Wiederherstellungsziel.");
  if (!marker) return allowMissingMarker ? { ok: true, ref: urlRef, markerMissing: true } : no("Umgebungskennung fehlt (zuerst: init-marker).");
  if (marker.ref !== urlRef) return no("Die Kennung gehört zu einem anderen Projekt.");
  if (marker.environment !== "restore") return no(`Ziel ist '${marker.environment}', nicht 'restore'.`);
  return { ok: true, ref: urlRef };
}

/** Counts COPY rows per table in a plain pg_dump stream (data passes through unchanged). */
export function copyCounter() {
  const counts = {};
  let table = null, rest = "";
  const t = new Transform({
    transform(chunk, _e, cb) {
      const lines = (rest + chunk.toString("utf8")).split("\n");
      rest = lines.pop();
      for (const l of lines) handle(l);
      cb(null, chunk);
    },
    flush(cb) { if (rest) handle(rest); cb(); },
  });
  function handle(line) {
    if (table) {
      if (line === "\\." || line === "\\.\r") { table = null; return; }
      counts[table] += 1;
      return;
    }
    const m = /^COPY ([^\s(]+) /.exec(line);
    if (m) { table = m[1].replace(/"/g, ""); counts[table] ??= 0; }
  }
  t.counts = counts;
  return t;
}

/** sha256 + byte count of everything passing through. */
export function hasher() {
  const h = createHash("sha256");
  let bytes = 0;
  const t = new Transform({ transform(c, _e, cb) { h.update(c); bytes += c.length; cb(null, c); } });
  t.result = () => ({ sha256: h.digest("hex"), bytes });
  return t;
}

/** Decrypts a file and returns { sha256, bytes } of the plaintext (nothing written). */
export async function verifyEncryptedFile(path, password) {
  const h = hasher();
  await pipeline(createReadStream(path), createDecryptStream(password), h, new Writable({ write(_c, _e, cb) { cb(); } }));
  return h.result();
}

/** Decrypts a small file into memory (indexes, credentials). */
export async function decryptToBuffer(path, password) {
  const out = [];
  await pipeline(createReadStream(path), createDecryptStream(password), new Writable({ write(c, _e, cb) { out.push(c); cb(); } }));
  return Buffer.concat(out);
}

/**
 * Backup password: from a TTY without echo, or (automation only) from the file named in
 * PH_BACKUP_PASSWORD_FILE. Never from command-line arguments, never printed.
 */
export async function readPassword(prompt, { confirm = false } = {}) {
  const file = process.env.PH_BACKUP_PASSWORD_FILE;
  if (file) return checkPw(readFileSync(file, "utf8").replace(/\r?\n$/, ""));
  if (!process.stdin.isTTY) throw new Error("Kein Terminal für die Passworteingabe (oder PH_BACKUP_PASSWORD_FILE setzen).");
  const first = await askHidden(prompt);
  if (confirm && (await askHidden("Passwort wiederholen: ")) !== first) throw new Error("Passwörter stimmen nicht überein.");
  return checkPw(first);
}
function checkPw(pw) {
  if (pw.length < MIN_PASSWORD_LENGTH) throw new Error(`Passwort zu kurz (mindestens ${MIN_PASSWORD_LENGTH} Zeichen).`);
  return pw;
}
function askHidden(prompt) {
  return new Promise((resolveP, reject) => {
    const { stdin, stdout } = process;
    stdout.write(prompt);
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding("utf8");
    let pw = "";
    const onData = (ch) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") { cleanup(); stdout.write("\n"); return resolveP(pw); }
        if (c === "\u0003") { cleanup(); stdout.write("\n"); return reject(new Error("abgebrochen")); }
        if (c === "\u007f" || c === "\b") { pw = pw.slice(0, -1); continue; }
        pw += c;
      }
    };
    const cleanup = () => { stdin.off("data", onData); stdin.setRawMode(false); stdin.pause(); };
    stdin.on("data", onData);
  });
}

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s) from a base32 secret and a UNIX time in seconds. */
export function totp(secretBase32, unixSeconds, { step = 30, digits = 6 } = {}) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = secretBase32.toUpperCase().replace(/[\s=]/g, "");
  let bits = "";
  for (const c of clean) { const v = alphabet.indexOf(c); if (v < 0) throw new Error("ungültiges Base32"); bits += v.toString(2).padStart(5, "0"); }
  const key = Buffer.from(bits.match(/.{8}/g)?.map((b) => parseInt(b, 2)) ?? []);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(unixSeconds / step)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const o = mac[mac.length - 1] & 0xf;
  const code = (mac.readUInt32BE(o) & 0x7fffffff) % 10 ** digits;
  return String(code).padStart(digits, "0");
}

/**
 * Trusted time for TOTP: the dev PC's clock is VPN-controlled and may be off by hours, so the
 * time comes from the HTTPS Date header of the Supabase project (±1 s is enough for TOTP).
 */
export async function serverUnixSeconds(url) {
  const res = await fetch(url, { method: "HEAD" });
  const d = Date.parse(res.headers.get("date") ?? "");
  if (!Number.isFinite(d)) throw new Error("Serverzeit nicht ermittelbar.");
  return Math.floor(d / 1000);
}

/** Compares expected vs. actual counts; returns a list of differences. */
export function compareCounts(expected, actual) {
  const diffs = [];
  for (const [t, n] of Object.entries(expected)) if ((actual[t] ?? null) !== n) diffs.push({ table: t, expected: n, actual: actual[t] ?? null });
  return diffs;
}
