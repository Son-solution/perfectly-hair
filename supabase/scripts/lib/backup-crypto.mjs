/**
 * Streaming, authenticated encryption for backup files (Step 12.7). Node built-ins only — no
 * extra software, no cost. Plaintext never touches the disk: dumps are piped straight into the
 * encryptor, and the decryptor releases a chunk only after its authentication tag verified.
 *
 * Format "PHBK" v1:
 *   header (32 B) = "PHBK" | version 1 | log2(N) | r | p | salt (16 B) | nonce prefix (8 B)
 *   key           = scrypt(password, salt, 32, N, r, p)
 *   record        = flag (1 B: 0 = more, 1 = final) | length (u32 BE) | ciphertext | GCM tag (16 B)
 *   per record    : AES-256-GCM, nonce = prefix | counter (u32 BE), AAD = header | counter | flag
 * Exactly one final record ends the stream; a missing final record (truncation), reordered,
 * altered or appended records, or a wrong password all fail.
 */
import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { Transform } from "node:stream";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb);
const MAGIC = Buffer.from("PHBK");
const VERSION = 1;
const HEADER_LEN = 32;
const CHUNK = 1024 * 1024;
const TAG = 16;
export const MIN_PASSWORD_LENGTH = 16;

const DEFAULT_KDF = { logN: 17, r: 8, p: 1 };          // ≈128 MiB, ~0.5 s per file

async function deriveKey(password, salt, { logN, r, p }) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) throw new Error(`Passwort zu kurz (mindestens ${MIN_PASSWORD_LENGTH} Zeichen).`);
  if (logN < 14 || logN > 20 || r < 1 || r > 16 || p < 1 || p > 4) throw new Error("Ungültige Schlüsselparameter.");
  return scrypt(password.normalize("NFC"), salt, 32, { N: 2 ** logN, r, p, maxmem: 512 * 1024 * 1024 });
}

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const nonceFor = (prefix, counter) => Buffer.concat([prefix, u32(counter)]);
const aadFor = (header, counter, flag) => Buffer.concat([header, u32(counter), Buffer.from([flag])]);

/** Returns a Transform that encrypts everything written to it. */
export async function createEncryptStream(password, kdf = DEFAULT_KDF) {
  const salt = randomBytes(16), prefix = randomBytes(8);
  const header = Buffer.concat([MAGIC, Buffer.from([VERSION, kdf.logN, kdf.r, kdf.p]), salt, prefix]);
  const key = await deriveKey(password, salt, kdf);
  let counter = 0, pending = [], pendingLen = 0, headerSent = false;
  const seal = (plain, flag) => {
    if (counter >= 0xffffffff) throw new Error("Datei zu groß für ein Archiv.");
    const c = createCipheriv("aes-256-gcm", key, nonceFor(prefix, counter));
    c.setAAD(aadFor(header, counter, flag));
    const ct = Buffer.concat([c.update(plain), c.final()]);
    counter += 1;
    return Buffer.concat([Buffer.from([flag]), u32(ct.length), ct, c.getAuthTag()]);
  };
  return new Transform({
    transform(chunk, _enc, cb) {
      try {
        if (!headerSent) { this.push(header); headerSent = true; }
        pending.push(chunk); pendingLen += chunk.length;
        while (pendingLen > CHUNK) {                       // keep ≥1 byte back so the last record can be final
          const all = Buffer.concat(pending);
          this.push(seal(all.subarray(0, CHUNK), 0));
          pending = [all.subarray(CHUNK)]; pendingLen = pending[0].length;
        }
        cb();
      } catch (e) { cb(e); }
    },
    flush(cb) {
      try {
        if (!headerSent) { this.push(header); headerSent = true; }
        this.push(seal(Buffer.concat(pending), 1));
        key.fill(0);
        cb();
      } catch (e) { cb(e); }
    },
  });
}

/** Returns a Transform that decrypts and authenticates a PHBK stream. */
export function createDecryptStream(password) {
  let buf = Buffer.alloc(0), header = null, key = null, prefix = null, counter = 0, done = false;
  const fail = (msg) => new Error(`Entschlüsselung fehlgeschlagen: ${msg}`);
  async function process(stream) {
    if (!header) {
      if (buf.length < HEADER_LEN) return;
      header = buf.subarray(0, HEADER_LEN);
      if (!timingSafeEqual(header.subarray(0, 4), MAGIC) || header[4] !== VERSION) throw fail("kein Perfectly-Hair-Backup (oder unbekannte Version).");
      const kdf = { logN: header[5], r: header[6], p: header[7] };
      key = await deriveKey(password, header.subarray(8, 24), kdf);
      prefix = header.subarray(24, 32);
      buf = buf.subarray(HEADER_LEN);
    }
    while (buf.length >= 5) {
      if (done) throw fail("Daten nach dem Archivende.");
      const flag = buf[0], len = buf.readUInt32BE(1);
      if (flag > 1 || len > CHUNK + 64) throw fail("beschädigter Datensatz.");
      if (buf.length < 5 + len + TAG) return;
      const ct = buf.subarray(5, 5 + len), tag = buf.subarray(5 + len, 5 + len + TAG);
      const d = createDecipheriv("aes-256-gcm", key, nonceFor(prefix, counter));
      d.setAAD(aadFor(header, counter, flag));
      d.setAuthTag(tag);
      let plain;
      try { plain = Buffer.concat([d.update(ct), d.final()]); } catch { throw fail("falsches Passwort oder veränderte Datei."); }
      counter += 1;
      buf = buf.subarray(5 + len + TAG);
      if (plain.length) stream.push(plain);
      if (flag === 1) done = true;
    }
  }
  return new Transform({
    transform(chunk, _enc, cb) {
      buf = Buffer.concat([buf, chunk]);
      process(this).then(() => cb(), cb);
    },
    flush(cb) {
      process(this).then(() => {
        if (!header) return cb(fail("Datei leer oder zu kurz."));
        if (done && buf.length) return cb(fail("Daten nach dem Archivende."));
        if (!done || buf.length) return cb(fail("Datei unvollständig (abgeschnitten)."));
        key?.fill(0);
        cb();
      }, cb);
    },
  });
}
