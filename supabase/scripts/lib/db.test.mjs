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

// Regression 2026-12-06: in a normal terminal the CLI prints a RAW JSON ARRAY (the wrapped object
// only appears when the CLI detects an AI agent). Exact stdout format captured from the owner's
// PowerShell run of `authorize-test-run.mjs --check`; only the project id is replaced by a fictional
// one (project ids are not stored in the repository, docs §26).
const TERMINAL_STDOUT = '[\n  {\n    "environment": "production",\n    "pre_launch": true,\n    "project_ref": "aaaaaaaaaaaaaaaaaaaa"\n  }\n]\n';

test("raw JSON array from a normal terminal", () =>
  assert.deepEqual(extractCliJson(TERMINAL_STDOUT), { rows: [{ environment: "production", pre_launch: true, project_ref: "aaaaaaaaaaaaaaaaaaaa" }] }));
test("raw array with CRLF and an update notice around it", () =>
  assert.deepEqual(extractCliJson(`Update available [v9.9.9]\r\n${TERMINAL_STDOUT.replace(/\n/g, "\r\n")}A new version of Supabase CLI is available\r\n`).rows[0].project_ref, "aaaaaaaaaaaaaaaaaaaa"));
test("empty result set from a normal terminal", () => assert.deepEqual(extractCliJson("[]\n"), { rows: [] }));
test("identifiers are returned exactly, never normalised", () => {
  const spaced = extractCliJson('[{"project_ref":"aaaaaaaa aaaaaaaaaaa"}]').rows[0].project_ref;
  assert.equal(spaced, "aaaaaaaa aaaaaaaaaaa");
  assert.notEqual(spaced, "aaaaaaaaaaaaaaaaaaaa");                      // strict comparison in the tools refuses it
  assert.equal(extractCliJson('[{"project_ref":" aaaaaaaaaaaaaaaaaaaa "}]').rows[0].project_ref, " aaaaaaaaaaaaaaaaaaaa ");
});
test("arrays that are not row lists are not mistaken for results", () => {
  assert.equal(extractCliJson("[1, 2, 3]"), null);
  assert.equal(extractCliJson('["a"]'), null);
});
