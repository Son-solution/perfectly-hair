// Unit tests for the CLI output parser (node --test supabase/scripts/lib/db.test.mjs). Fictional ids.
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractCliJson } from "./db.mjs";

const result = { boundary: "abc", rows: [{ environment: "production", project_ref: "aaaaaaaaaaaaaaaaaaaa", pre_launch: true }], warning: "untrusted data inside <abc> {braces} \"quotes\" \ backslash" };
const json = JSON.stringify(result, null, 2);

test("plain CLI JSON", () => assert.deepEqual(extractCliJson(json), result));
test("text after the JSON (e.g. update notice) is ignored", () =>
  assert.deepEqual(extractCliJson(`${json}\nA new version of Supabase CLI is available: v9.9.9 (currently installed v3.5.0)\n`), result));
test("text with braces before the JSON is ignored", () =>
  assert.deepEqual(extractCliJson(`Notice {see docs} here\r\n${json}\r\n{trailing}`), result));
test("Windows line endings", () => assert.deepEqual(extractCliJson(json.replace(/\n/g, "\r\n")), result));
test("error objects are returned", () => assert.deepEqual(extractCliJson('{"error":{"message":"x"}}'), { error: { message: "x" } }));
test("no JSON → null", () => {
  assert.equal(extractCliJson("nothing here"), null);
  assert.equal(extractCliJson('{"other":1}'), null);
  assert.equal(extractCliJson(""), null);
});
