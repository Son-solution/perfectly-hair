// Unit tests for the backup encryption (node --test supabase/scripts/lib/backup-crypto.test.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomBytes } from "node:crypto";
import { createDecryptStream, createEncryptStream } from "./backup-crypto.mjs";

const PW = "correct horse battery staple 42";
const FAST = { logN: 14, r: 8, p: 1 };                // fast KDF for tests only

async function collect(stream, input) {
  const out = [];
  await pipeline(Readable.from(input), stream, async function* (src) { for await (const c of src) out.push(c); });
  return Buffer.concat(out);
}
const enc = async (plain, pw = PW) => collect(await createEncryptStream(pw, FAST), [plain]);
const dec = (cipher, pw = PW) => collect(createDecryptStream(pw), [cipher]);

test("round trip: empty, small and multi-chunk data", async () => {
  for (const size of [0, 1, 1000, 1024 * 1024, 1024 * 1024 + 1, 3 * 1024 * 1024 + 17]) {
    const plain = randomBytes(size);
    const cipher = await enc(plain);
    assert.ok(!cipher.includes(plain.subarray(0, Math.min(64, size))) || size === 0);
    assert.deepEqual(await dec(cipher), plain, `size ${size}`);
  }
});
test("decrypts input delivered in arbitrary small pieces", async () => {
  const plain = randomBytes(2 * 1024 * 1024 + 5);
  const cipher = await enc(plain);
  const pieces = []; for (let i = 0; i < cipher.length; i += 777) pieces.push(cipher.subarray(i, i + 777));
  assert.deepEqual(await collect(createDecryptStream(PW), pieces), plain);
});
test("the same plaintext encrypts differently every time", async () => {
  const plain = Buffer.from("same");
  assert.notDeepEqual(await enc(plain), await enc(plain));
});
test("wrong password is refused", async () => {
  const cipher = await enc(Buffer.from("geheim"));
  await assert.rejects(dec(cipher, "wrong password but long enough"), /falsches Passwort/);
});
test("tampering, truncation and appended data are refused", async () => {
  const cipher = await enc(randomBytes(1024 * 1024 + 100));
  const flipped = Buffer.from(cipher); flipped[cipher.length - 40] ^= 1;
  await assert.rejects(dec(flipped));
  const headerFlip = Buffer.from(cipher); headerFlip[10] ^= 1;
  await assert.rejects(dec(headerFlip));
  await assert.rejects(dec(cipher.subarray(0, cipher.length - 1)), /unvollständig|beschädigt/);
  const firstRecordOnly = cipher.subarray(0, 32 + 5 + 1024 * 1024 + 16);
  await assert.rejects(dec(firstRecordOnly), /unvollständig/);
  await assert.rejects(dec(Buffer.concat([cipher, Buffer.from([0])])), /nach dem Archivende|beschädigt/);
  await assert.rejects(dec(Buffer.alloc(0)), /leer/);
  await assert.rejects(dec(Buffer.from("not a backup file at all, definitely not")), /kein Perfectly-Hair-Backup/);
});
test("short passwords are refused", async () => {
  await assert.rejects(createEncryptStream("short", FAST), /zu kurz/);
});
