// Unit tests for the deployment gate (node --test src/lib/supabase/access.test.mjs – Node loads
// the TypeScript module directly). Fictional project ids only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { supabaseAccess } from "./access.ts";

const PROD = "aaaaaaaaaaaaaaaaaaaa", DEV = "bbbbbbbbbbbbbbbbbbbb";
const url = (r) => `https://${r}.supabase.co`;

test("local machine may use the configured project", () => assert.equal(supabaseAccess({ supabaseUrl: url(PROD) }).allowed, true));
test("Vercel production may use the database", () => assert.equal(supabaseAccess({ supabaseUrl: url(PROD), vercel: "1", vercelEnv: "production" }).allowed, true));
test("the client demo never reaches the database", () => {
  assert.equal(supabaseAccess({ supabaseUrl: url(PROD), demo: "client-demo" }).allowed, false);
  assert.equal(supabaseAccess({ supabaseUrl: url(PROD), vercel: "1", vercelEnv: "production", demo: "client-demo" }).allowed, false);
});
test("a preview with production variables copied by mistake is blocked", () => {
  assert.equal(supabaseAccess({ supabaseUrl: url(PROD), vercel: "1", vercelEnv: "preview" }).allowed, false);
  assert.equal(supabaseAccess({ supabaseUrl: url(PROD), vercel: "1", vercelEnv: "preview", previewRef: PROD, productionRef: PROD }).allowed, false);
  assert.equal(supabaseAccess({ supabaseUrl: url(PROD), vercel: "1", vercelEnv: "preview", previewRef: DEV, productionRef: PROD }).allowed, false);
});
test("a preview pointed at a separate non-production project is allowed", () =>
  assert.equal(supabaseAccess({ supabaseUrl: url(DEV), vercel: "1", vercelEnv: "preview", previewRef: DEV, productionRef: PROD }).allowed, true));
test("a preview without the production id configured is blocked (fail closed)", () =>
  assert.equal(supabaseAccess({ supabaseUrl: url(DEV), vercel: "1", vercelEnv: "preview", previewRef: DEV }).allowed, false));
test("unknown Vercel environments are blocked", () => assert.equal(supabaseAccess({ supabaseUrl: url(PROD), vercel: "1" }).allowed, false));
test("non-Supabase URLs never count as a separate project", () =>
  assert.equal(supabaseAccess({ supabaseUrl: "https://evil.example", vercel: "1", vercelEnv: "preview", previewRef: DEV, productionRef: PROD }).allowed, false));
