// Unit tests for the production guard (node --test supabase/scripts/lib/target-guard.test.mjs).
// Fictional project ids only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, refFromDbUrl, refFromSupabaseUrl } from "./target-guard.mjs";

const PROD = "aaaaaaaaaaaaaaaaaaaa", DEV = "bbbbbbbbbbbbbbbbbbbb";
const url = (r) => `https://${r}.supabase.co`;
const pooler = (r) => `postgresql://postgres.${r}:pw@aws-0-eu-central-1.pooler.supabase.com:6543/postgres`;
const direct = (r) => `postgresql://postgres:pw@db.${r}.supabase.co:5432/postgres`;
const base = (over = {}) => ({ supabaseUrl: url(DEV), dbUrl: pooler(DEV), confirm: DEV, onVercel: false,
  marker: { environment: "development", ref: DEV, preLaunch: false, status: "allowed:development" }, mode: "test", ...over });

test("project ids are read from both URL forms", () => {
  assert.equal(refFromSupabaseUrl(url(DEV)), DEV);
  assert.equal(refFromDbUrl(pooler(DEV)), DEV);
  assert.equal(refFromDbUrl(direct(DEV)), DEV);
  assert.equal(refFromSupabaseUrl("https://example.com"), null);
  assert.equal(refFromDbUrl("not a url"), null);
});
test("development with matching ids and confirmation is allowed", () => assert.equal(decide(base()).ok, true));
test("fails closed when the marker is missing or unreadable", () => assert.equal(decide(base({ marker: null })).ok, false));
test("refuses when URL and DB URL belong to different projects", () => assert.equal(decide(base({ dbUrl: pooler(PROD) })).ok, false));
test("refuses without or with a wrong typed confirmation", () => {
  assert.equal(decide(base({ confirm: undefined })).ok, false);
  assert.equal(decide(base({ confirm: PROD })).ok, false);
});
test("refuses when the marker names another project", () => assert.equal(decide(base({ marker: { environment: "development", ref: PROD, status: "allowed:development" } })).ok, false));
test("refuses on Vercel", () => assert.equal(decide(base({ onVercel: true })).ok, false));
test("refuses when the database says no", () => {
  for (const status of ["refused:production", "refused:production-not-authorized", "refused:production-has-data", "refused:unidentified", "refused:restore", undefined]) {
    assert.equal(decide(base({ marker: { environment: "production", ref: DEV, preLaunch: true, status } })).ok, false, String(status));
  }
});
test("production after launch is refused even if the database answered allowed", () =>
  assert.equal(decide(base({ marker: { environment: "production", ref: DEV, preLaunch: false, status: "allowed:preproduction-authorized" } })).ok, false));
test("empty production with explicit authorisation is allowed (final pre-production run)", () =>
  assert.equal(decide(base({ marker: { environment: "production", ref: DEV, preLaunch: true, status: "allowed:preproduction-authorized" } })).ok, true));
test("seeds are refused everywhere except development", () => {
  assert.equal(decide(base({ mode: "seed" })).ok, true);
  assert.equal(decide(base({ mode: "seed", marker: { environment: "production", ref: DEV, preLaunch: true, status: "allowed:preproduction-authorized" } })).ok, false);
  assert.equal(decide(base({ mode: "seed", marker: { environment: "restore", ref: DEV, status: "allowed:x" } })).ok, false);
});
test("unknown environments are refused", () => assert.equal(decide(base({ marker: { environment: "staging", ref: DEV, status: "allowed:x" } })).ok, false));
