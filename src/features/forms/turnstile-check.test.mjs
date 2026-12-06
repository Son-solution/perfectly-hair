// Regression tests for SR1 (node --test src/features/forms/turnstile-check.test.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptTurnstile, expectedHosts, isTestSecret } from "./turnstile-check.ts";

const REAL_SECRET = "0x4" + "A".repeat(30);
const PROD = { siteUrl: "https://perfectly-hair.de", secret: REAL_SECRET, vercel: "1", vercelEnv: "production" };
const LOCAL = { siteUrl: "http://localhost:3000" };
const TEST_PASS = "1x0000000000000000000000000000000AA";
const ok = (data, cfg) => acceptTurnstile(data, cfg).ok;

test("production: success on the production host is accepted", () =>
  assert.equal(ok({ success: true, hostname: "perfectly-hair.de" }, PROD), true));
test("production: an unsuccessful token is refused", () =>
  assert.equal(ok({ success: false, hostname: "perfectly-hair.de" }, PROD), false));
test("production: missing or malformed responses are refused", () => {
  for (const data of [null, undefined, {}, { success: "true", hostname: "perfectly-hair.de" }, { success: 1, hostname: "perfectly-hair.de" }])
    assert.equal(ok(data, PROD), false);
});
test("production: a missing or non-string hostname is refused", () => {
  assert.equal(ok({ success: true }, PROD), false);
  assert.equal(ok({ success: true, hostname: "" }, PROD), false);
  assert.equal(ok({ success: true, hostname: ["perfectly-hair.de"] }, PROD), false);
});
test("production: a token solved on another host is refused", () => {
  for (const hostname of ["evil.example", "perfectly-hair.de.evil.example", "evilperfectly-hair.de", "www.perfectly-hair.de", "perfectly-hair.de.", "localhost", "example.com"])
    assert.equal(ok({ success: true, hostname }, PROD), false, hostname);
});
test("www is accepted only when configured explicitly", () =>
  assert.equal(ok({ success: true, hostname: "www.perfectly-hair.de" }, { ...PROD, allowedHostnames: "www.perfectly-hair.de" }), true));
test("hostname comparison is case-insensitive", () =>
  assert.equal(ok({ success: true, hostname: "Perfectly-Hair.DE" }, PROD), true));
test("without trusted configuration nothing is accepted (fail closed)", () => {
  assert.equal(ok({ success: true, hostname: "perfectly-hair.de" }, { secret: REAL_SECRET, vercel: "1", vercelEnv: "production" }), false);
  assert.equal(ok({ success: true, hostname: "perfectly-hair.de" }, { siteUrl: "not a url", secret: REAL_SECRET }), false);
});
test("Cloudflare test secrets are refused in production", () =>
  assert.equal(ok({ success: true, hostname: "perfectly-hair.de" }, { ...PROD, secret: TEST_PASS }), false));
test("Cloudflare test secrets are refused on Vercel previews and development deployments", () => {
  for (const vercelEnv of ["preview", "development"]) {
    assert.equal(ok({ success: true, hostname: "example.com" }, { ...LOCAL, secret: TEST_PASS, vercel: "1", vercelEnv }), false, vercelEnv);
    assert.equal(ok({ success: true, hostname: "example.com" }, { ...LOCAL, secret: TEST_PASS, vercelEnv }), false, vercelEnv);
  }
  assert.equal(ok({ success: true, hostname: "example.com" }, { ...LOCAL, secret: TEST_PASS, vercel: "1" }), false);
});
test("Cloudflare test secrets are refused when the site URL is a public host, even off Vercel", () => {
  assert.equal(ok({ success: true, hostname: "perfectly-hair.de" }, { siteUrl: "https://perfectly-hair.de", secret: TEST_PASS }), false);
  assert.equal(ok({ success: true, hostname: "example.com" }, { ...LOCAL, allowedHostnames: "www.perfectly-hair.de", secret: TEST_PASS }), false);
});
test("a preview with the real secret is refused because its hostname is not the production host", () =>
  assert.equal(ok({ success: true, hostname: "perfectly-hair-git-x-son-solution.vercel.app" }, { ...PROD, vercelEnv: "preview" }), false));
test("Cloudflare test secrets work locally with their generic test hostname", () => {
  assert.equal(ok({ success: true, hostname: "example.com" }, { ...LOCAL, secret: TEST_PASS }), true);
  assert.equal(ok({ success: false, hostname: "example.com" }, { ...LOCAL, secret: TEST_PASS }), false);
});
test("test-secret detection", () => {
  assert.equal(isTestSecret(TEST_PASS), true);
  assert.equal(isTestSecret("2x0000000000000000000000000000000AA"), true);
  assert.equal(isTestSecret("3x0000000000000000000000000000000AA"), true);
  assert.equal(isTestSecret(REAL_SECRET), false);
  assert.equal(isTestSecret(undefined), false);
});
test("host list accepts only well-formed hostnames", () => {
  assert.deepEqual(
    expectedHosts({ siteUrl: "https://perfectly-hair.de", allowedHostnames: " www.perfectly-hair.de , bad host ,<x>, .evil, a..b, -x.de, *.perfectly-hair.de, localhost" }),
    ["perfectly-hair.de", "www.perfectly-hair.de", "localhost"],
  );
  assert.deepEqual(expectedHosts({}), []);
});
