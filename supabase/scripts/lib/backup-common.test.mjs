// Unit tests for backup/restore guards and helpers (node --test supabase/scripts/lib/backup-common.test.mjs).
// Fictional project ids only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { compareCounts, copyCounter, decideExportSource, decideRestoreTarget, insideRepo, REPO_ROOT, totp } from "./backup-common.mjs";

const PROD = "aaaaaaaaaaaaaaaaaaaa", TMP = "cccccccccccccccccccc";
const url = (r) => `https://${r}.supabase.co`;
const db = (r) => `postgresql://postgres.${r}:pw@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`;

test("backups are never written into the repository", () => {
  assert.equal(insideRepo(REPO_ROOT), true);
  assert.equal(insideRepo(`${REPO_ROOT}/supabase/backups`), true);
  assert.equal(insideRepo(`${REPO_ROOT}/../PerfectlyHair-Backups`), false);
});

const exp = (o = {}) => ({ supabaseUrl: url(PROD), dbUrl: db(PROD), confirm: PROD, expect: "production", onVercel: false,
  marker: { environment: "production", ref: PROD }, ...o });
test("export: production source with matching ids and confirmation", () => assert.equal(decideExportSource(exp()).ok, true));
test("export: refuses mismatches, missing confirmation, wrong marker, Vercel", () => {
  assert.equal(decideExportSource(exp({ confirm: undefined })).ok, false);
  assert.equal(decideExportSource(exp({ confirm: TMP })).ok, false);
  assert.equal(decideExportSource(exp({ dbUrl: db(TMP) })).ok, false);
  assert.equal(decideExportSource(exp({ marker: null })).ok, false);
  assert.equal(decideExportSource(exp({ marker: { environment: "production", ref: TMP } })).ok, false);
  assert.equal(decideExportSource(exp({ marker: { environment: "development", ref: PROD } })).ok, false);
  assert.equal(decideExportSource(exp({ expect: "restore" })).ok, false);
  assert.equal(decideExportSource(exp({ onVercel: true })).ok, false);
});

const tgt = (o = {}) => ({ supabaseUrl: url(TMP), dbUrl: db(TMP), confirm: TMP, productionRef: PROD, onVercel: false, productionVarsLoaded: false,
  marker: { environment: "restore", ref: TMP }, ...o });
test("restore: a marked temporary project is accepted", () => assert.equal(decideRestoreTarget(tgt()).ok, true));
test("restore: production is refused in every combination", () => {
  assert.equal(decideRestoreTarget(tgt({ supabaseUrl: url(PROD), dbUrl: db(PROD), confirm: PROD, marker: { environment: "restore", ref: PROD } })).ok, false);
  assert.equal(decideRestoreTarget(tgt({ supabaseUrl: url(PROD), dbUrl: db(PROD), confirm: PROD, marker: { environment: "production", ref: PROD } })).ok, false);
  assert.equal(decideRestoreTarget(tgt({ marker: { environment: "production", ref: TMP } })).ok, false);
  assert.equal(decideRestoreTarget(tgt({ productionRef: undefined })).ok, false);
  assert.equal(decideRestoreTarget(tgt({ productionVarsLoaded: true })).ok, false);
});
test("restore: refuses mismatches, missing confirmation, foreign or missing marker, Vercel", () => {
  assert.equal(decideRestoreTarget(tgt({ dbUrl: db(PROD) })).ok, false);
  assert.equal(decideRestoreTarget(tgt({ confirm: undefined })).ok, false);
  assert.equal(decideRestoreTarget(tgt({ marker: { environment: "development", ref: TMP } })).ok, false);
  assert.equal(decideRestoreTarget(tgt({ marker: { environment: "restore", ref: PROD } })).ok, false);
  assert.equal(decideRestoreTarget(tgt({ marker: null })).ok, false);
  assert.equal(decideRestoreTarget(tgt({ marker: null, allowMissingMarker: true })).ok, true);
  assert.equal(decideRestoreTarget(tgt({ onVercel: true })).ok, false);
});

test("COPY rows are counted per table without altering the stream", async () => {
  const dump = [
    "SET statement_timeout = 0;",
    "COPY public.customers (id, first_name) FROM stdin;",
    "1\tErika", "2\tMax\\nZeile", "\\.",
    "COPY \"auth\".\"users\" (id) FROM stdin;", "\\.",
    "COPY audit.log (id) FROM stdin;", "1", "2", "3", "\\.", "",
  ].join("\n");
  const counter = copyCounter();
  let out = "";
  const chunks = []; for (let i = 0; i < dump.length; i += 7) chunks.push(Buffer.from(dump.slice(i, i + 7)));
  await pipeline(Readable.from(chunks), counter, new Writable({ write(c, _e, cb) { out += c; cb(); } }));
  assert.equal(out, dump);
  assert.deepEqual(counter.counts, { "public.customers": 2, "auth.users": 0, "audit.log": 3 });
});

test("TOTP matches the RFC 6238 SHA-1 test vectors", () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";            // "12345678901234567890"
  const vectors = [[59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"], [1234567890, "89005924"], [2000000000, "69279037"]];
  for (const [t, code] of vectors) assert.equal(totp(secret, t, { digits: 8 }), code);
  assert.equal(totp(secret, 59).length, 6);
});

test("count comparison lists every difference", () => {
  assert.deepEqual(compareCounts({ a: 1, b: 2 }, { a: 1, b: 2, c: 9 }), []);
  assert.deepEqual(compareCounts({ a: 1, b: 2 }, { a: 1 }), [{ table: "b", expected: 2, actual: null }]);
});
