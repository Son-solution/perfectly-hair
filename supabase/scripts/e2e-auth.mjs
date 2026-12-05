#!/usr/bin/env node
/**
 * End-to-end test of authentication, authorization and account lifecycle (Phase 5B Step 4).
 * Runs against the REAL stack: Supabase Auth (GoTrue), PostgREST and the built Next.js app.
 *
 * Safety:
 *  - refuses to start if any auth user exists (no real data may be touched)
 *  - only addresses e2e-…@example.com; no e-mail is sent (invitation links via generateLink /
 *    the app's test-only link delivery)
 *  - ALWAYS cleans up in `finally` (auth users incl. sessions, identities, MFA factors,
 *    profiles, employees, invitations, rate-limit counters) and verifies the clean-up
 *  - credentials are read from the environment and never printed
 *
 * Prerequisites: `DASHBOARD_PREVIEW=local npm run build` (production build), then
 *   E2E_TEST_CLOCK=1 SUPABASE_CLI_BIN=<path to supabase.exe> \
 *     node --env-file=.env.local --import ./supabase/scripts/test-clock.mjs supabase/scripts/e2e-auth.mjs
 * The script starts `next start` on port 3000 (and an expiry probe on 3001) itself, with
 * AUTH_TEST_LINK_DELIVERY=1 and the same corrected TEST clock (supabase/scripts/test-clock.mjs).
 */
import { spawn, spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import ExcelJS from "exceljs";
import { safeNext } from "../../src/features/auth/redirect.ts";
import { assertTarget } from "./lib/target-guard.mjs";

if (!globalThis[Symbol.for("ph.e2e.testClock")]) throw new Error("ABORT: start with --import ./supabase/scripts/test-clock.mjs and E2E_TEST_CLOCK=1");
const CLOCK_URL = pathToFileURL(join(process.cwd(), "supabase/scripts/test-clock.mjs")).href;
const MARKERS = mkdtempSync(join(tmpdir(), "ph-e2e-clock-"));
process.env.E2E_TEST_CLOCK_MARKERS = MARKERS;
const APP = "http://localhost:3000";
const PROBE = "http://localhost:3001";
const ORIGIN = APP;
const UA_DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const UA_MOBILE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const SB_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const PUB = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const SECRET = process.env.SUPABASE_SECRET_KEY;
const DB_URL = process.env.SUPABASE_DB_URL;
const CLI = process.env.SUPABASE_CLI_BIN;
if (!SB_URL || !PUB || !SECRET || !DB_URL || !CLI) throw new Error("missing environment (see header)");

const RUN = Date.now().toString(36);
const mail = (k) => `e2e-${k}-${RUN}@example.com`;
const PW = { sa: `Sa!${RUN}-lange-Passphrase`, admin: `Ad!${RUN}-lange-Passphrase`, staff: `St!${RUN}-lange-Passphrase` };
const admin = createClient(SB_URL, SECRET, { auth: { persistSession: false, autoRefreshToken: false } });

/* ------------------------------------------------------------------ result log */
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "ok    " : "NOT OK"} ${name}${ok || !detail ? "" : `  → ${detail}`}`);
}
const section = (t) => console.log(`\n## ${t}`);

/* ------------------------------------------------------------------ SQL via Supabase CLI (masked) */
function sql(query) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, SUPABASE_YES: "1" };
    delete env.SUPABASE_DB_URL; delete env.SUPABASE_SECRET_KEY;
    const p = spawn(CLI, ["db", "query", "--yes", "-o", "json", query, `--remote=${DB_URL}`], { env });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => {
      const u = new URL(DB_URL);
      const mask = (s) => [DB_URL, u.password, decodeURIComponent(u.password), u.username, u.hostname].filter((x) => x && x.length > 3)
        .reduce((acc, x) => acc.split(x).join("***"), s);
      if (code !== 0) return reject(new Error(mask(err || out).slice(0, 400)));
      try { const j = JSON.parse(out.slice(out.indexOf("{"))); resolve(j.rows ?? j); } catch { resolve([]); }
    });
  });
}
async function sqlRetry(query, tries = 3) {
  for (let i = 1; ; i++) {
    try { return await sql(query); } catch (e) { if (i >= tries || !/connect/i.test(String(e))) throw e; }
  }
}

/* ------------------------------------------------------------------ cookie jar + HTTP */
class Jar {
  constructor() { this.c = new Map(); }
  store(res) {
    for (const line of res.headers.getSetCookie?.() ?? []) {
      const [pair, ...attrs] = line.split(";");
      const i = pair.indexOf("=");
      const name = pair.slice(0, i).trim(), value = pair.slice(i + 1).trim();
      const expired = attrs.some((a) => /^\s*max-age=0\s*$/i.test(a)) || value === "";
      if (expired) this.c.delete(name); else this.c.set(name, value);
    }
  }
  header() { return [...this.c].map(([k, v]) => `${k}=${v}`).join("; "); }
  clone() { const j = new Jar(); j.c = new Map(this.c); return j; }
  attrs = [];
  /** Decode the @supabase/ssr session cookie (possibly chunked). */
  session() {
    const names = [...this.c.keys()].filter((n) => /^sb-.*-auth-token(\.\d+)?$/.test(n)).sort();
    if (!names.length) return null;
    let raw = names.map((n) => this.c.get(n)).join("");
    raw = decodeURIComponent(raw);
    if (raw.startsWith("base64-")) raw = Buffer.from(raw.slice(7), "base64url").toString("utf8");
    try { return JSON.parse(raw); } catch { return null; }
  }
}
let lastSetCookie = [];
async function http(jar, method, path, { form, json, origin = ORIGIN, ua = UA_DESKTOP, base = APP } = {}) {
  const headers = { "user-agent": ua, cookie: jar.header() };
  if (origin) headers.origin = origin;
  let body;
  if (form) { body = new URLSearchParams(form).toString(); headers["content-type"] = "application/x-www-form-urlencoded"; }
  if (json) { body = JSON.stringify(json); headers["content-type"] = "application/json"; }
  const res = await fetch(base + path, { method, headers, body, redirect: "manual" });
  lastSetCookie = res.headers.getSetCookie?.() ?? [];
  jar.store(res);
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* html */ }
  // redirects: HTTP Location, or Next's streamed redirect (meta refresh / RSC marker)
  const meta = text.match(/http-equiv="refresh" content="\d+;\s*url=([^"]+)"/i) ?? text.match(/content="\d+;\s*url=([^"]+)"[^>]*http-equiv="refresh"/i);
  const rsc = text.match(/NEXT_REDIRECT;(?:replace|push);([^;"\\]+);/);
  const location = res.headers.get("location");
  const redirect = location ? new URL(location, APP).pathname + new URL(location, APP).search : meta ? decode(meta[1]) : rsc ? decode(rsc[1]) : null;
  return { status: res.status, redirect, text, data, cacheControl: res.headers.get("cache-control") ?? "", headers: res.headers };
}
/** multipart POST (public application form); xff = simulated client IP for the rate limiter */
async function postMultipart(path, fields, file, { xff = "203.0.113.10", origin = ORIGIN, base = APP } = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, String(v));
  if (file) fd.set("cv", new Blob([file.bytes], { type: file.type }), file.name);
  const headers = { "user-agent": UA_DESKTOP, "x-forwarded-for": xff };
  if (origin) headers.origin = origin;
  const res = await fetch(base + path, { method: "POST", headers, body: fd, redirect: "manual" });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, data, text };
}
const decode = (s) => s.replace(/&amp;/g, "&");
const get = (jar, path, o) => http(jar, "GET", path, { origin: null, ...o });
const post = (jar, path, o) => http(jar, "POST", path, o);

/* ------------------------------------------------------------------ REST with a real user token */
async function rest(token, path, init = {}) {
  const res = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: PUB, Authorization: `Bearer ${token}`, "Content-Type": "application/json", Prefer: "return=representation", ...(init.headers ?? {}) },
  });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}
async function refreshWorks(refreshToken) {
  const c = createClient(SB_URL, PUB, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await c.auth.refreshSession({ refresh_token: refreshToken });
  return !error && !!data.session;
}

/* ------------------------------------------------------------------ TOTP (RFC 6238) */
function base32(s) {
  const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of s.replace(/=+$/, "").toUpperCase()) { const v = a.indexOf(ch); if (v >= 0) bits += v.toString(2).padStart(5, "0"); }
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
const usedSteps = new Map();
async function totp(secret) {
  let step = Math.floor(Date.now() / 30000);
  if (usedSteps.get(secret) === step) { await new Promise((r) => setTimeout(r, (step + 1) * 30000 - Date.now() + 1500)); step++; }
  usedSteps.set(secret, step);
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", base32(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  return ((h.readUInt32BE(o) & 0x7fffffff) % 1e6).toString().padStart(6, "0");
}

/* ------------------------------------------------------------------ test clock checks */
/** Re-measure the Supabase server time (HTTPS) and compare with the test clock's anchor. */
async function assertClock(label, attempt = 1) {
  const flagged = globalThis[Symbol.for("ph.e2e.testClockUnreliable")];
  if (flagged) throw new Error(`clock synchronisation unreliable before "${label}": ${flagged} – aborting`);
  try {
    await clockCheckOnce(label);
  } catch (e) {
    if (attempt >= 2) throw e;
    console.error(`   (clock check before "${label}" inconclusive, retrying once)`);
    await new Promise((r) => setTimeout(r, 3000));
    await assertClock(label, attempt + 1);
  }
}
async function clockCheckOnce(label) {
  const anchor = Number(process.env.E2E_TEST_CLOCK_ANCHOR);
  const hr = () => Number(process.hrtime.bigint()) / 1e6;
  const iv = [];
  for (let i = 0; i < 5; i++) {
    const a = hr();
    try {
      const res = await fetch(`${SB_URL}/auth/v1/health`, { cache: "no-store" });
      const b = hr();
      const d = Date.parse(res.headers.get("date") ?? ""); // Date.parse is not affected by the clock
      if (Number.isFinite(d) && b - a <= 1500) iv.push([d - b, d + 1000 - a]);
    } catch { /* rejected sample */ }
    await new Promise((r) => setTimeout(r, 150 + i * 97));
  }
  const lo = Math.max(...iv.map((x) => x[0])), hi = Math.min(...iv.map((x) => x[1]));
  const ok = iv.length >= 3 && lo <= hi + 1000 && anchor >= lo - 2000 && anchor <= hi + 2000;
  if (!ok) throw new Error(`clock synchronisation unreliable before "${label}" (samples ${iv.length}) – aborting`);
}

/* ------------------------------------------------------------------ app servers (test clock) */
const servers = [];
const renderErrors = []; // Next.js render/prerender errors seen in server logs
const TURNSTILE_TEST_PASS = "1x0000000000000000000000000000000AA"; // Cloudflare's documented always-pass TEST secret
async function startApp(port, extraSkewMs = 0, extraEnv = { TURNSTILE_SECRET_KEY: TURNSTILE_TEST_PASS }) {
  const base = `http://localhost:${port}`;
  const child = spawn(process.execPath, ["--import", CLOCK_URL, "node_modules/next/dist/bin/next", "start", "-p", String(port)], {
    env: {
      ...process.env, // includes E2E_TEST_CLOCK=1, the verified anchor and the marker dir
      NODE_OPTIONS: `--import=${CLOCK_URL}`, // any child process inherits the test clock
      E2E_TEST_CLOCK_EXTRA_SKEW_MS: String(extraSkewMs),
      AUTH_TEST_LINK_DELIVERY: "1", DASHBOARD_PREVIEW: "local", PORT: String(port),
      TURNSTILE_SECRET_KEY: "", ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  servers.push(child);
  let exited = null;
  child.on("exit", (code) => { exited = code; });
  child.stderr.on("data", (d) => { const s = String(d).split(DB_URL).join("***"); if (/Route "[^"]+":|unstable value|prerender/i.test(s)) renderErrors.push(s.slice(0, 160)); if (/error|test-clock/i.test(s)) process.stderr.write(`[next:${port}] ${s.slice(0, 300)}`); });
  for (let i = 0; i < 90; i++) {
    if (exited !== null) throw new Error(`app on ${port} exited (${exited}) – test clock refused or unreliable`);
    try { const r = await fetch(`${base}/anmelden`, { redirect: "manual" }); if (r.status < 500) return child; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`app on ${port} did not start`);
}

function childPids(pid) {
  const r = spawnSync("powershell", ["-NoProfile", "-Command",
    `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" | ForEach-Object { "$($_.ProcessId)|$($_.Name)" }`], { encoding: "utf8" });
  return (r.stdout ?? "").split(/\r?\n/).filter(Boolean).map((l) => { const [p, n] = l.split("|"); return { pid: Number(p), name: n }; });
}
const markers = () => readdirSync(MARKERS).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(MARKERS, f), "utf8")));

/** Re-encode a session into the @supabase/ssr cookie format (single cookie). */
function setSession(jar, session) {
  const names = [...jar.c.keys()].filter((n) => /^sb-.*-auth-token(\.\d+)?$/.test(n));
  const base = names[0].replace(/\.\d+$/, "");
  for (const n of names) jar.c.delete(n);
  jar.c.set(base, `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`);
}
function tamper(jwt, patch) {
  const [h, p, s] = jwt.split(".");
  const payload = { ...JSON.parse(Buffer.from(p, "base64url").toString()), ...patch };
  return `${h}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${s}`;
}
function findInBuild(dir, needles, hits = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    const st = statSync(p);
    if (st.isDirectory()) { if (e !== "cache") findInBuild(p, needles, hits); }
    else if (/\.(js|mjs|cjs|json|html|rsc)$/.test(e) && st.size < 20_000_000) {
      const t = readFileSync(p, "utf8");
      for (const n of needles) if (t.includes(n)) hits.push(`${p}: ${n}`);
    }
  }
  return hits;
}

/* ------------------------------------------------------------------ flows */
async function acceptInvite(tokenHash, password, label) {
  const jar = new Jar();
  const c = await get(jar, `/auth/confirm?token_hash=${encodeURIComponent(tokenHash)}&type=invite`);
  check(`${label}: invitation link opens the password page`, c.status === 303 && c.redirect?.startsWith("/anmelden/passwort"), `${c.status} ${c.redirect}`);
  check(`${label}: session cookie is HttpOnly + SameSite=Lax`, lastSetCookie.some((l) => /^sb-.*auth-token/.test(l) && /httponly/i.test(l) && /samesite=lax/i.test(l)), lastSetCookie.map((l) => l.split(";").slice(1).join(";")).join(" | "));
  const reuse = await get(new Jar(), `/auth/confirm?token_hash=${encodeURIComponent(tokenHash)}&type=invite`);
  check(`${label}: invitation link is single-use`, reuse.redirect === "/anmelden?fehler=link", reuse.redirect);
  const weak = await post(jar, "/anmelden/passwort/speichern", { form: { passwort: "kurz", wiederholung: "kurz" } });
  check(`${label}: too-short password rejected`, weak.redirect?.includes("fehler=laenge"), weak.redirect);
  const ok = await post(jar, "/anmelden/passwort/speichern", { form: { passwort: password, wiederholung: password } });
  return { jar, next: ok.redirect };
}

async function enrollMfa(jar, label) {
  const start = await post(jar, "/anmelden/mfa/einrichten", { json: {} });
  check(`${label}: MFA enrolment returns QR + secret`, start.status === 200 && start.data?.qr?.startsWith("data:image/svg") && start.data?.secret, `${start.status} ${start.data?.message ?? ""}`);
  const wrong = await post(jar, "/anmelden/mfa/pruefen", { json: { factorId: start.data.factorId, code: "000000", weiter: "/admin" } });
  check(`${label}: wrong TOTP code rejected`, wrong.status === 400, String(wrong.status));
  const ok = await post(jar, "/anmelden/mfa/pruefen", { json: { factorId: start.data.factorId, code: await totp(start.data.secret), weiter: "/admin" } });
  check(`${label}: correct TOTP code upgrades the session`, ok.status === 200 && ok.data?.ok && jar.session()?.access_token && JSON.parse(Buffer.from(jar.session().access_token.split(".")[1], "base64url")).aal === "aal2", `${ok.status} ${ok.data?.message ?? ""}`);
  return start.data;
}

async function login(email, password, { weiter = "", ua } = {}) {
  const jar = new Jar();
  const r = await post(jar, "/anmelden/login", { form: { email, passwort: password, weiter }, ua });
  return { jar, r };
}

const ids = {};
const runInfo = { startedAt: null, bookingMode: null, bookingPrivacy: null, recruitment: null, orphanCvAtStart: 0 };
let sweepJar = null; // super admin session for the storage clean-up of Step 7 (authorised path, no secret key)
let guard = null; // production guard (Step 12.1): without it neither the test nor its clean-up touches the database
async function main() {
  section("Production guard");
  guard = await assertTarget({ tool: "e2e", mode: "test", sql });
  check("target database identified and released for destructive tests (marker, project ids, confirmation)", guard.ok, guard.status);
  section("Pre-flight");
  const { data: users } = await admin.auth.admin.listUsers({ perPage: 10 });
  if ((users?.users ?? []).length) throw new Error("ABORT: auth users exist – this test only runs on an empty database");
  check("database has no auth users before the test", true);
  const pre = await sqlRetry(`select (select count(*) from public.customers)::int c, (select count(*) from public.appointments)::int a,
    (select count(*) from public.job_applications)::int ja, (select count(*) from public.job_vacancies)::int jv,
    (select count(*) from storage.objects where bucket_id = 'applications')::int cv,
    (select count(*) from public.attendance_sessions)::int att,
    (select count(*) from public.payroll_records)::int pay,
    (select count(*) from public.notifications)::int notes, (select count(*) from public.conversations)::int convs,
    (select count(*) from public.site_content)::int cms, (select count(*) from public.media_assets)::int media, (select count(*) from public.privacy_notice_versions)::int pnv,
    (select count(*) from public.locations)::int locs, (select id::text from public.locations where is_default) defloc,
    (select row_to_json(r)::text from (select dual_approval_required, single_admin_mode, single_admin_reason, hourly_pay_credited from public.payroll_settings) r) ps,
    (select mode::text from public.booking_settings limit 1) mode, (select privacy_notice_version from public.booking_settings limit 1) bpriv,
    (select row_to_json(r)::text from (select unsolicited_enabled, privacy_notice_version, retention_months, keep_on_file_months from public.recruitment_settings) r) rs,
    now()::text started`);
  if (pre[0]?.c !== 0 || pre[0]?.a !== 0) throw new Error("ABORT: customers or appointments exist – this test only runs on an empty database");
  if (pre[0]?.cms !== 0 || pre[0]?.media !== 0 || pre[0]?.pnv !== 0 || pre[0]?.locs !== 1) throw new Error("ABORT: website content, media, privacy versions or extra locations exist – this test only runs on an empty database");
  runInfo.defaultLocation = pre[0].defloc;
  if (pre[0]?.ja !== 0 || pre[0]?.jv !== 0 || pre[0]?.att !== 0 || pre[0]?.pay !== 0 || pre[0]?.notes !== 0 || pre[0]?.convs !== 0) throw new Error("ABORT: applications, vacancies, attendance, payroll, notifications or conversations exist – this test only runs on an empty database");
  // CV files without any application can only be leftovers of an interrupted earlier test run;
  // they are removed by this run through the authorised clean-up (admin session + storage policy).
  runInfo.orphanCvAtStart = pre[0]?.cv ?? 0;
  if (runInfo.orphanCvAtStart) console.log(`note: ${runInfo.orphanCvAtStart} orphaned CV file(s) from an interrupted earlier run – removed by this run's authorised clean-up`);
  runInfo.startedAt = pre[0].started; runInfo.bookingMode = pre[0].mode; runInfo.bookingPrivacy = pre[0].bpriv ?? null; runInfo.recruitment = JSON.parse(pre[0].rs); runInfo.payroll = JSON.parse(pre[0].ps);
  check("database has no customers, appointments, applications, vacancies or CV files before the test", true);
  for (const [value, expect] of [["/admin", "/admin"], ["/staff/leave?x=1", "/staff/leave?x=1"], ["https://evil.example", "F"], ["//evil.example", "F"], ["/\\evil.example", "F"], ["/%2F%2Fevil.example", "F"], ["/anmelden", "F"], ["javascript:alert(1)", "F"], ["/admin/../../evil", "/evil".startsWith("/admin") ? "x" : "F"]]) {
    check(`safeNext(${JSON.stringify(value)}) is safe`, safeNext(value, "F") === expect, safeNext(value, "F"));
  }
  section("Test clock (corrected, test processes only)");
  const own = globalThis[Symbol.for("ph.e2e.testClockInfo")];
  console.log(`   system clock offset vs Supabase server: ${Math.round(own.systemClockOffsetMs / 1000)} s, uncertainty ±${own.uncertaintyMs} ms`);
  check("test clock measured from the Supabase server over HTTPS with bounded uncertainty", own?.source === "measured" && own.uncertaintyMs <= 750, JSON.stringify(own));
  await assertClock("start");
  check("test clock re-verified against the server (no drift)", true);
  const buildHits = existsSync(".next") ? findInBuild(".next", ["test-clock", "E2E_TEST_CLOCK", "ph.e2e.testClock"]) : ["no .next build"];
  check("test clock is not contained in the production build output", buildHits.length === 0, buildHits.slice(0, 3).join("; "));
  const app = await startApp(3000);
  const appMarkers = markers().filter((m) => m.pid === app.pid);
  check("Next.js server process runs with the test clock (inherited anchor, re-verified)", appMarkers.some((m) => m.isMainThread && m.source === "inherited"), JSON.stringify(appMarkers));
  const kids = [...childPids(app.pid), ...childPids(app.pid).flatMap((k) => childPids(k.pid))].filter((k) => /node/i.test(k.name));
  const uncovered = kids.filter((k) => !markers().some((m) => m.pid === k.pid));
  check(`every Node child process of the server has the test clock (${kids.length} found)`, uncovered.length === 0, JSON.stringify(uncovered));
  const threads = markers().filter((m) => m.pid === app.pid && !m.isMainThread);
  console.log(`   worker threads with test clock in the server: ${threads.length} (workers are hooked to load it)`);

  await assertClock("access control");
  const anon = await get(new Jar(), "/admin");
  check("signed-out /admin redirects to the login page", anon.status === 307 && anon.redirect === "/anmelden?weiter=%2Fadmin", `${anon.status} ${anon.redirect}`);
  const loginPage = await get(new Jar(), "/anmelden", { ua: UA_MOBILE });
  check("login page renders (mobile UA) with viewport meta and no caching", loginPage.status === 200 && /name="viewport"/.test(loginPage.text) && /no-store/.test(loginPage.cacheControl), `${loginPage.status} ${loginPage.cacheControl}`);
  check("login page is noindex", /noindex/.test(loginPage.text));

  section("Bootstrap of the first super admin (documented procedure, test account)");
  await assertClock("Bootstrap of the first super admin (documented procedure, test account)");
  await sqlRetry(`with e as (insert into public.employees (first_name, last_name, email) values ('E2E', 'Inhaber', '${mail("sa")}') returning id)
                  insert into public.account_invitations (email, role, employee_id) select '${mail("sa")}', 'super_admin', id from e`);
  const { data: saLink, error: saErr } = await admin.auth.admin.generateLink({ type: "invite", email: mail("sa") });
  check("bootstrap invitation link generated (no e-mail sent)", !saErr && saLink?.properties?.hashed_token, saErr?.message);
  ids.sa = saLink.user.id;
  const linked = await sqlRetry(`select role::text from public.profiles where id = '${ids.sa}'`);
  check("database trigger linked the super-admin profile", linked[0]?.role === "super_admin", JSON.stringify(linked));
  const sa = await acceptInvite(saLink.properties.hashed_token, PW.sa, "super admin");
  check("super admin: after password → MFA required", sa.next?.startsWith("/anmelden/mfa"), sa.next);
  const beforeMfa = await get(sa.jar, "/admin");
  check("super admin without MFA cannot open /admin (redirect to MFA)", beforeMfa.redirect?.startsWith("/anmelden/mfa"), `${beforeMfa.status} ${beforeMfa.redirect}`);
  const saAal1 = sa.jar.session()?.access_token;
  const r0 = await rest(saAal1, "employees?select=id");
  check("REST: super admin token without MFA sees only own employee row", Array.isArray(r0.body) && r0.body.length === 1, JSON.stringify(r0.body).slice(0, 120));
  const saMfa = await enrollMfa(sa.jar, "super admin");
  const dash = await get(sa.jar, "/admin");
  check("super admin with MFA opens /admin", dash.status === 200 && !dash.redirect && dash.text.includes("E2E Inhaber"), `${dash.status} ${dash.redirect}`);
  check("dashboard response is not cacheable", /no-store/.test(dash.cacheControl), dash.cacheControl);

  section("Expired, forged and unauthorized tokens are still rejected");
  await assertClock("token checks");
  const saSession = sa.jar.session();
  // same valid access token, but a refresh token that cannot be used → no silent renewal
  const noRefresh = sa.jar.clone();
  setSession(noRefresh, { ...saSession, refresh_token: "ungueltig-e2e" });
  const control = await get(noRefresh, "/admin");
  check("control: valid unexpired token opens /admin (test clock = real time)", control.status === 200 && !control.redirect, `${control.status} ${control.redirect}`);
  const probe = await startApp(3001, 2 * 3600 * 1000);
  check("expiry probe server runs with test clock +2 h (simulates the token being expired)", markers().some((m) => m.pid === probe.pid && m.extraSkewMs === 7200000));
  const expired = await get(noRefresh, "/admin", { base: PROBE });
  check("EXPIRED token is rejected by the app (redirect to login)", expired.redirect?.startsWith("/anmelden"), `${expired.status} ${expired.redirect}`);
  probe.kill();
  const forgedAal = tamper(saAal1, { aal: "aal2" });
  const r1 = await rest(forgedAal, "employees?select=id");
  check("REST: token with forged aal2 claim is rejected (signature)", r1.status === 401, `${r1.status} ${JSON.stringify(r1.body).slice(0, 100)}`);
  const forgedRole = tamper(saSession.access_token, { role: "service_role" });
  const r2 = await rest(forgedRole, "employees?select=id");
  check("REST: token with forged service_role claim is rejected", r2.status === 401, String(r2.status));
  const forgedJar = sa.jar.clone();
  setSession(forgedJar, { ...saSession, access_token: tamper(saSession.access_token, { sub: ids.sa, exp: Math.floor(Date.now() / 1000) + 86400 }), refresh_token: "ungueltig-e2e" });
  const r3 = await get(forgedJar, "/admin");
  check("app: tampered session cookie is rejected (redirect to login)", r3.redirect?.startsWith("/anmelden"), `${r3.status} ${r3.redirect}`);
  const r4 = await post(new Jar(), "/api/konten/sperren", { json: { userId: ids.sa, reason: "ohne Anmeldung" } });
  check("app: account API without session → 401", r4.status === 401, String(r4.status));
  const r5 = await rest(PUB, "employees?select=id");
  check("REST: publishable key without user token reads no employees", r5.status === 401 || (Array.isArray(r5.body) && r5.body.length === 0), String(r5.status));

  section("Invitations through the app (super admin)");
  await assertClock("invitations");
  const inv0 = await post(sa.jar, "/api/konten/einladen", { json: { email: mail("staff"), role: "staff", firstName: "E2E", lastName: "Mitarbeiter" }, origin: null });
  check("invite without Origin header is refused (CSRF)", inv0.status === 403, String(inv0.status));
  const inv1 = await post(sa.jar, "/api/konten/einladen", { json: { email: mail("staff"), role: "staff", firstName: "E2E", lastName: "Mitarbeiter" }, origin: "https://evil.example" });
  check("invite from a foreign Origin is refused (CSRF)", inv1.status === 403, String(inv1.status));
  const invStaff = await post(sa.jar, "/api/konten/einladen", { json: { email: mail("staff"), role: "staff", firstName: "E2E", lastName: "Mitarbeiter" } });
  check("super admin invites a staff member", invStaff.status === 201 && invStaff.data?.testLink?.token_hash, `${invStaff.status} ${invStaff.data?.message ?? ""}`);
  ids.staff = invStaff.data.userId;
  const dup = await post(sa.jar, "/api/konten/einladen", { json: { email: mail("staff"), role: "staff", firstName: "E2E", lastName: "Doppelt" } });
  check("duplicate invitation is refused", dup.status === 409, `${dup.status} ${dup.data?.message ?? ""}`);
  const invAdmin = await post(sa.jar, "/api/konten/einladen", { json: { email: mail("admin"), role: "admin", firstName: "E2E", lastName: "Leitung" } });
  check("super admin invites an admin", invAdmin.status === 201, `${invAdmin.status} ${invAdmin.data?.message ?? ""}`);
  ids.admin = invAdmin.data.userId;

  section("Staff account");
  await assertClock("Staff account");
  const st = await acceptInvite(invStaff.data.testLink.token_hash, PW.staff, "staff");
  check("staff: after password → own area /staff (no MFA required)", st.next === "/staff", st.next);
  const stDash = await get(st.jar, "/staff");
  check("staff opens /staff", stDash.status === 200 && !stDash.redirect, `${stDash.status} ${stDash.redirect}`);
  const stAdmin = await get(st.jar, "/admin");
  check("staff cannot open /admin (sent to /staff)", stAdmin.redirect === "/staff", `${stAdmin.status} ${stAdmin.redirect}`);
  const stTok = st.jar.session().access_token;
  const e1 = await rest(stTok, "employees?select=id");
  check("REST: staff sees only their own employee row", e1.body?.length === 1, JSON.stringify(e1.body).slice(0, 120));
  const p1 = await rest(stTok, "profiles?select=id");
  check("REST: staff sees only their own profile", p1.body?.length === 1, JSON.stringify(p1.body).slice(0, 120));
  const esc = await rest(stTok, `profiles?id=eq.${ids.staff}`, { method: "PATCH", body: JSON.stringify({ role: "admin" }) });
  check("REST: staff self-promotion changes nothing", Array.isArray(esc.body) && esc.body.length === 0, `${esc.status} ${JSON.stringify(esc.body).slice(0, 120)}`);
  const hist = await rest(stTok, "service_price_history?select=id");
  check("REST: staff cannot read price history", Array.isArray(hist.body) && hist.body.length === 0, JSON.stringify(hist.body).slice(0, 80));
  const auditTry = await rest(stTok, "rpc/audit_account_event", { method: "POST", body: JSON.stringify({ p_action: "invite_sent", p_target: ids.sa }) });
  check("REST: staff cannot forge admin audit events", auditTry.status >= 400, String(auditTry.status));
  const stInvite = await post(st.jar, "/api/konten/einladen", { json: { email: mail("x"), role: "staff", firstName: "X", lastName: "Y" } });
  check("staff cannot invite (403)", stInvite.status === 403, String(stInvite.status));

  section("Admin account");
  await assertClock("Admin account");
  const ad = await acceptInvite(invAdmin.data.testLink.token_hash, PW.admin, "admin");
  check("admin: after password → MFA required", ad.next?.startsWith("/anmelden/mfa"), ad.next);
  const adMfa = await enrollMfa(ad.jar, "admin");
  const adTok = ad.jar.session().access_token;
  const e2 = await rest(adTok, "employees?select=id");
  check("REST: admin with MFA sees all employees", e2.body?.length === 3, JSON.stringify(e2.body).slice(0, 120));
  const feed = await rest(adTok, "rpc/admin_audit_feed", { method: "POST", body: "{}" });
  check("REST: admin with MFA can read the audit feed", Array.isArray(feed.body) && feed.body.length > 0, String(feed.status));
  const adInvAdmin = await post(ad.jar, "/api/konten/einladen", { json: { email: mail("admin2"), role: "admin", firstName: "X", lastName: "Y" } });
  check("admin cannot invite another admin (roles.manage)", adInvAdmin.status === 403, `${adInvAdmin.status} ${adInvAdmin.data?.message ?? ""}`);
  const adSuspendSa = await post(ad.jar, "/api/konten/sperren", { json: { userId: ids.sa, reason: "Test Übergriff" } });
  check("admin cannot suspend the super admin", adSuspendSa.status === 403, `${adSuspendSa.status} ${adSuspendSa.data?.message ?? ""}`);
  const adSelf = await post(ad.jar, "/api/konten/sperren", { json: { userId: ids.admin, reason: "Selbst" } });
  check("admin cannot suspend themselves", adSelf.status === 400, String(adSelf.status));
  const adReset = await post(ad.jar, "/api/konten/mfa-zuruecksetzen", { json: { userId: ids.staff } });
  check("admin cannot reset MFA (super admin only)", adReset.status === 403, String(adReset.status));

  section("Sign-in, generic errors, open redirects, rate limit");
  await assertClock("Sign-in, generic errors, open redirects, rate limit");
  const wrong = await login(mail("staff"), "Falsches-Passwort-123");
  const unknown = await login(mail("niemand"), "Falsches-Passwort-123");
  check("wrong password → generic error", wrong.r.redirect === "/anmelden?fehler=anmeldung", wrong.r.redirect);
  check("unknown e-mail → identical generic error (no enumeration)", unknown.r.redirect === wrong.r.redirect, unknown.r.redirect);
  const stLogin = await login(mail("staff"), PW.staff, { ua: UA_MOBILE });
  check("staff signs in (mobile UA) → /staff", stLogin.r.redirect === "/staff", stLogin.r.redirect);
  const evil = await login(mail("staff"), PW.staff, { weiter: "https://evil.example/phish" });
  check("external ?weiter target is ignored", evil.r.redirect === "/staff", evil.r.redirect);
  const evil2 = await login(mail("staff"), PW.staff, { weiter: "//evil.example" });
  check("protocol-relative ?weiter target is ignored", evil2.r.redirect === "/staff", evil2.r.redirect);
  const adLogin = await login(mail("admin"), PW.admin, { weiter: "/admin/settings" });
  check("admin signs in → MFA step keeps the safe target", adLogin.r.redirect === "/anmelden/mfa?weiter=%2Fadmin%2Fsettings", adLogin.r.redirect);
  const e3 = await rest(adLogin.jar.session().access_token, "employees?select=id");
  check("REST: admin token before MFA sees only own row", e3.body?.length === 1, JSON.stringify(e3.body).slice(0, 80));
  const adPage = await get(adLogin.jar, "/anmelden/mfa?weiter=%2Fadmin%2Fsettings");
  check("MFA page shows the code form (factor exists)", adPage.status === 200 && adPage.text.includes("6-stelliger Code"), String(adPage.status));
  const v = await post(adLogin.jar, "/anmelden/mfa/pruefen", { json: { factorId: adMfa.factorId, code: await totp(adMfa.secret), weiter: "/admin/settings" } });
  check("admin MFA challenge → back to the requested page", v.status === 200 && v.data?.next === "/admin/settings", `${v.status} ${JSON.stringify(v.data)}`);
  const loginLoop = await get(stLogin.jar, "/anmelden");
  check("signed-in staff opening /anmelden goes to /staff (no loop)", loginLoop.redirect === "/staff", `${loginLoop.status} ${loginLoop.redirect}`);
  let limited = null;
  for (let i = 0; i < 11; i++) limited = await login(mail("ratelimit"), "Falsch-Falsch-123");
  check("11th sign-in attempt for one e-mail is rate limited", limited.r.redirect === "/anmelden?fehler=gesperrt", limited.r.redirect);

  section("Logout");
  await assertClock("Logout");
  const outJar = stLogin.jar.clone();
  const refreshBefore = outJar.session().refresh_token;
  const out = await post(stLogin.jar, "/abmelden", { form: {} });
  check("logout → login page with notice, cookies cleared", out.redirect === "/anmelden?hinweis=abgemeldet" && !stLogin.jar.session(), out.redirect);
  check("logout revoked the refresh token", !(await refreshWorks(refreshBefore)));

  section("Suspension with previously issued tokens");
  await assertClock("Suspension with previously issued tokens");
  const victim = st.jar.clone();
  const victimTok = victim.session().access_token, victimRefresh = victim.session().refresh_token;
  const sus = await post(sa.jar, "/api/konten/sperren", { json: { userId: ids.staff, reason: "E2E Sperrtest" } });
  check("super admin suspends the staff account", sus.status === 200 && sus.data?.ok && !sus.data?.warning, `${sus.status} ${JSON.stringify(sus.data)}`);
  const e4 = await rest(victimTok, "employees?select=id");
  check("REST: old access token of the suspended account reads nothing", Array.isArray(e4.body) && e4.body.length === 0, JSON.stringify(e4.body).slice(0, 80));
  const ma = await rest(victimTok, "rpc/my_access", { method: "POST", body: "{}" });
  check("REST: old token → my_access is null", ma.body === null, JSON.stringify(ma.body));
  check("refresh token of the suspended account no longer works", !(await refreshWorks(victimRefresh)));
  const susDash = await get(victim, "/staff");
  // proxy (session gone → /anmelden?weiter=…) or layout (no access → /anmelden?hinweis=kein-zugang)
  check("suspended account with old cookies cannot open /staff", susDash.redirect?.startsWith("/anmelden"), `${susDash.status} ${susDash.redirect}`);
  const susLogin = await get(victim, "/anmelden?hinweis=kein-zugang");
  check("…and the login page shows 'kein Zugang' without redirect loop", susLogin.status === 200 && !susLogin.redirect && susLogin.text.includes("kein Zugang"), `${susLogin.status} ${susLogin.redirect}`);
  const susTry = await login(mail("staff"), PW.staff);
  check("suspended account cannot sign in (generic error)", susTry.r.redirect === "/anmelden?fehler=anmeldung", susTry.r.redirect);
  const re = await post(sa.jar, "/api/konten/entsperren", { json: { userId: ids.staff } });
  check("super admin reactivates the account", re.status === 200 && !re.data?.warning, `${re.status} ${JSON.stringify(re.data)}`);
  const back = await login(mail("staff"), PW.staff);
  check("reactivated account signs in again", back.r.redirect === "/staff", back.r.redirect);

  section("MFA reset and invitation withdrawal (super admin)");
  await assertClock("MFA reset and invitation withdrawal (super admin)");
  const adRefresh = ad.jar.session().refresh_token;
  const reset = await post(sa.jar, "/api/konten/mfa-zuruecksetzen", { json: { userId: ids.admin } });
  check("super admin resets the admin's MFA", reset.status === 200, `${reset.status} ${JSON.stringify(reset.data)}`);
  const { data: fac } = await admin.auth.admin.mfa.listFactors({ userId: ids.admin });
  check("admin has no MFA factor afterwards", (fac?.factors ?? []).length === 0, String(fac?.factors?.length));
  check("admin's sessions were revoked by the reset", !(await refreshWorks(adRefresh)));
  const adAfter = await login(mail("admin"), PW.admin);
  const enrollPage = await get(adAfter.jar, "/anmelden/mfa");
  check("admin must enrol MFA again after the reset", enrollPage.text.includes("Einrichtung starten"), String(enrollPage.status));
  const inv2 = await post(sa.jar, "/api/konten/einladen", { json: { email: mail("staff2"), role: "staff", firstName: "E2E", lastName: "Zurueck" } });
  ids.staff2 = inv2.data?.userId;
  const wd = await post(sa.jar, "/api/konten/einladung-zurueckziehen", { json: { userId: ids.staff2 } });
  const { data: gone } = await admin.auth.admin.getUserById(ids.staff2);
  check("unused invitation can be withdrawn (auth user removed)", wd.status === 200 && !gone?.user, `${wd.status} ${JSON.stringify(wd.data)}`);
  const wd2 = await post(sa.jar, "/api/konten/einladung-zurueckziehen", { json: { userId: ids.staff } });
  check("an accepted invitation cannot be withdrawn (suspend instead)", wd2.status === 409, String(wd2.status));
  section("Step 5: employees, schedules, leave, documents (real dashboard data)");
  await assertClock("step 5");
  const P = (a) => `/api/personal/${a}`;
  const staffEmp = invStaff.data.employeeId;
  const st5 = back.jar; // staff session after reactivation
  const c1 = await post(st5, P("mitarbeiter-anlegen"), { json: { firstName: "X", lastName: "Y" } });
  check("staff cannot create employees (403)", c1.status === 403, String(c1.status));
  const c2 = await post(sa.jar, P("mitarbeiter-anlegen"), { json: { firstName: "E2E", lastName: "OhneZugang", email: mail("noacc"), employmentType: "minijob", contractHoursWeek: 10 } });
  check("super admin creates an employee record without account", c2.status === 200 && c2.data?.id, `${c2.status} ${c2.data?.message ?? ""}`);
  const badType = await post(sa.jar, P("mitarbeiter-speichern"), { json: { id: c2.data?.id, firstName: "E2E", lastName: "OhneZugang", employmentType: "erfunden" } });
  check("unknown employment type rejected with a German message", badType.status === 400 && /nicht \(mehr\) gültig/.test(badType.data?.message ?? ""), `${badType.status} ${badType.data?.message}`);
  const shifts = [2, 3, 4, 5].map((weekday) => ({ weekday, starts: "09:00", ends: "17:00", breakMinutes: 30 })).concat([{ weekday: 6, starts: "09:00", ends: "14:00", breakMinutes: 0 }]);
  const sched = await post(sa.jar, P("dienstplan"), { json: { id: staffEmp, validFrom: "2027-01-04", shifts, note: "E2E Plan" } });
  check("super admin sets a weekly schedule", sched.status === 200, `${sched.status} ${sched.data?.message ?? ""}`);
  const badShift = await post(sa.jar, P("dienstplan"), { json: { id: staffEmp, validFrom: "2027-02-01", shifts: [{ weekday: 2, starts: "09:00", ends: "13:00", breakMinutes: 0 }, { weekday: 2, starts: "12:00", ends: "15:00", breakMinutes: 0 }] } });
  check("overlapping shifts rejected with a German message", badShift.status === 409 && /überschneiden/.test(badShift.data?.message ?? ""), `${badShift.status} ${badShift.data?.message}`);
  const noEnt = await post(st5, P("beantragen"), { json: { type: "urlaub", from: "2027-01-12", to: "2027-01-15", dayPart: "ganztags" } });
  check("vacation without entitlement is refused (no statutory default)", noEnt.status === 409 && /Urlaubsanspruch/.test(noEnt.data?.message ?? ""), `${noEnt.status} ${noEnt.data?.message}`);
  const ent = await post(sa.jar, P("anspruch"), { json: { id: staffEmp, year: 2027, baseDays: 10, carriedOverDays: 0 } });
  check("super admin sets the 2027 entitlement (test value)", ent.status === 200, `${ent.status} ${ent.data?.message ?? ""}`);
  const req1 = await post(st5, P("beantragen"), { json: { type: "urlaub", from: "2027-01-12", to: "2027-01-15", dayPart: "ganztags", note: "E2E" } });
  check("staff requests vacation through the app", req1.status === 200 && req1.data?.id, `${req1.status} ${req1.data?.message ?? ""}`);
  const ownReq = await rest(st5.session().access_token, "leave_requests?select=days,status");
  check("REST: staff sees the request with server-calculated working days (4)", ownReq.body?.length === 1 && Number(ownReq.body[0].days) === 4, JSON.stringify(ownReq.body));
  const dupReq = await post(st5, P("beantragen"), { json: { type: "urlaub", from: "2027-01-14", to: "2027-01-14", dayPart: "ganztags" } });
  check("overlapping request refused", dupReq.status === 409 && /Zeitraum/.test(dupReq.data?.message ?? ""), `${dupReq.status} ${dupReq.data?.message}`);
  const tooMuch = await post(st5, P("beantragen"), { json: { type: "urlaub", from: "2027-02-01", to: "2027-03-31", dayPart: "ganztags" } });
  check("request above the balance refused", tooMuch.status === 409 && /reicht nicht/.test(tooMuch.data?.message ?? ""), `${tooMuch.status} ${tooMuch.data?.message}`);
  const stDecide = await post(st5, P("entscheiden"), { json: { requestId: req1.data.id, approve: true } });
  check("staff cannot approve (403)", stDecide.status === 403, String(stDecide.status));
  const approve = await post(sa.jar, P("entscheiden"), { json: { requestId: req1.data.id, approve: true } });
  check("super admin approves the request", approve.status === 200, `${approve.status} ${approve.data?.message ?? ""}`);
  const stCancel = await post(st5, P("stornieren"), { json: { requestId: req1.data.id } });
  check("staff cannot cancel an approved request", stCancel.status === 409, `${stCancel.status} ${stCancel.data?.message}`);
  const sickNote = await post(sa.jar, P("abwesenheit-erfassen"), { json: { id: staffEmp, type: "krank", from: "2027-02-09", to: "2027-02-09", dayPart: "ganztags", note: "Grippe" } });
  check("no diagnosis can be stored with sick leave", sickNote.status === 400, `${sickNote.status} ${sickNote.data?.message}`);
  const sick = await post(sa.jar, P("abwesenheit-erfassen"), { json: { id: staffEmp, type: "krank", from: "2027-02-09", to: "2027-02-10", dayPart: "ganztags", certificate: true } });
  check("super admin records a sick absence (no details)", sick.status === 200, `${sick.status} ${sick.data?.message ?? ""}`);
  const note = await post(sa.jar, P("notiz"), { json: { id: staffEmp, text: "E2E interne Notiz" } });
  check("super admin writes an internal note", note.status === 200, String(note.status));
  const stTok5 = st5.session().access_token;
  const n1 = await rest(stTok5, "employee_notes?select=id");
  check("REST: staff never see internal notes about themselves", Array.isArray(n1.body) && n1.body.length === 0, JSON.stringify(n1.body).slice(0, 80));
  const h1 = await rest(stTok5, "employment_history?select=employee_id");
  check("REST: staff see only their own employment history", Array.isArray(h1.body) && h1.body.length > 0 && h1.body.every((r) => r.employee_id === staffEmp), JSON.stringify(h1.body).slice(0, 120));
  const e5 = await rest(stTok5, "employees?select=id");
  check("REST: staff still see only their own employee row", e5.body?.length === 1, JSON.stringify(e5.body).slice(0, 80));
  const w1 = await rest(stTok5, "work_schedules?select=employee_id");
  check("REST: staff see only their own schedules", Array.isArray(w1.body) && w1.body.every((r) => r.employee_id === staffEmp), JSON.stringify(w1.body).slice(0, 120));
  const pubAnon = await fetch(`${SB_URL}/rest/v1/employee_public_profiles?select=slug`, { headers: { apikey: PUB } }).then((r) => r.json());
  check("REST: no team profile is published automatically", Array.isArray(pubAnon) && pubAnon.length === 0, JSON.stringify(pubAnon).slice(0, 80));
  const pg1 = await get(sa.jar, "/admin/employees");
  check("admin page: employee directory shows real employees", pg1.status === 200 && pg1.text.includes("Mitarbeiter") && pg1.text.includes("OhneZugang") && !pg1.text.includes("Beispiel"), String(pg1.status));
  const pg2 = await get(sa.jar, `/admin/employees/${staffEmp}`);
  check("admin page: employee record renders (real data)", pg2.status === 200 && pg2.text.includes("Dienstplan") && pg2.text.includes("E2E"), String(pg2.status));
  const pg3 = await get(sa.jar, "/admin/leave");
  check("admin page: leave overview renders", pg3.status === 200 && pg3.text.includes("Urlaubssalden"), String(pg3.status));
  const pg4 = await get(st5, "/staff/schedule", { ua: UA_MOBILE });
  check("staff page (mobile UA): own schedule + profile", pg4.status === 200 && pg4.text.includes("Meine Angaben"), String(pg4.status));
  const pg5 = await get(st5, "/staff/leave", { ua: UA_MOBILE });
  check("staff page (mobile UA): own leave balance and requests", pg5.status === 200 && pg5.text.includes("Verbleibend") && pg5.text.includes("Genehmigt"), String(pg5.status));
  const pg6 = await get(st5, "/admin/employees");
  check("staff cannot open the admin employee directory", pg6.redirect === "/staff", `${pg6.status} ${pg6.redirect}`);

  // private document storage, real Storage API with each user's own token
  const asUser = (tok) => createClient(SB_URL, PUB, { global: { headers: { Authorization: `Bearer ${tok}` } }, auth: { persistSession: false, autoRefreshToken: false } });
  const saTok = sa.jar.session().access_token;
  const path = `${staffEmp}/e2e-vertrag-${RUN}.pdf`;
  const pdf = Buffer.from("%PDF-1.4\n% E2E Testdokument\n%%EOF\n");
  const up = await asUser(saTok).storage.from("hr-documents").upload(path, pdf, { contentType: "application/pdf" });
  check("super admin uploads a contract to the PRIVATE bucket", !up.error, up.error?.message);
  const stUp = await asUser(stTok5).storage.from("hr-documents").upload(`${staffEmp}/selbst-${RUN}.pdf`, pdf, { contentType: "application/pdf" });
  check("staff cannot upload HR documents", !!stUp.error);
  const docIns = await rest(saTok, "employee_documents", { method: "POST", body: JSON.stringify({ employee_id: staffEmp, kind: "vertrag", title: "E2E Vertrag", storage_path: path, mime_type: "application/pdf", size_bytes: pdf.length }) });
  check("document metadata stored", docIns.status === 201, `${docIns.status} ${JSON.stringify(docIns.body).slice(0, 120)}`);
  const d1 = await asUser(stTok5).storage.from("hr-documents").download(path);
  check("staff cannot read an unshared document", !!d1.error);
  const anonD = await createClient(SB_URL, PUB, { auth: { persistSession: false } }).storage.from("hr-documents").download(path);
  check("the public cannot read HR documents", !!anonD.error);
  await rest(saTok, `employee_documents?storage_path=eq.${encodeURIComponent(path)}`, { method: "PATCH", body: JSON.stringify({ shared_with_employee: true }) });
  const d2 = await asUser(stTok5).storage.from("hr-documents").download(path);
  check("staff can read their own document once it is shared", !d2.error, d2.error?.message);
  const rm = await asUser(saTok).storage.from("hr-documents").remove([path]);
  check("test document removed again", !rm.error && rm.data?.length === 1, rm.error?.message);

  section("Step 6: customers, appointment requests, booking");
  await assertClock("step 6");
  const T = (a) => `/api/termine/${a}`;
  const lst = await post(sa.jar, P("leistungen"), { json: { id: staffEmp, serviceIds: ["faerben", "haarschnitt"] } });
  check("staff qualified for Färben + Haarschnitt", lst.status === 200, String(lst.status));
  const reqBody = (o = {}) => ({ firstName: "E2E", lastName: `Kundin${RUN}`, phone: "0611 9000001", email: "", category: "damen", serviceId: "faerben",
    date: "2027-01-20", time: "10:00", altTime: "", message: "E2E Anfrage", consent: true, marketing: false, turnstileToken: "XXXX.DUMMY.TOKEN.XXXX", website: "", ...o });
  const pubNoPriv = await post(new Jar(), "/api/anfrage", { json: reqBody({ phone: "0611 9000010", lastName: `Priv${RUN}` }) });
  check("without a privacy-notice version public requests stay disabled (503)", pubNoPriv.status === 503, `${pubNoPriv.status} ${pubNoPriv.data?.message ?? ""}`);
  const stSet = await post(st5, T("einstellungen"), { json: { privacyVersion: "E2E", staffMayDecide: true, staffMayCancel: false } });
  check("staff cannot change booking settings (403)", stSet.status === 403, String(stSet.status));
  const bsSet = await post(sa.jar, T("einstellungen"), { json: { privacyVersion: `E2E-${RUN}`, staffMayDecide: true, staffMayCancel: false } });
  check("admin sets the privacy-notice version for requests (settings.manage + MFA)", bsSet.status === 200, `${bsSet.status} ${bsSet.data?.message ?? ""}`);
  const pub1 = await post(new Jar(), "/api/anfrage", { json: reqBody() });
  check("public request accepted (Turnstile test key) → request, not a confirmation", pub1.status === 200 && pub1.data?.reference && !pub1.data?.duplicate, `${pub1.status} ${pub1.data?.message ?? ""}`);
  const pub2 = await post(new Jar(), "/api/anfrage", { json: reqBody({ time: "11:00" }) });
  check("duplicate submission is recognised", pub2.status === 200 && pub2.data?.duplicate && pub2.data?.reference === pub1.data?.reference, JSON.stringify(pub2.data));
  const pubHerr = await post(new Jar(), "/api/anfrage", { json: reqBody({ category: "herren", serviceId: "haarschnitt", date: "2027-01-22", phone: "0611 9000002", lastName: `Herr${RUN}` }) });
  check("Herren on Friday: request refused (walk-in only)", pubHerr.status === 409 && /ohne Anmeldung/.test(pubHerr.data?.message ?? ""), `${pubHerr.status} ${pubHerr.data?.message}`);
  const pubHoney = await post(new Jar(), "/api/anfrage", { json: reqBody({ website: "http://spam.example", phone: "0611 9000003", lastName: `Bot${RUN}` }) });
  const pubNoOrigin = await post(new Jar(), "/api/anfrage", { json: reqBody(), origin: "https://evil.example" });
  check("spam trap (honeypot) answers neutrally, stores nothing", pubHoney.status === 200 && !pubHoney.data?.reference);
  check("foreign Origin refused", pubNoOrigin.status === 403, String(pubNoOrigin.status));
  const saTok6 = sa.jar.session().access_token;
  const bs = await rest(saTok6, "booking_settings?select=location_id,mode");
  const loc = bs.body?.[0]?.location_id;
  await rest(saTok6, `booking_settings?location_id=eq.${loc}`, { method: "PATCH", body: JSON.stringify({ mode: "DISABLED" }) });
  const pubOff = await post(new Jar(), "/api/anfrage", { json: reqBody({ phone: "0611 9000004", lastName: `Aus${RUN}` }) });
  check("booking switched off by the admin → public requests refused", pubOff.status === 409 && /deaktiviert/.test(pubOff.data?.message ?? ""), `${pubOff.status} ${pubOff.data?.message}`);
  await rest(saTok6, `booking_settings?location_id=eq.${loc}`, { method: "PATCH", body: JSON.stringify({ mode: "REQUEST_ONLY" }) });
  const noTs = await startApp(3002, 0, { TURNSTILE_SECRET_KEY: "" });
  const pubNoTs = await post(new Jar(), "/api/anfrage", { json: reqBody({ phone: "0611 9000005" }), base: "http://localhost:3002", origin: "http://localhost:3002" });
  check("without Turnstile configuration public requests stay disabled (503)", pubNoTs.status === 503, String(pubNoTs.status));
  noTs.kill();
  let rl = null;
  for (let i = 0; i < 4; i++) rl = await post(new Jar(), "/api/anfrage", { json: reqBody({ phone: "0611 9000009", lastName: `Rate${RUN}`, date: `2027-02-0${2 + i}` }) });
  check("4th request from the same phone within an hour is rate limited", rl.status === 429, `${rl.status} ${rl.data?.message}`);

  const reqRow = await rest(saTok6, `appointments?select=id,status,slot,appointment_services(price_cents,price_version_id,duration_min)&reference=eq.${pub1.data.reference}`);
  const req6 = reqRow.body?.[0];
  check("request stored as 'requested', blocks no slot, price snapshot from the price history", req6?.status === "requested" && req6?.slot === null && req6?.appointment_services?.[0]?.price_cents === 4800 && req6?.appointment_services?.[0]?.price_version_id && req6?.appointment_services?.[0]?.duration_min === null, JSON.stringify(req6));
  const cNoDur = await post(sa.jar, T("aktion"), { json: { id: req6.id, action: "confirm", employeeId: staffEmp } });
  check("confirmation without a duration is refused (durations are never invented)", cNoDur.status === 409 && /Dauer/.test(cNoDur.data?.message ?? ""), `${cNoDur.status} ${cNoDur.data?.message}`);
  const conf = await post(sa.jar, T("konflikte"), { json: { employeeId: staffEmp, date: "2027-01-13", time: "10:00", durationMin: 30, services: ["faerben"], audience: "damen" } });
  check("conflict check warns: employee on approved leave", conf.status === 200 && conf.data?.conflicts?.some((m) => /abwesend/.test(m)), JSON.stringify(conf.data));
  const cOk = await post(sa.jar, T("aktion"), { json: { id: req6.id, action: "confirm", employeeId: staffEmp, durationMin: 60 } });
  check("admin confirms the request (employee + 60 min)", cOk.status === 200, `${cOk.status} ${cOk.data?.message ?? ""}`);
  const herrPhone = await post(sa.jar, T("erstellen"), { json: { firstName: "E2E", lastName: `Herr${RUN}`, phone: "0611 9000006", audience: "herren", services: [{ serviceId: "haarschnitt" }], employeeId: staffEmp, date: "2027-01-22", time: "10:00", durationMin: 30, source: "telefon", status: "confirmed" } });
  check("admin cannot book Herren by phone on Friday (walk-in rule kept)", herrPhone.status === 409 && /nur ohne Termin/.test(herrPhone.data?.message ?? ""), `${herrPhone.status} ${herrPhone.data?.message}`);
  const race = (n) => rest(saTok6, "rpc/create_appointment", { method: "POST", body: JSON.stringify({ p: { first_name: "E2E", last_name: `Race${n}${RUN}`, phone: `0611 90001${n}`, audience: "damen", services: [{ service_id: "faerben" }], employee_id: staffEmp, date: "2027-01-21", time: "11:00", duration_min: 30, source: "telefon", status: "confirmed" } }) });
  const [ra, rb] = await Promise.all([race(1), race(2)]);
  const okCount = [ra, rb].filter((x) => x.status === 200).length;
  check("CONCURRENT bookings of the same slot: exactly one succeeds", okCount === 1, `${ra.status}/${rb.status} ${JSON.stringify(ra.body).slice(0, 80)} ${JSON.stringify(rb.body).slice(0, 80)}`);
  const slotRows = await rest(saTok6, "appointments?select=id&status=eq.confirmed&starts_at=eq.2027-01-21T10:00:00%2B00:00");
  check("database holds exactly one confirmed appointment in that slot", slotRows.body?.length === 1, JSON.stringify(slotRows.body));
  const reqStaff = await post(sa.jar, T("erstellen"), { json: { firstName: "E2E", lastName: `Vormerk${RUN}`, phone: "0611 9000007", audience: "damen", services: [{ serviceId: "faerben" }], employeeId: staffEmp, date: "2027-01-27", time: "10:00", durationMin: 30, source: "telefon", status: "requested" } });
  check("admin records a request assigned to the staff member", reqStaff.status === 200, `${reqStaff.status} ${reqStaff.data?.message ?? ""}`);
  const stA = await rest(stTok5, "appointments?select=employee_id,customer_name");
  check("REST: staff see only their own appointments", Array.isArray(stA.body) && stA.body.length >= 2 && stA.body.every((r) => r.employee_id === staffEmp), JSON.stringify(stA.body).slice(0, 120));
  const stC = await rest(stTok5, "customers?select=id");
  check("REST: staff cannot read customer profiles", Array.isArray(stC.body) && stC.body.length === 0, JSON.stringify(stC.body).slice(0, 80));
  const stCreate = await post(st5, T("erstellen"), { json: { firstName: "X", lastName: "Y", phone: "0611 1", audience: "damen", services: [{ serviceId: "faerben" }], source: "telefon", status: "requested" } });
  check("staff cannot create appointments (403)", stCreate.status === 403, String(stCreate.status));
  const stAccept = await post(st5, T("aktion"), { json: { id: reqStaff.data.id, action: "confirm" } });
  check("staff accept their own request (salon policy)", stAccept.status === 200, `${stAccept.status} ${stAccept.data?.message ?? ""}`);
  const stResched = await post(st5, T("aktion"), { json: { id: reqStaff.data.id, action: "reschedule", date: "2027-01-28", time: "10:00" } });
  check("staff cannot reschedule", stResched.status === 403, String(stResched.status));
  const notif = await rest(saTok6, "notification_events?select=kind,payload");
  const kinds = new Set((notif.body ?? []).map((n) => n.kind));
  check("notification events prepared (request, confirmation, assignment) without contact data", kinds.has("appointment_requested") && kinds.has("appointment_confirmed") && kinds.has("appointment_assigned") && !JSON.stringify(notif.body).includes("0611"), [...kinds].join(","));
  const pgA = await get(sa.jar, "/admin/appointments?datum=2027-01-20");
  check("admin page: appointments with real data (statistics, requests)", pgA.status === 200 && pgA.text.includes("Offene Anfragen") && pgA.text.includes(`Kundin${RUN}`), String(pgA.status));
  const custId = (await rest(saTok6, `customers?select=id&last_name=eq.Kundin${RUN}`)).body?.[0]?.id;
  const pgC = await get(sa.jar, `/admin/customers?kunde=${custId}`);
  check("admin page: customer profile with privacy section and history", pgC.status === 200 && pgC.text.includes("Datenschutz") && pgC.text.includes("Vertragsanbahnung"), String(pgC.status));
  const pgS = await get(st5, "/staff/appointments", { ua: UA_MOBILE });
  check("staff page (mobile UA): own appointments", pgS.status === 200 && pgS.text.includes("Meine Termine") && pgS.text.includes(`Vormerk${RUN}`), String(pgS.status));
  const anon6 = await post(sa.jar, T("kunde-anlegen"), { json: { firstName: "E2E", lastName: `Loesch${RUN}`, phone: "0611 9000008" } });
  const anonDo = await post(sa.jar, T("anonymisieren"), { json: { id: anon6.data?.id, reason: "Löschwunsch Art. 17 (E2E)" } });
  check("GDPR anonymisation through the app", anon6.status === 200 && anonDo.status === 200, `${anon6.status}/${anonDo.status} ${anonDo.data?.message ?? ""}`);

  // ------------------------------------------------------------------ Step 7
  section("Step 7: recruitment, applications, private CV storage, request inbox");
  await assertClock("step 7");
  sweepJar = sa.jar;
  const B = (a) => `/api/bewerbungen/${a}`;
  const saTok7 = sa.jar.session().access_token;
  const cvPdf = (extra = "") => ({ bytes: Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R${extra}>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`, "latin1"), type: "application/pdf", name: "lebenslauf.pdf" });
  const appFields = (o = {}) => ({ firstName: "E2E", lastName: `Bewerber${RUN}`, email: mail("bew1"), phone: "0611 7000001", vacancyId: "", employment: "Vollzeit",
    experience: "3–5 Jahre", message: "E2E Bewerbung", consent: "true", keepOnFile: "false", privacyVersion: `E2E-${RUN}`, turnstileToken: "XXXX.DUMMY.TOKEN.XXXX", website: "", ...o });

  // public form stays disabled until the privacy notice is configured
  const apOff = await postMultipart("/api/bewerbung", appFields(), null, { xff: "203.0.113.70" });
  check("public application refused while no privacy-notice version is configured (503)", apOff.status === 503, `${apOff.status} ${apOff.data?.message ?? ""}`);
  const noTs7 = await startApp(3002, 0, { TURNSTILE_SECRET_KEY: "" });
  const apNoTs = await postMultipart("/api/bewerbung", appFields(), null, { xff: "203.0.113.71", base: "http://localhost:3002", origin: "http://localhost:3002" });
  check("without Turnstile configuration applications stay disabled (503)", apNoTs.status === 503, String(apNoTs.status));
  noTs7.kill();
  const stCfg = await post(st5, B("einstellungen"), { json: { unsolicited: true, privacyVersion: "X", retentionMonths: null, keepOnFileMonths: null } });
  check("staff cannot change recruitment settings (403)", stCfg.status === 403, String(stCfg.status));
  const cfg = await post(sa.jar, B("einstellungen"), { json: { unsolicited: true, privacyVersion: `E2E-${RUN}`, retentionMonths: 6, keepOnFileMonths: 12 } });
  check("admin configures privacy version, retention (approved) and optional longer retention", cfg.status === 200, `${cfg.status} ${cfg.data?.message ?? ""}`);
  const rs = await rest(saTok7, "recruitment_settings?select=retention_months,retention_approved_at,retention_approved_by");
  check("retention approval is recorded with who and when", rs.body?.[0]?.retention_months === 6 && rs.body?.[0]?.retention_approved_at && rs.body?.[0]?.retention_approved_by === ids.sa, JSON.stringify(rs.body));

  // vacancies
  const vac = await post(sa.jar, B("stelle-speichern"), { json: { title: `E2E Friseur/in ${RUN}`, description: "E2E Beschreibung", requirements: "E2E Anforderungen",
    employmentType: "vollzeit", status: "veroeffentlicht", isPublic: true, publishedAt: null, deadline: null, sortOrder: 1 } });
  check("admin publishes a vacancy", vac.status === 200 && vac.data?.id, `${vac.status} ${vac.data?.message ?? ""}`);
  const draft = await post(sa.jar, B("stelle-speichern"), { json: { title: `E2E Entwurf ${RUN}`, description: "", requirements: "", employmentType: null,
    status: "entwurf", isPublic: true, publishedAt: null, deadline: null, sortOrder: 2 } });
  check("admin creates a draft vacancy", draft.status === 200 && draft.data?.id, String(draft.status));
  const karriere = await get(new Jar(), "/karriere", { ua: UA_MOBILE });
  check("Karriere page (mobile) lists the published vacancy, not the draft", karriere.status === 200 && karriere.text.includes(`E2E Friseur/in ${RUN}`) && !karriere.text.includes(`E2E Entwurf ${RUN}`), String(karriere.status));
  const delPub = await post(sa.jar, B("stelle-loeschen"), { json: { id: vac.data?.id } });
  check("a published vacancy cannot be deleted (close/archive instead)", delPub.status === 409, String(delPub.status));

  // submissions
  const ap1 = await postMultipart("/api/bewerbung", appFields({ vacancyId: vac.data?.id }), null, { xff: "203.0.113.72" });
  check("application without CV accepted (Turnstile test key)", ap1.status === 200 && ap1.data?.reference && !ap1.data?.duplicate, `${ap1.status} ${ap1.data?.message ?? ""}`);
  const ap1b = await postMultipart("/api/bewerbung", appFields({ vacancyId: vac.data?.id }), null, { xff: "203.0.113.73" });
  check("duplicate application recognised (same reference)", ap1b.status === 200 && ap1b.data?.duplicate && ap1b.data?.reference === ap1.data?.reference, JSON.stringify(ap1b.data));
  const apCv = await postMultipart("/api/bewerbung", appFields({ lastName: `Lebenslauf${RUN}`, email: mail("bew2"), vacancyId: vac.data?.id }), cvPdf(), { xff: "203.0.113.74" });
  check("application with a valid PDF accepted and stored", apCv.status === 200 && apCv.data?.reference, `${apCv.status} ${apCv.data?.message ?? ""}`);
  const apExe = await postMultipart("/api/bewerbung", appFields({ lastName: `Exe${RUN}`, email: mail("bew3") }), { bytes: Buffer.from("MZ\x90\x00\x03\x00\x00\x00 fake executable", "latin1"), type: "application/pdf", name: "lebenslauf.pdf" }, { xff: "203.0.113.75" });
  check("disguised executable (.pdf name + PDF type) rejected by signature check", apExe.status === 400 && apExe.data?.field === "cv" && /kein gültiges PDF/.test(apExe.data?.message ?? ""), `${apExe.status} ${apExe.data?.message}`);
  const apType = await postMultipart("/api/bewerbung", appFields({ lastName: `Typ${RUN}`, email: mail("bew4") }), { ...cvPdf(), type: "image/png", name: "foto.png" }, { xff: "203.0.113.76" });
  check("non-PDF type rejected", apType.status === 400 && /als PDF/.test(apType.data?.message ?? ""), `${apType.status} ${apType.data?.message}`);
  const big = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(5 * 1024 * 1024 + 10, 32), Buffer.from("\n%%EOF\n")]);
  const apBig = await postMultipart("/api/bewerbung", appFields({ lastName: `Gross${RUN}`, email: mail("bew5") }), { bytes: big, type: "application/pdf", name: "gross.pdf" }, { xff: "203.0.113.77" });
  check("file over 5 MB rejected", apBig.status === 413 || (apBig.status === 400 && /5 MB/.test(apBig.data?.message ?? "")), `${apBig.status} ${apBig.data?.message ?? ""}`);
  const apJs = await postMultipart("/api/bewerbung", appFields({ lastName: `Skript${RUN}`, email: mail("bew6") }), cvPdf("/OpenAction<</S/JavaScript/JS(app.alert(1))>>"), { xff: "203.0.113.78" });
  check("PDF with JavaScript accepted into QUARANTINE (not openable)", apJs.status === 200 && apJs.data?.reference, `${apJs.status} ${apJs.data?.message ?? ""}`);
  let apRl = null;
  for (let i = 0; i < 4; i++) apRl = await postMultipart("/api/bewerbung", appFields({ lastName: `Rate${RUN}`, email: mail("rate7") }), { bytes: Buffer.from("x"), type: "application/pdf", name: "x.pdf" }, { xff: `203.0.113.${80 + i}` });
  check("4th application with the same e-mail within a day is rate limited", apRl.status === 429, `${apRl.status} ${apRl.data?.message ?? ""}`);
  const apHoney = await postMultipart("/api/bewerbung", appFields({ lastName: `Bot${RUN}`, email: mail("bot7"), website: "http://spam.example" }), null, { xff: "203.0.113.90" });
  check("spam trap answers neutrally and stores nothing", apHoney.status === 200 && !apHoney.data?.reference, JSON.stringify(apHoney.data));
  const apOrigin = await postMultipart("/api/bewerbung", appFields({ email: mail("evil7") }), null, { xff: "203.0.113.91", origin: "https://evil.example" });
  check("foreign Origin refused", apOrigin.status === 403, String(apOrigin.status));

  // access control
  const list = await rest(saTok7, `job_applications?select=id,reference,cv_path,cv_scan_status,last_name&order=received_at`);
  const byName = (n) => (list.body ?? []).find((x) => x.last_name === n);
  const aCv = byName(`Lebenslauf${RUN}`), aJs = byName(`Skript${RUN}`), a1 = byName(`Bewerber${RUN}`);
  check("stored: exactly the 3 valid applications (rejected files left no record)", Array.isArray(list.body) && list.body.length === 3 && aCv?.cv_path && aJs?.cv_scan_status === "verdaechtig" && !a1?.cv_path, JSON.stringify(list.body).slice(0, 200));
  const stApps = await rest(stTok5, "job_applications?select=id");
  check("REST: staff cannot read applications", Array.isArray(stApps.body) && stApps.body.length === 0, JSON.stringify(stApps.body).slice(0, 80));
  const stAct = await post(st5, B("status"), { json: { id: a1?.id, status: "in_pruefung" } });
  check("staff cannot change applications (403)", stAct.status === 403, String(stAct.status));
  const stDl = await get(st5, `/api/bewerbungen/lebenslauf?id=${aCv?.id}`);
  check("staff cannot download CVs (403)", stDl.status === 403, String(stDl.status));
  const stPage = await get(st5, "/admin/applications");
  check("staff opening the recruitment page is sent to the staff area", stPage.redirect?.startsWith("/staff") || stPage.status === 403 || stPage.status === 404, `${stPage.status} ${stPage.redirect}`);
  const direct = await fetch(`${SB_URL}/storage/v1/object/authenticated/applications/${aCv?.cv_path}`, { headers: { apikey: PUB, Authorization: `Bearer ${saTok7}` } });
  check("direct Storage API read by an admin WITHOUT logged access returns no file", direct.status !== 200, String(direct.status));
  const pubRead = await fetch(`${SB_URL}/storage/v1/object/public/applications/${aCv?.cv_path}`);
  check("no public URL exists for CVs", pubRead.status !== 200, String(pubRead.status));
  const anonUp = await fetch(`${SB_URL}/storage/v1/object/applications/e2e/${RUN}.pdf`, { method: "POST", headers: { apikey: PUB, Authorization: `Bearer ${PUB}`, "content-type": "application/pdf" }, body: cvPdf().bytes });
  check("anonymous upload outside a reserved slot refused", anonUp.status >= 400, String(anonUp.status));
  const dl = await get(sa.jar, `/api/bewerbungen/lebenslauf?id=${aCv?.id}`);
  check("admin downloads the CV through the app (attachment, sandbox CSP, no-store)",
    dl.status === 200 && dl.text.startsWith("%PDF-") && /attachment/.test(dl.headers.get("content-disposition") ?? "") && /sandbox/.test(dl.headers.get("content-security-policy") ?? "") && /no-store/.test(dl.cacheControl),
    `${dl.status} ${dl.headers.get("content-disposition")}`);
  const qDl = await get(sa.jar, `/api/bewerbungen/lebenslauf?id=${aJs?.id}`);
  check("quarantined CV cannot be downloaded", qDl.status === 409 && /Quarantäne/.test(qDl.data?.message ?? ""), `${qDl.status} ${qDl.data?.message ?? ""}`);
  const accessLog = await sqlRetry(`select count(*)::int n from audit.access_log where action = 'cv_download' and occurred_at >= '${runInfo.startedAt}'::timestamptz`);
  check("CV access recorded in the access log", accessLog[0]?.n === 1, JSON.stringify(accessLog));

  // workflow
  const s1 = await post(sa.jar, B("status"), { json: { id: a1?.id, status: "in_pruefung" } });
  const sBad = await post(sa.jar, B("status"), { json: { id: a1?.id, status: "neu" } });
  check("status: new → under review; back to new refused", s1.status === 200 && sBad.status === 409, `${s1.status}/${sBad.status} ${sBad.data?.message ?? ""}`);
  const iv7 = await post(sa.jar, B("gespraech"), { json: { id: a1?.id, date: "2027-02-03", time: "11:00", note: "im Salon" } });
  check("interview planned (status → Gespräch)", iv7.status === 200, `${iv7.status} ${iv7.data?.message ?? ""}`);
  const nt = await post(sa.jar, B("notiz"), { json: { id: a1?.id, text: "E2E vertrauliche Notiz" } });
  check("restricted note saved", nt.status === 200, String(nt.status));
  await post(sa.jar, B("status"), { json: { id: a1?.id, status: "angenommen" } });
  const cvNo = await post(sa.jar, B("uebernehmen"), { json: { id: a1?.id } });
  check("conversion without explicit confirmation refused", cvNo.status === 400, String(cvNo.status));
  const conv = await post(sa.jar, B("uebernehmen"), { json: { id: a1?.id, confirm: true, employmentStart: "2027-03-01" } });
  check("accepted applicant converted into an employee profile", conv.status === 200 && conv.data?.employeeId, `${conv.status} ${conv.data?.message ?? ""}`);
  const conv2 = await post(sa.jar, B("uebernehmen"), { json: { id: a1?.id, confirm: true } });
  check("second conversion refused (no duplicate employee)", conv2.status === 409, `${conv2.status} ${conv2.data?.message ?? ""}`);
  const newEmp = await rest(saTok7, `employees?select=id,email,position,employment_type,employment_start&id=eq.${conv.data?.employeeId}`);
  const newProf = await rest(saTok7, `profiles?select=id&employee_id=eq.${conv.data?.employeeId}`);
  const newNotes = await rest(saTok7, `employee_notes?select=id&employee_id=eq.${conv.data?.employeeId}`);
  check("employee has only the transferred data; no account, no notes", newEmp.body?.[0]?.email === mail("bew1") && newEmp.body?.[0]?.employment_type === "vollzeit"
    && newEmp.body?.[0]?.employment_start === "2027-03-01" && newProf.body?.length === 0 && newNotes.body?.length === 0, JSON.stringify(newEmp.body));
  const notif7 = await rest(saTok7, "notification_events?select=kind,payload&application_id=not.is.null");
  const kinds7 = new Set((notif7.body ?? []).map((n) => n.kind));
  check("notification events prepared (received, status changed) without personal data",
    kinds7.has("application_received") && kinds7.has("application_status_changed") && !JSON.stringify(notif7.body).includes("example.com") && !JSON.stringify(notif7.body).includes("0611"), [...kinds7].join(","));
  const stNotif = await rest(stTok5, "notification_events?select=id&application_id=not.is.null");
  check("staff see no application notifications", Array.isArray(stNotif.body) && stNotif.body.length === 0, JSON.stringify(stNotif.body).slice(0, 80));

  // erasure incl. the stored file
  const er = await post(sa.jar, B("loeschen"), { json: { id: aCv?.id, reason: "E2E Löschwunsch Art. 17" } });
  const erLeft = await sqlRetry(`select (select count(*) from public.job_applications where id = '${aCv?.id}')::int app,
    (select count(*) from storage.objects where bucket_id = 'applications' and name = '${aCv?.cv_path}')::int file`);
  check("authorised erasure removes the application AND its CV file", er.status === 200 && erLeft[0]?.app === 0 && erLeft[0]?.file === 0, `${er.status} ${er.data?.message ?? ""} ${JSON.stringify(erLeft)}`);

  // failed upload → clean-up (simulates a server crash between upload and finalisation)
  const crash = await admin.rpc("submit_job_application", { p: { first_name: "E2E", last_name: `Absturz${RUN}`, email: mail("crash"), phone: "0611 7000099",
    privacy_version: `E2E-${RUN}`, has_cv: true, cv_size: cvPdf().bytes.length, cv_sha256: "a".repeat(64), cv_scan: "ungeprueft" } });
  const anonClient = createClient(SB_URL, PUB, { auth: { persistSession: false, autoRefreshToken: false } });
  const up7 = await anonClient.storage.from("applications").upload(crash.data?.path, cvPdf().bytes, { contentType: "application/pdf", upsert: false });
  await sqlRetry(`update public.job_applications set received_at = now() - interval '2 hours' where id = '${crash.data?.id}'`);
  const clean = await post(sa.jar, B("aufraeumen"), { json: {} });
  const crashLeft = await sqlRetry(`select (select count(*) from public.job_applications where id = '${crash.data?.id}')::int app,
    (select count(*) from storage.objects where bucket_id = 'applications' and name = '${crash.data?.path}')::int file`);
  check("hanging submission: file uploaded but never finalised → clean-up removes file and record",
    !up7.error && clean.status === 200 && clean.data?.removedFiles >= 1 && crashLeft[0]?.app === 0 && crashLeft[0]?.file === 0, `${up7.error?.message ?? "ok"} ${clean.status} ${JSON.stringify(clean.data)} ${JSON.stringify(crashLeft)}`);

  // dashboards with real data
  const pgAp = await get(sa.jar, `/admin/applications?bewerbung=${a1?.id}`);
  check("admin page: applications with real data (detail, history, privacy)", pgAp.status === 200 && pgAp.text.includes(`Bewerber${RUN}`) && pgAp.text.includes("Rechtsgrundlage"), String(pgAp.status));
  const pgVac = await get(sa.jar, "/admin/applications?bereich=stellen");
  check("admin page: vacancies", pgVac.status === 200 && pgVac.text.includes(`E2E Friseur/in ${RUN}`), String(pgVac.status));
  const pgInbox = await get(sa.jar, "/admin/callbacks");
  check("Terminanfragen = real request inbox (same data as Termine, no demo data)", pgInbox.status === 200 && pgInbox.text.includes("Terminanfragen") && !pgInbox.text.includes("(Demo)"), String(pgInbox.status));
  const pgOv = await get(sa.jar, "/admin");
  check("admin overview with real figures (no demo banner)", pgOv.status === 200 && pgOv.text.includes("Offene Terminanfragen") && !pgOv.text.includes("Interessentin"), String(pgOv.status));
  const pgStOv = await get(st5, "/staff", { ua: UA_MOBILE });
  check("staff overview (mobile) with own real data", pgStOv.status === 200 && pgStOv.text.includes("Offene Anfragen für dich"), String(pgStOv.status));

  // remove every CV file of this run (and orphans of interrupted earlier runs) through the AUTHORISED path
  // regular GDPR erasure for every remaining application (file first, then record), then the
  // intake clean-up for orphaned files of interrupted earlier runs
  const rem7 = await rest(sa.jar.session().access_token, "job_applications?select=id");
  for (const r of rem7.body ?? []) await post(sa.jar, B("loeschen"), { json: { id: r.id, reason: "E2E: Testdaten entfernen" } });
  const sweep7 = await post(sa.jar, B("aufraeumen"), { json: {} });
  const filesLeft7 = await sqlRetry(`select (select count(*) from storage.objects where bucket_id = 'applications')::int files, (select count(*) from public.job_applications)::int apps`);
  check("all CV files of the run removed through the authorised clean-up (admin session + storage policy, no secret key)",
    sweep7.status === 200 && filesLeft7[0]?.files === 0 && filesLeft7[0]?.apps === 0, `${sweep7.status} ${JSON.stringify(sweep7.data)} ${JSON.stringify(filesLeft7)}`);

  // ------------------------------------------------------------------ Step 8
  section("Step 8: attendance, corrections, working-time accounts");
  await assertClock("step 8");
  const Z = (a) => `/api/zeiterfassung/${a}`;
  const pgClock = await get(st5, "/staff/attendance", { ua: UA_MOBILE });
  check("staff time clock (mobile) with real data", pgClock.status === 200 && pgClock.text.includes("Arbeitsbeginn") && pgClock.text.includes("Serverzeit"), String(pgClock.status));
  const in1 = await post(st5, Z("stempeln"), { json: { action: "kommen", at: "2020-01-01T08:00:00Z" } });
  check("clock-in through the app (client timestamp ignored)", in1.status === 200 && in1.data?.state?.state === "arbeitet", `${in1.status} ${in1.data?.message ?? ""}`);
  const srv = await sqlRetry(`select extract(epoch from (now() - started_at))::int age from public.attendance_sessions where employee_id = '${staffEmp}' and ended_at is null`);
  check("stamp carries SERVER time (not the client value)", srv.length === 1 && srv[0].age >= 0 && srv[0].age < 300, JSON.stringify(srv));
  const in2 = await post(st5, Z("stempeln"), { json: { action: "kommen" } });
  check("duplicate clock-in refused", in2.status === 409 && /bereits eingestempelt/.test(in2.data?.message ?? ""), `${in2.status} ${in2.data?.message ?? ""}`);
  const [pa, pb] = await Promise.all([post(st5, Z("stempeln"), { json: { action: "pause_start" } }), post(st5, Z("stempeln"), { json: { action: "pause_start" } })]);
  check("CONCURRENT break starts: exactly one succeeds", [pa, pb].filter((x) => x.status === 200).length === 1, `${pa.status}/${pb.status}`);
  const outInBreak = await post(st5, Z("stempeln"), { json: { action: "gehen" } });
  check("clock-out during a break refused", outInBreak.status === 409, String(outInBreak.status));
  await post(st5, Z("stempeln"), { json: { action: "pause_ende" } });
  const out1 = await post(st5, Z("stempeln"), { json: { action: "gehen" } });
  check("clock-out", out1.status === 200 && out1.data?.state?.state === "aus", String(out1.status));
  const [ka, kb] = await Promise.all([post(st5, Z("stempeln"), { json: { action: "kommen" } }), post(st5, Z("stempeln"), { json: { action: "kommen" } })]);
  const openCnt = await sqlRetry(`select count(*)::int n from public.attendance_sessions where employee_id = '${staffEmp}' and ended_at is null`);
  check("CONCURRENT clock-ins: exactly one succeeds, one open session", [ka, kb].filter((x) => x.status === 200).length === 1 && openCnt[0]?.n === 1, `${ka.status}/${kb.status} ${JSON.stringify(openCnt)}`);
  await post(st5, Z("stempeln"), { json: { action: "gehen" } });
  const directIns = await rest(stTok5, "attendance_sessions", { method: "POST", body: JSON.stringify({ employee_id: staffEmp, location_id: null }) });
  check("REST: staff cannot write attendance directly", directIns.status >= 400, String(directIns.status));
  const ownRows = await rest(stTok5, "attendance_sessions?select=employee_id");
  check("REST: staff read only their own sessions", Array.isArray(ownRows.body) && ownRows.body.length >= 2 && ownRows.body.every((r) => r.employee_id === staffEmp), JSON.stringify(ownRows.body).slice(0, 120));
  const yd = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const corr = await post(st5, Z("korrektur"), { json: { kind: "sitzung_neu", start: `${yd}T07:00:00Z`, end: `${yd}T08:00:00Z`, reason: "E2E vergessen zu stempeln" } });
  check("staff requests a correction", corr.status === 200 && corr.data?.id, `${corr.status} ${corr.data?.message ?? ""}`);
  const selfOk = await post(st5, Z("entscheiden"), { json: { id: corr.data?.id, approve: true } });
  check("staff cannot approve corrections (403)", selfOk.status === 403, String(selfOk.status));
  const selfApply = await post(st5, Z("korrektur"), { json: { kind: "sitzung_neu", start: `${yd}T05:00:00Z`, end: `${yd}T06:00:00Z`, reason: "E2E selbst buchen", apply: true } });
  check("staff cannot book their own correction directly (403)", selfApply.status === 403, String(selfApply.status));
  const dec = await post(sa.jar, Z("entscheiden"), { json: { id: corr.data?.id, approve: true } });
  const corrRow = await sqlRetry(`select count(*)::int n from public.attendance_sessions where correction_id = '${corr.data?.id}' and source = 'korrektur'`);
  check("admin approves → session added as correction (originals untouched)", dec.status === 200 && corrRow[0]?.n === 1, `${dec.status} ${dec.data?.message ?? ""}`);
  const runMonth = `${new Date().toISOString().slice(0, 7)}-01`;
  const closeRun = await post(sa.jar, Z("monat-abschliessen"), { json: { employeeId: staffEmp, month: runMonth } });
  check("the running month cannot be closed", closeRun.status === 409, `${closeRun.status} ${closeRun.data?.message ?? ""}`);
  const book = await post(sa.jar, Z("buchung"), { json: { employeeId: staffEmp, month: runMonth, kind: "korrektur", minutes: 30, reason: "E2E Schulung nachgetragen" } });
  check("admin books a working-time adjustment with reason", book.status === 200, `${book.status} ${book.data?.message ?? ""}`);
  const pgAtt = await get(sa.jar, "/admin/attendance");
  check("admin attendance board with real data", pgAtt.status === 200 && pgAtt.text.includes("Anwesenheit heute"), String(pgAtt.status));
  const pgEmp = await get(sa.jar, `/admin/attendance?bereich=mitarbeiter&mitarbeiter=${staffEmp}`);
  check("admin employee month view (account, days, legal hints)", pgEmp.status === 200 && pgEmp.text.includes("Zeitkonto kumuliert") && pgEmp.text.includes("kein Lohnabzug"), String(pgEmp.status));
  const csv = await get(sa.jar, `/api/zeiterfassung/export?mitarbeiter=${staffEmp}&monat=${runMonth}`);
  check("CSV export for Excel (admin)", csv.status === 200 && /text\/csv/.test(csv.headers.get("content-type") ?? "") && /attachment; filename="Zeiterfassung-/.test(csv.headers.get("content-disposition") ?? "") && csv.text.includes('"Datum";"Soll"'), `${csv.status} ${csv.headers.get("content-disposition")} ${JSON.stringify(csv.text.slice(0, 40))}`);
  const ownCsv = await get(st5, `/api/zeiterfassung/export?mitarbeiter=${staffEmp}&monat=${runMonth}`);
  const otherCsv = await get(st5, `/api/zeiterfassung/export?mitarbeiter=${c2.data?.id}&monat=${runMonth}`);
  check("staff export only their own month", ownCsv.status === 200 && otherCsv.status === 403, `${ownCsv.status}/${otherCsv.status}`);
  const stBoard = await rest(stTok5, "rpc/attendance_board", { method: "POST", body: "{}" });
  check("REST: staff cannot open the attendance board", stBoard.status >= 400, String(stBoard.status));
  const pgOv8 = await get(sa.jar, "/admin");
  check("admin overview shows live attendance", pgOv8.status === 200 && pgOv8.text.includes("Anwesenheit jetzt"), String(pgOv8.status));
  const pgSt8 = await get(st5, "/staff", { ua: UA_MOBILE });
  check("staff overview (mobile) with the live time clock", pgSt8.status === 200 && pgSt8.text.includes("Arbeitsbeginn") && pgSt8.text.includes("Korrekturanträge"), String(pgSt8.status));

  // ------------------------------------------------------------------ Step 9
  section("Step 9: payroll preparation, approvals, exports");
  await assertClock("step 9");
  const L = (a) => `/api/lohn/${a}`;
  const prevMonth = (() => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 10); })();
  const stLohn = await post(st5, L("vorbereiten"), { json: { employeeId: staffEmp, month: prevMonth } });
  check("staff cannot prepare payroll (403)", stLohn.status === 403, String(stLohn.status));
  const stPay = await get(st5, "/admin/payroll");
  check("staff opening payroll is sent to the staff area", stPay.redirect?.startsWith("/staff") || stPay.status === 403, `${stPay.status} ${stPay.redirect}`);
  const noAcc = await post(sa.jar, L("vorbereiten"), { json: { employeeId: staffEmp, month: prevMonth } });
  check("no payroll from an open working-time account", noAcc.status === 409, `${noAcc.status} ${noAcc.data?.message ?? ""}`);
  const closePrev = await post(sa.jar, Z("monat-abschliessen"), { json: { employeeId: staffEmp, month: prevMonth, note: "E2E" } });
  check("previous month's working-time account closed", closePrev.status === 200, `${closePrev.status} ${closePrev.data?.message ?? ""}`);
  const comp = await post(sa.jar, L("verguetung"), { json: { employeeId: staffEmp, validFrom: prevMonth, payType: "stundenlohn", hourlyRateCents: 1500,
    monthlySalaryCents: null, overtimeRateCents: null, contractMinutesMonth: null, reference: "E2E Testvertrag" } });
  check("compensation agreement (hourly 15,00 €) saved", comp.status === 200, `${comp.status} ${comp.data?.message ?? ""}`);
  const [pr1, pr2] = await Promise.all([post(sa.jar, L("vorbereiten"), { json: { employeeId: staffEmp, month: prevMonth } }), post(sa.jar, L("vorbereiten"), { json: { employeeId: staffEmp, month: prevMonth } })]);
  const recCnt = await sqlRetry(`select count(*)::int n from public.payroll_records where employee_id = '${staffEmp}' and month = '${prevMonth}'`);
  check("CONCURRENT preparation: exactly one payroll record", pr1.status === 200 && pr2.status === 200 && recCnt[0]?.n === 1 && pr1.data?.id === pr2.data?.id, `${pr1.status}/${pr2.status} ${JSON.stringify(recCnt)}`);
  const recId = pr1.data?.id;
  const evilFormula = '=HYPERLINK("http://evilFormula.example","klick")';
  const bonus = await post(sa.jar, L("posten"), { json: { employeeId: staffEmp, month: prevMonth, kind: "leistungsbonus", amountCents: 10000, reason: evilFormula, internalNote: "E2E intern" } });
  check("bonus recorded (amount, period, reason)", bonus.status === 200, `${bonus.status} ${bonus.data?.message ?? ""}`);
  const ded = await post(sa.jar, L("posten"), { json: { employeeId: staffEmp, month: prevMonth, kind: "abzug", amountCents: 500, reason: "Abzug ohne Grundlage" } });
  check("deduction without legal basis refused", ded.status === 400, `${ded.status} ${ded.data?.message ?? ""}`);
  const selfItem = await post(sa.jar, L("posten-freigeben"), { json: { id: bonus.data?.id } });
  check("creator cannot approve their own item", selfItem.status === 409, `${selfItem.status} ${selfItem.data?.message ?? ""}`);
  const adItem = await post(ad.jar, L("posten-freigeben"), { json: { id: bonus.data?.id } });
  check("second person approves the item", adItem.status === 200, `${adItem.status} ${adItem.data?.message ?? ""}`);
  const sub = await post(sa.jar, L("einreichen"), { json: { id: recId } });
  check("payroll submitted for review", sub.status === 200, `${sub.status} ${sub.data?.message ?? ""}`);
  const selfApp = await post(sa.jar, L("freigeben"), { json: { id: recId } });
  check("preparer cannot approve (four-eyes)", selfApp.status === 409, `${selfApp.status} ${selfApp.data?.message ?? ""}`);
  const app1 = await post(ad.jar, L("freigeben"), { json: { id: recId } });
  check("first approval by a second person (dual approval stays in review)", app1.status === 200 && app1.data?.status === "in_pruefung", `${app1.status} ${JSON.stringify(app1.data)}`);
  const adCfg = await post(ad.jar, L("einstellungen"), { json: { dualApproval: true, singleAdminMode: true, singleAdminReason: "E2E nur zwei Personen", hourlyPayCredited: true } });
  check("only the owner changes approval rules", adCfg.status === 403, String(adCfg.status));
  const saCfg = await post(sa.jar, L("einstellungen"), { json: { dualApproval: true, singleAdminMode: true, singleAdminReason: "E2E: keine dritte berechtigte Person", hourlyPayCredited: true } });
  check("owner enables the audited single-admin mode", saCfg.status === 200, `${saCfg.status} ${saCfg.data?.message ?? ""}`);
  const app2 = await post(sa.jar, L("freigeben"), { json: { id: recId, note: "E2E Einzelfreigabe nach Prüfung" } });
  check("second approval in single-admin mode (MFA + justification)", app2.status === 200 && app2.data?.status === "freigegeben", `${app2.status} ${JSON.stringify(app2.data)}`);
  const fin = await post(sa.jar, L("abschliessen"), { json: { id: recId } });
  check("payroll finalized", fin.status === 200, `${fin.status} ${fin.data?.message ?? ""}`);
  const afterFin = await post(sa.jar, L("vorbereiten"), { json: { employeeId: staffEmp, month: prevMonth } });
  check("finalized payroll is not recalculated", afterFin.status === 409, String(afterFin.status));
  const finRow = await sqlRetry(`select preliminary_gross_cents::int g, gross_items_cents::int b, status::text s from public.payroll_records where id = '${recId}'`);
  check("preliminary gross = bonus (no hours), status abgeschlossen", finRow[0]?.g === 10000 && finRow[0]?.b === 10000 && finRow[0]?.s === "abgeschlossen", JSON.stringify(finRow));
  const csvItems = await get(sa.jar, `/api/lohn/export?art=posten&format=csv&monat=${prevMonth}`);
  check("CSV export neutralises formula injection", csvItems.status === 200 && csvItems.text.includes(`"'=HYPERLINK`) && !csvItems.text.includes(`;"=HYPERLINK`), `${csvItems.status} ${csvItems.text.slice(0, 120)}`);
  const xr = await fetch(`${APP}/api/lohn/export?art=posten&format=xlsx&monat=${prevMonth}`, { headers: { cookie: sa.jar.header(), "user-agent": UA_DESKTOP } });
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await xr.arrayBuffer()));
  const cells = []; wb.worksheets[0].eachRow((row) => row.eachCell((c) => cells.push(c.value)));
  check("Excel export neutralises formula injection (no formula cells)", xr.status === 200 && cells.some((v) => typeof v === "string" && v.startsWith("'=HYPERLINK")) && !cells.some((v) => v && typeof v === "object" && "formula" in v), `${xr.status} ${cells.length}`);
  const pdfAdm = await fetch(`${APP}/api/lohn/export?art=monat&format=pdf&monat=${prevMonth}`, { headers: { cookie: sa.jar.header(), "user-agent": UA_DESKTOP } });
  const pdfHead = Buffer.from(await pdfAdm.arrayBuffer()).subarray(0, 5).toString("latin1");
  check("PDF monthly report generated on demand", pdfAdm.status === 200 && pdfHead === "%PDF-", `${pdfAdm.status} ${pdfHead}`);
  const stBefore = await get(st5, `/api/lohn/export?art=mitarbeiter&format=pdf&monat=${prevMonth}&mitarbeiter=${staffEmp}`);
  check("staff see nothing before release", stBefore.status === 404, String(stBefore.status));
  const rel = await post(sa.jar, L("mitarbeiter-freigeben"), { json: { id: recId } });
  check("summary released to the employee", rel.status === 200, String(rel.status));
  const stPage9 = await get(st5, "/staff/compensation", { ua: UA_MOBILE });
  check("staff page (mobile): own released summary, marked as not a payslip, no internal note", stPage9.status === 200 && stPage9.text.includes("Keine Lohnabrechnung") && stPage9.text.includes("100,00 €") && !stPage9.text.includes("E2E intern"), String(stPage9.status));
  const stPdf = await fetch(`${APP}/api/lohn/export?art=mitarbeiter&format=pdf&monat=${prevMonth}&mitarbeiter=${staffEmp}`, { headers: { cookie: st5.header(), "user-agent": UA_DESKTOP } });
  check("staff download their own summary (PDF)", stPdf.status === 200 && Buffer.from(await stPdf.arrayBuffer()).subarray(0, 5).toString("latin1") === "%PDF-", String(stPdf.status));
  const stOther = await get(st5, `/api/lohn/export?art=mitarbeiter&format=pdf&monat=${prevMonth}&mitarbeiter=${c2.data?.id}`);
  check("staff cannot export colleagues", stOther.status === 403, String(stOther.status));
  const stMonth = await get(st5, `/api/lohn/export?art=monat&format=csv&monat=${prevMonth}`);
  check("staff cannot export the monthly report", stMonth.status === 403, String(stMonth.status));
  const stRest = await rest(stTok5, "payroll_records?select=id");
  check("REST: staff read no payroll tables", Array.isArray(stRest.body) && stRest.body.length === 0, JSON.stringify(stRest.body).slice(0, 80));
  const hand = await get(sa.jar, `/api/lohn/export?art=uebergabe&format=csv&monat=${prevMonth}`);
  const handRow = await sqlRetry(`select status::text s from public.payroll_records where id = '${recId}'`);
  check("accountant handover (configurable columns) marks the record as exported", hand.status === 200 && hand.text.includes("Vorlaeufiges_Brutto") && handRow[0]?.s === "exportiert", `${hand.status} ${JSON.stringify(handRow)}`);
  const logs = await sqlRetry(`select count(*)::int n from audit.access_log where action = 'payroll_export' and occurred_at >= '${runInfo.startedAt}'::timestamptz`);
  check("every payroll export is recorded", logs[0]?.n >= 6, JSON.stringify(logs));
  const reopenAcc = await post(sa.jar, Z("monat-oeffnen"), { json: { employeeId: staffEmp, month: prevMonth, reason: "E2E Nachtrag nach Lohnabschluss" } });
  const flag = await sqlRetry(`select review_required r from public.payroll_records where id = '${recId}'`);
  check("reopening the working-time account flags the finalized payroll for review", reopenAcc.status === 200 && flag[0]?.r === true, `${reopenAcc.status} ${JSON.stringify(flag)}`);
  const pgPay = await get(sa.jar, `/admin/payroll?monat=${prevMonth.slice(0, 7)}&mitarbeiter=${staffEmp}`);
  check("admin payroll page with real data (overview, detail, legal notice)", pgPay.status === 200 && pgPay.text.includes("Lohnvorbereitung – keine Lohnabrechnung") && pgPay.text.includes("Vorläufiges Bruttoentgelt"), String(pgPay.status));

  // ------------------------------------------------------------------ Step 10
  section("Step 10: notifications, messages, announcements, e-mail outbox");
  await assertClock("step 10");
  const K = (a) => `/api/kommunikation/${a}`;
  const anonStatus = await get(new Jar(), "/api/kommunikation/status");
  check("sync endpoint requires a session", anonStatus.status === 401 || anonStatus.status === 403, String(anonStatus.status));
  const stStatus = await get(st5, "/api/kommunikation/status");
  check("sync endpoint: counters in one call, never cached", stStatus.status === 200 && typeof stStatus.data?.status?.unread === "number" && /no-store/.test(stStatus.cacheControl), `${stStatus.status} ${stStatus.cacheControl}`);
  const stList = await post(st5, K("liste"), { json: { limit: 50 } });
  const stTitles = (stList.data?.items ?? []).map((n) => n.title);
  check("staff received notifications from earlier steps (assignment, correction, schedule, payroll release)",
    stList.status === 200 && stTitles.includes("Termin zugewiesen") && stTitles.includes("Korrektur genehmigt") && stTitles.includes("Dienstplan geändert") && stTitles.includes("Vergütungsübersicht verfügbar"),
    stTitles.slice(0, 12).join(" | "));
  check("no amounts or personal details in staff notifications", !JSON.stringify(stList.data?.items ?? []).includes("€") && !JSON.stringify(stList.data?.items ?? []).includes("0611"), "");
  const saList = await post(sa.jar, K("liste"), { json: { limit: 50 } });
  const saTitles = (saList.data?.items ?? []).map((n) => n.title);
  check("admin received request, application and correction notifications", saTitles.includes("Neue Terminanfrage") && saTitles.includes("Neue Bewerbung") && saTitles.includes("Korrekturantrag Zeiterfassung"), saTitles.slice(0, 12).join(" | "));
  const saIds = await sqlRetry(`select array_agg(id)::text ids from public.notifications where user_id = '${ids.sa}' and read_at is null`);
  const foreignMark = await post(st5, K("gelesen"), { json: { ids: (saIds[0]?.ids ?? "{}").replace(/[{}]/g, "").split(",").filter(Boolean).map(Number).slice(0, 50) } });
  const saUnread = await sqlRetry(`select count(*)::int n from public.notifications where user_id = '${ids.sa}' and read_at is null`);
  check("staff cannot mark someone else's notifications as read", foreignMark.status === 200 && foreignMark.data?.count === 0 && saUnread[0]?.n > 0, `${foreignMark.status} ${JSON.stringify(foreignMark.data)} ${JSON.stringify(saUnread)}`);
  const conv10 = await post(st5, K("starten"), { json: { userId: ids.sa } });
  check("staff starts a conversation with the salon management", conv10.status === 200 && conv10.data?.conversationId, `${conv10.status} ${conv10.data?.message ?? ""}`);
  const xss = "<script>alert('x')</script><img src=x onerror=alert(1)> Hallo";
  const sent = await post(st5, K("senden"), { json: { conversationId: conv10.data?.conversationId, body: xss } });
  check("message sent", sent.status === 200, `${sent.status} ${sent.data?.message ?? ""}`);
  const saConv = await post(sa.jar, K("starten"), { json: { userId: ids.admin } });
  const forged = await post(st5, K("senden"), { json: { conversationId: saConv.data?.conversationId, body: "eingeschleust" } });
  check("no posting into foreign conversations (403)", saConv.status === 200 && forged.status === 403, `${saConv.status}/${forged.status}`);
  const foreignThread = await post(st5, K("verlauf"), { json: { conversationId: saConv.data?.conversationId } });
  check("foreign conversation history returns nothing", foreignThread.status === 200 && Array.isArray(foreignThread.data?.messages) && foreignThread.data.messages.length === 0, JSON.stringify(foreignThread.data).slice(0, 80));
  const saMsgNote = await sqlRetry(`select count(*)::int n, bool_and(body is null) nobody from public.notifications where user_id = '${ids.sa}' and category = 'nachrichten'`);
  check("recipient notified without message content", saMsgNote[0]?.n >= 1 && saMsgNote[0]?.nobody === true, JSON.stringify(saMsgNote));
  const pgThread = await get(sa.jar, `/admin/nachrichten?bereich=nachrichten&gespraech=${conv10.data?.conversationId}`);
  check("conversation page renders the message as escaped text (no XSS)", pgThread.status === 200 && pgThread.text.includes("Hallo") && !pgThread.text.includes("<script>alert('x')</script>") && !pgThread.text.includes("<img src=x onerror"), String(pgThread.status));
  const stAnn = await post(st5, K("ankuendigung-speichern"), { json: { title: "X", body: "Y", audience: "alle", selected: [], requiresAck: false } });
  check("staff cannot create announcements (403)", stAnn.status === 403, String(stAnn.status));
  const ann = await post(sa.jar, K("ankuendigung-speichern"), { json: { title: `E2E Hygieneregeln ${RUN}`, body: "Bitte lesen und bestätigen.", audience: "alle", selected: [], requiresAck: true } });
  const pub = await post(sa.jar, K("ankuendigung-veroeffentlichen"), { json: { id: ann.data?.id } });
  check("announcement published to all active accounts", ann.status === 200 && pub.status === 200 && pub.data?.recipients >= 2, `${ann.status}/${pub.status} ${JSON.stringify(pub.data)}`);
  const pgAnn = await get(st5, "/staff/ankuendigungen", { ua: UA_MOBILE });
  check("staff (mobile) see the announcement with acknowledgement request", pgAnn.status === 200 && pgAnn.text.includes(`E2E Hygieneregeln ${RUN}`) && pgAnn.text.includes("bestätigen"), String(pgAnn.status));
  const ack = await post(st5, K("ankuendigung-gelesen"), { json: { id: ann.data?.id, acknowledge: true } });
  const st2 = await get(st5, "/api/kommunikation/status");
  check("explicit acknowledgement recorded", ack.status === 200 && st2.data?.status?.ackPending === 0, `${ack.status} ${JSON.stringify(st2.data)}`);
  const ackRow = await sqlRetry(`select count(*)::int n from public.announcement_recipients where announcement_id = '${ann.data?.id}' and acknowledged_at is not null`);
  check("acknowledgement overview has exactly one confirmation", ackRow[0]?.n === 1, JSON.stringify(ackRow));
  const cron = await post(new Jar(), "/api/cron/email", { json: {} });
  check("e-mail worker refuses without secret/configuration", cron.status === 401 || cron.status === 503, String(cron.status));
  const outbox = await sqlRetry(`select count(*)::int n, (select enabled from public.email_settings) enabled from public.email_outbox`);
  check("e-mail disabled: nothing queued, nothing sent", outbox[0]?.n === 0 && outbox[0]?.enabled === false, JSON.stringify(outbox));
  const pgMail = await get(sa.jar, "/admin/nachrichten?bereich=email");
  check("admin e-mail status page (disabled, quotas shown)", pgMail.status === 200 && pgMail.text.includes("Deaktiviert") && pgMail.text.includes("3.000/Monat"), String(pgMail.status));
  const pgStMsg = await get(st5, "/staff/nachrichten", { ua: UA_MOBILE });
  check("staff notification centre (mobile)", pgStMsg.status === 200 && pgStMsg.text.includes("Benachrichtigungen"), String(pgStMsg.status));
  const stAdminTab = await get(st5, "/staff/nachrichten?bereich=email");
  check("staff never get the admin e-mail area", stAdminTab.status === 200 && !stAdminTab.text.includes("E-Mail-Versand"), String(stAdminTab.status));

  // ------------------------------------------------------------------ Step 11
  {
  section("Step 11: settings, roles, breaks, documents, reports, CMS, media");
  await assertClock("step 11");
  const V = (a) => `/api/verwaltung/${a}`, W = (a) => `/api/website/${a}`;
  const sharp = (await import("sharp")).default;
  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#808080" } }).png().toBuffer();
  const pdfOk = Buffer.from("%PDF-1.4\n1 0 obj<< /Type /Catalog >>endobj\ntrailer<< /Root 1 0 R >>\n%%EOF\n");
  const pdfActive = Buffer.from("%PDF-1.4\n1 0 obj<< /Type /Catalog /OpenAction 2 0 R >>endobj\n2 0 obj<< /S /JavaScript /JS (app.alert(1)) >>endobj\n%%EOF\n");
  async function form(jar, path, fields, files = {}, method = "POST") {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, String(v));
    for (const [k, f] of Object.entries(files)) fd.set(k, new Blob([f.bytes], { type: f.type }), f.name);
    const res = await fetch(APP + path, { method, headers: { "user-agent": UA_DESKTOP, cookie: jar.header(), origin: ORIGIN }, body: method === "POST" ? fd : undefined, redirect: "manual" });
    jar.store(res);
    const text = await res.text();
    let data = null; try { data = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, data, text };
  }
  // stale-while-revalidate: the first request after a change may still serve the old page
  const pageFreshness = [];
  const fresh = async (path) => { let r; for (let i = 0; i < 4; i++) { r = await get(new Jar(), path); await new Promise((x) => setTimeout(x, 700)); } return r; };

  // settings (live data, permissions, validation)
  const pgSet = await get(sa.jar, "/admin/settings");
  check("settings page shows real database values (no demo banner)", pgSet.status === 200 && pgSet.text.includes("Salon &amp; Standorte") && pgSet.text.includes("Rheinstraße 33") && !pgSet.text.includes("Einstellungsmasken als Vorschau"), String(pgSet.status));
  const stSet = await post(st5, V("salon"), { json: { name: "X" } });
  check("staff cannot change salon settings (403)", stSet.status === 403, String(stSet.status));
  const badHours = await post(sa.jar, V("oeffnungszeiten"), { json: { locationId: runInfo.defaultLocation, days: Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, intervals: i === 1 ? [{ opens: "09:00", closes: "13:00" }, { opens: "12:00", closes: "18:00" }] : [] })) } });
  const hoursAfter = await sqlRetry(`select count(*)::int n from public.opening_hours`);
  check("overlapping opening hours are refused with a German message; nothing changed", badHours.status === 400 && /überschneiden/.test(badHours.data?.message ?? "") && hoursAfter[0]?.n === 5, `${badHours.status} ${badHours.data?.message} ${JSON.stringify(hoursAfter)}`);
  const badSocial = await post(sa.jar, V("salon"), { json: { name: "Perfectly Hair by Gabriel", shortName: "Perfectly Hair", tagline: null, description: null, social: [{ label: "Böse", href: "javascript:alert(1)" }], bookingsEnabled: true, ownerName: null, vatId: null, chamber: null, registrationNumber: null } });
  check("unsafe social links are refused", badSocial.status === 400, String(badSocial.status));
  const loc11 = await post(sa.jar, V("standort"), { json: { slug: `e2e-filiale-${RUN.toLowerCase()}`.slice(0, 40), name: "E2E Filiale", street: null, postalCode: null, city: null, phoneDisplay: null, phoneE164: null, email: null, holidayRegion: "DE-HE", closedOnPublicHolidays: null, isActive: true } });
  const locBook = await sqlRetry(`select b.mode::text mode, (select count(*)::int from public.audience_booking_rules r where r.location_id = l.id) rules from public.locations l join public.booking_settings b on b.location_id = l.id where l.slug like 'e2e-filiale-%'`);
  check("a new location starts with safe booking defaults (request only)", loc11.status === 200 && locBook[0]?.mode === "REQUEST_ONLY" && locBook[0]?.rules === 3, `${loc11.status} ${loc11.data?.message ?? ""} ${JSON.stringify(locBook)}`);
  const stLoc = await post(st5, V("standort"), { json: { slug: "e2e-x", name: "X", street: null, postalCode: null, city: null, phoneDisplay: null, phoneE164: null, email: null, holidayRegion: null, closedOnPublicHolidays: null, isActive: true } });
  check("staff cannot create locations", stLoc.status === 403, String(stLoc.status));

  // users, roles, individual permissions
  const pgUsers = await get(sa.jar, "/admin/settings?bereich=benutzer");
  check("user overview lists accounts with role and second-factor state", pgUsers.status === 200 && pgUsers.text.includes(mail("staff")) && pgUsers.text.includes("2. Faktor eingerichtet"), String(pgUsers.status));
  const selfRole = await post(sa.jar, V("rolle"), { json: { userId: ids.sa, role: "admin", reason: "Selbst herabstufen" } });
  check("the own role cannot be changed (last super admin protected)", selfRole.status === 403, `${selfRole.status} ${selfRole.data?.message ?? ""}`);
  const esc = await post(sa.jar, V("recht"), { json: { userId: ids.staff, permission: "roles.manage", effect: "grant", reason: "Eskalationsversuch" } });
  check("super-admin-only rights can never be granted to a person", esc.status === 403, `${esc.status} ${esc.data?.message ?? ""}`);
  const grant = await post(sa.jar, V("recht"), { json: { userId: ids.staff, permission: "reports.view", effect: "grant", reason: "E2E: Berichte testweise" } });
  const stRep = await get(st5, `/api/berichte?art=termine&von=2026-01-01&bis=2026-12-31`);
  check("a sensitive individual grant stays ineffective without the second factor", grant.status === 200 && (stRep.status === 403 || stRep.status === 401), `${grant.status}/${stRep.status}`);
  const stOwn = await post(st5, V("recht"), { json: { userId: ids.staff, permission: "reports.view", effect: "grant", reason: "selbst erteilen" } });
  check("staff cannot change permissions (403)", stOwn.status === 403, String(stOwn.status));
  const hist = await post(sa.jar, V("verlauf"), { json: { userId: ids.staff } });
  check("permission history shows the change with reason", hist.status === 200 && JSON.stringify(hist.data?.rows ?? []).includes("E2E: Berichte testweise"), `${hist.status} ${JSON.stringify(hist.data).slice(0, 120)}`);
  const reset = await post(sa.jar, V("recht"), { json: { userId: ids.staff, permission: "reports.view", effect: null, reason: "E2E: zurück zum Standard" } });
  const ov = await sqlRetry(`select count(*)::int n from public.profile_permission_overrides where profile_id = '${ids.staff}'`);
  check("override removed again (back to role default)", reset.status === 200 && ov[0]?.n === 0, JSON.stringify(ov));

  // planned breaks + conflict with a confirmed appointment
  const tue = await sqlRetry(`with b as (select greatest(private.salon_today() + 7, '2027-01-04'::date) d0) select (d0 + ((2 - extract(isodow from d0)::int + 7) % 7))::text d, private.salon_today()::text t, (private.salon_today() + 2)::text soon, (private.salon_today() - 180)::text past from b`);
  await sqlRetry(`insert into public.appointments (customer_name, audience, employee_id, status, source, starts_at, ends_at)
    values ('E2E Pause', 'damen', '${staffEmp}', 'confirmed', 'telefon', private.local_to_utc('${tue[0].d}', '14:00', 'Europe/Berlin'), private.local_to_utc('${tue[0].d}', '14:30', 'Europe/Berlin'))`);
  const week = (brk) => [1, 2, 3, 4, 5, 6].map((wd) => ({ weekday: wd, starts: "09:00", ends: "18:00", breakMinutes: 0, breaks: brk }));
  const conflict = await post(sa.jar, P("dienstplan"), { json: { id: staffEmp, validFrom: "2027-01-04", shifts: week([{ starts: "14:00", ends: "14:30" }]) } });
  check("a planned break over a confirmed appointment is refused and the appointment listed", conflict.status === 409 && conflict.data?.code === "KONFLIKT" && (conflict.data?.conflicts ?? []).length >= 1, `${conflict.status} ${JSON.stringify(conflict.data).slice(0, 160)}`);
  const keep = await post(sa.jar, P("dienstplan"), { json: { id: staffEmp, validFrom: "2027-01-04", shifts: week([{ starts: "12:00", ends: "12:30" }, { starts: "14:00", ends: "14:30" }]), resolution: "termine_beibehalten" } });
  const kept = await sqlRetry(`select count(*)::int n from audit.access_log where action = 'plan_conflict_kept' and record_id = '${staffEmp}' and occurred_at >= '${runInfo.startedAt}'`);
  check("explicit resolution saves the plan, keeps the appointment and is logged", keep.status === 200 && kept[0]?.n >= 1, `${keep.status} ${keep.data?.message ?? ""} ${JSON.stringify(kept)}`);
  const excB = await post(sa.jar, P("ausnahme"), { json: { id: staffEmp, date: tue[0].soon, isDayOff: false, note: "E2E kurzer Tag", shifts: [{ starts: "10:00", ends: "16:00", breakMinutes: 0, breaks: [{ starts: "13:00", ends: "13:20" }] }], resolution: "termine_beibehalten" } });
  const pgSched = await get(st5, "/staff/schedule", { ua: UA_MOBILE });
  check("date exception with its own planned break; staff (mobile) see the exact break", excB.status === 200 && pgSched.status === 200 && pgSched.text.includes("Pause 13:00 – 13:20"), `${excB.status} ${excB.data?.message ?? ""} ${pgSched.status}`);
  const brkOut = await post(sa.jar, P("dienstplan"), { json: { id: staffEmp, validFrom: "2027-01-04", shifts: week([{ starts: "08:00", ends: "08:30" }]) } });
  check("a break outside the shift is refused", brkOut.status === 400 || brkOut.status === 409, `${brkOut.status} ${brkOut.data?.message ?? ""}`);

  // documents, photo, team profile
  const up1 = await form(sa.jar, "/api/personal/dokument", { employeeId: staffEmp, kind: "vertrag", title: "E2E Arbeitsvertrag", shared: "1" }, { file: { bytes: pdfOk, type: "application/pdf", name: "vertrag.pdf" } });
  const up2 = await form(sa.jar, "/api/personal/dokument", { employeeId: staffEmp, kind: "sonstiges", title: "E2E Intern", shared: "0" }, { file: { bytes: pdfOk, type: "application/pdf", name: "intern.pdf" } });
  check("manager uploads private documents", up1.status === 201 && up2.status === 201, `${up1.status}/${up2.status} ${up1.data?.message ?? ""}`);
  const act = await form(sa.jar, "/api/personal/dokument", { employeeId: staffEmp, kind: "sonstiges", title: "E2E Aktiv", shared: "0" }, { file: { bytes: pdfActive, type: "application/pdf", name: "aktiv.pdf" } });
  const fake = await form(sa.jar, "/api/personal/dokument", { employeeId: staffEmp, kind: "sonstiges", title: "E2E Fake", shared: "0" }, { file: { bytes: Buffer.from("MZ not a pdf"), type: "application/pdf", name: "fake.pdf" } });
  check("active PDFs and disguised files are refused", act.status === 400 && fake.status === 400, `${act.status}/${fake.status}`);
  const stUp = await form(st5, "/api/personal/dokument", { employeeId: staffEmp, kind: "vertrag", title: "E2E Selbst", shared: "1" }, { file: { bytes: pdfOk, type: "application/pdf", name: "x.pdf" } });
  check("staff cannot upload HR documents", stUp.status === 403, String(stUp.status));
  const docs = await sqlRetry(`select id, title from public.employee_documents where employee_id = '${staffEmp}' and title like 'E2E %' order by title`);
  const dShared = docs.find((d) => d.title === "E2E Arbeitsvertrag"), dPriv = docs.find((d) => d.title === "E2E Intern");
  const dl = await get(st5, `/api/personal/dokument?id=${dShared?.id}`);
  const loc = dl.headers.get("location") ?? "";
  const dlBytes = loc ? Buffer.from(await (await fetch(loc)).arrayBuffer()) : Buffer.alloc(0);
  check("the employee downloads a shared document via a short signed link", dl.status === 303 && /\/storage\/v1\/object\/sign\/hr-documents\//.test(loc) && dlBytes.equals(pdfOk), `${dl.status}`);
  const dlPriv = await get(st5, `/api/personal/dokument?id=${dPriv?.id}`);
  check("unshared documents stay closed for the employee", dlPriv.status === 403, String(dlPriv.status));
  const pgDocs = await get(st5, "/staff/dokumente", { ua: UA_MOBILE });
  check("staff (mobile) document list shows only shared documents", pgDocs.status === 200 && pgDocs.text.includes("E2E Arbeitsvertrag") && !pgDocs.text.includes("E2E Intern"), String(pgDocs.status));
  const accLog = await post(sa.jar, P("dokument-protokoll"), { json: { id: staffEmp } });
  check("document access history records the download", accLog.status === 200 && (accLog.data?.rows ?? []).some((r) => r.action === "document_download"), JSON.stringify(accLog.data).slice(0, 120));
  const delEarly = await post(sa.jar, P("dokument-loeschen"), { json: { documentId: dPriv?.id, reason: "E2E Testdaten entfernen" } });
  check("documents must be archived before deletion", delEarly.status === 409, `${delEarly.status} ${delEarly.data?.message ?? ""}`);
  for (const d of docs) {
    await post(sa.jar, P("dokument-archivieren"), { json: { documentId: d.id, archived: true } });
    await post(sa.jar, P("dokument-loeschen"), { json: { documentId: d.id, reason: "E2E Testdaten entfernen" } });
  }
  const docLeft = await sqlRetry(`select (select count(*)::int from public.employee_documents where employee_id = '${staffEmp}') rows, (select count(*)::int from storage.objects where bucket_id = 'hr-documents') files`);
  check("archived documents deleted with reason: rows and files removed", docLeft[0]?.rows === 0 && docLeft[0]?.files === 0, JSON.stringify(docLeft));
  const ph = await form(sa.jar, "/api/personal/foto", { employeeId: staffEmp }, { file: { bytes: png, type: "image/png", name: "foto.png" } });
  const phGet = await get(st5, `/api/personal/foto?employeeId=${staffEmp}`);
  const phMeta = await sqlRetry(`select photo_path from public.employees where id = '${staffEmp}'`);
  check("internal photo: re-encoded WebP in the private bucket, visible to the employee via signed link", ph.status === 201 && /\.webp$/.test(phMeta[0]?.photo_path ?? "") && phGet.status === 303, `${ph.status}/${phGet.status} ${ph.data?.message ?? ""}`);
  const phDel = await form(sa.jar, `/api/personal/foto?employeeId=${staffEmp}`, {}, {}, "DELETE");
  const phLeft = await sqlRetry(`select count(*)::int n from storage.objects where bucket_id = 'employee-photos'`);
  check("photo removed again (file deleted)", phDel.status === 200 && phLeft[0]?.n === 0, `${phDel.status} ${JSON.stringify(phLeft)}`);
  const slug11 = `e2e-${RUN.toLowerCase()}`.slice(0, 40);
  const profile = (consentAt, name = "E2E Profil") => ({ id: staffEmp, slug: slug11, displayName: name, roleLabel: null, bio: null, specializations: [], photoMediaId: null, sortOrder: 0, isVisible: true, isBookable: false, consentAt, consentNote: consentAt ? "E2E schriftlich" : null });
  const prof0 = await post(sa.jar, P("profil-speichern"), { json: profile("") });
  check("a team profile cannot be published without recorded consent", prof0.status === 400, `${prof0.status} ${prof0.data?.message ?? ""}`);
  const anonProfiles = () => fetch(`${SB_URL}/rest/v1/employee_public_profiles?select=display_name`, { headers: { apikey: PUB } }).then((r) => r.json()).catch(() => []);
  const prof1 = await post(sa.jar, P("profil-speichern"), { json: profile(tue[0].t) });
  const anon1 = JSON.stringify(await anonProfiles());
  const prof2 = await post(sa.jar, P("profil-speichern"), { json: { ...profile(""), isVisible: false } });
  const anon2 = JSON.stringify(await anonProfiles());
  check("with consent the profile is public; withdrawing consent unpublishes immediately", prof1.status === 200 && anon1.includes("E2E Profil") && prof2.status === 200 && !anon2.includes("E2E Profil"), `${prof1.status}/${prof2.status} ${prof1.data?.message ?? ""}`);
  const team = await get(new Jar(), "/team");
  check("the team page stays hidden until it is switched on", team.status === 404, String(team.status));

  // reports and exports
  const rJson = await get(sa.jar, `/api/berichte?art=termine&von=${tue[0].past}&bis=${tue[0].d}`);
  check("appointment report from real data (estimated value clearly not revenue)", rJson.status === 200 && rJson.data?.report?.tables?.length >= 3 && JSON.stringify(rJson.data).includes("Kein Umsatz"), `${rJson.status} ${rJson.data?.message ?? ""}`);
  const dlx = (q) => fetch(`${APP}/api/berichte?${q}`, { headers: { cookie: sa.jar.header() } });
  const rCsv = await dlx(`art=mitarbeiter&von=${tue[0].past}&bis=${tue[0].d}&format=csv`), rXlsx = await dlx(`art=arbeitszeit&von=${tue[0].past}&bis=${tue[0].d}&format=xlsx`), rPdf = await dlx(`art=lohn&von=${tue[0].past}&bis=${tue[0].d}&format=pdf`);
  const csvText = await rCsv.text(), xb = Buffer.from(await rXlsx.arrayBuffer()), pb = Buffer.from(await rPdf.arrayBuffer());
  check("CSV, XLSX and PDF exports are generated on demand", rCsv.status === 200 && /text\/csv/.test(rCsv.headers.get("content-type") ?? "") && csvText.includes("Geschätzter Wert") && xb.subarray(0, 2).toString() === "PK" && pb.subarray(0, 5).toString() === "%PDF-" && /no-store/.test(rPdf.headers.get("cache-control") ?? ""), `${rCsv.status}/${rXlsx.status}/${rPdf.status}`);
  const expLog = await sqlRetry(`select count(*)::int n from audit.access_log where action = 'report_export' and occurred_at >= '${runInfo.startedAt}'`);
  check("every report export is logged", expLog[0]?.n >= 3, JSON.stringify(expLog));
  const rLong = await get(sa.jar, `/api/berichte?art=termine&von=2020-01-01&bis=${tue[0].d}`);
  const rBad = await get(sa.jar, `/api/berichte?art=geheim&von=2026-01-01&bis=2026-02-01`);
  check("report period limited to 12 months; unknown reports refused", rLong.status === 400 && rBad.status === 400, `${rLong.status}/${rBad.status}`);
  const pgComp = await get(st5, "/staff/compensation", { ua: UA_MOBILE });
  check("staff compensation history lists released versions", pgComp.status === 200 && pgComp.text.includes("Verlauf aller freigegebenen Fassungen"), String(pgComp.status));

  // services: publication toggles the public site (cache revalidation)
  const pgSvc = await get(sa.jar, "/admin/services");
  check("services page shows the real catalogue with price history access", pgSvc.status === 200 && pgSvc.text.includes("Conditioner") && pgSvc.text.includes("Preishistorie"), String(pgSvc.status));
  const condPrices = [{ audience: "damen", locationId: null, priceCents: 400, priceIsFrom: true, kurz: null, mittel: null, lang: null, durationMin: null }];
  const histBefore = await sqlRetry(`select count(*)::int n from public.service_price_history where service_id = 'conditioner'`);
  const hide = await post(sa.jar, "/api/katalog/speichern", { json: { id: "conditioner", name: "Conditioner", description: null, status: "active", isVisible: false, isBookable: true, prices: condPrices } });
  const anonSvc = () => fetch(`${SB_URL}/rest/v1/services?select=id&id=eq.conditioner`, { headers: { apikey: PUB } }).then((x) => x.json()).catch(() => null);
  const restHidden = await anonSvc();
  const pubHidden = await fresh("/preise");
  const show = await post(sa.jar, "/api/katalog/speichern", { json: { id: "conditioner", name: "Conditioner", description: null, status: "active", isVisible: true, isBookable: true, prices: condPrices } });
  const restShown = await anonSvc();
  const pubShown = await fresh("/preise");
  const histAfter = await sqlRetry(`select count(*)::int n from public.service_price_history where service_id = 'conditioner'`);
  check("unpublishing a service removes it from the public data source; republishing restores it", hide.status === 200 && show.status === 200 && Array.isArray(restHidden) && restHidden.length === 0 && Array.isArray(restShown) && restShown.length === 1, `${hide.status}/${show.status} ${JSON.stringify(restHidden)}/${JSON.stringify(restShown)}`);
  pageFreshness.push(["price list after unpublishing", !pubHidden.text.includes("Conditioner") && pubShown.text.includes("Conditioner")]);
  check("an unchanged price writes no new price version", histBefore[0]?.n === histAfter[0]?.n, `${JSON.stringify(histBefore)} ${JSON.stringify(histAfter)}`);
  const stSvc = await post(st5, "/api/katalog/speichern", { json: { id: "conditioner", name: "X", description: null, status: "active", isVisible: false, isBookable: true, prices: [] } });
  check("staff cannot change the catalogue", stSvc.status === 403, String(stSvc.status));

  // CMS: drafts are invisible, preview only for admins, publication + rollback, protections
  const { siteSettings: baseSettings } = await import("../../src/content/data/business.ts");
  const { pages: basePages } = await import("../../src/content/data/pages.ts");
  const salon = structuredClone(basePages.find((p) => p.slug === "salon"));
  const stDraft = await post(st5, W("entwurf"), { json: { key: "page:salon", content: salon } });
  check("staff cannot edit website content (403)", stDraft.status === 403, String(stDraft.status));
  const marker = `E2E Entwurf ${RUN}`;
  salon.sections[0].eyebrow = `${marker} <script>alert('x')</script>`;
  const draft = await post(sa.jar, W("entwurf"), { json: { key: "page:salon", content: salon } });
  const pubSalon = await get(new Jar(), "/salon");
  check("draft saved; the public page is unchanged", draft.status === 200 && pubSalon.status === 200 && !pubSalon.text.includes(marker), `${draft.status} ${draft.data?.message ?? ""}`);
  const prevAdmin = await get(sa.jar, "/vorschau/salon");
  check("preview shows the draft to the administrator, escaped (no XSS)", prevAdmin.status === 200 && prevAdmin.text.includes(marker) && !prevAdmin.text.includes("<script>alert('x')</script>"), String(prevAdmin.status));
  const prevStaff = await get(st5, "/vorschau/salon"), prevAnon = await get(new Jar(), "/vorschau/salon");
  check("staff and the public never see drafts in the preview", !prevStaff.text.includes(marker) && !prevAnon.text.includes(marker), `${prevStaff.status}/${prevAnon.status}`);
  const anonDraft = await fetch(`${SB_URL}/rest/v1/site_content?select=draft`, { headers: { apikey: PUB } });
  check("REST: the public can never read draft columns", anonDraft.status === 401 || anonDraft.status === 403, String(anonDraft.status));
  const evil = structuredClone(salon); evil.sections[0].ctas[0].href = "javascript:alert(1)";
  const swap = structuredClone(salon); swap.sections = [swap.sections[1], swap.sections[0], ...swap.sections.slice(2)];
  const unk = structuredClone(salon); unk.sections[0].imageId = "gibt-es-nicht";
  const evilR = await post(sa.jar, W("entwurf"), { json: { key: "page:salon", content: evil } });
  const swapR = await post(sa.jar, W("entwurf"), { json: { key: "page:salon", content: swap } });
  const unkR = await post(sa.jar, W("entwurf"), { json: { key: "page:salon", content: unk } });
  check("unsafe links, changed layout and unknown images are refused", evilR.status === 400 && swapR.status === 400 && unkR.status === 400, `${evilR.status}/${swapR.status}/${unkR.status}`);
  const pubR = await post(sa.jar, W("veroeffentlichen"), { json: { key: "page:salon", note: "E2E" } });
  const pubSalon2 = await fresh("/salon");
  const pubDoc = await fetch(`${SB_URL}/rest/v1/site_content?select=published&key=eq.page:salon`, { headers: { apikey: PUB } }).then((x) => x.json()).catch(() => []);
  check("publication creates version 1 and makes exactly that content public; page output never contains raw script", pubR.status === 200 && pubR.data?.version === 1 && JSON.stringify(pubDoc).includes(marker) && !pubSalon2.text.includes("<script>alert('x')</script>"), `${pubR.status} ${pubR.data?.message ?? ""}`);
  pageFreshness.push(["salon page after publication", pubSalon2.text.includes(marker)]);
  await post(sa.jar, W("entwurf"), { json: { key: "page:salon", content: basePages.find((p) => p.slug === "salon") } });
  await post(sa.jar, W("veroeffentlichen"), { json: { key: "page:salon", note: "E2E zurück" } });
  const restore = await post(sa.jar, W("wiederherstellen"), { json: { key: "page:salon", version: 1 } });
  const restored = await sqlRetry(`select (draft::text like '%E2E Entwurf%') has from public.site_content where key = 'page:salon'`);
  await post(sa.jar, W("verwerfen"), { json: { key: "page:salon" } });
  const pubSalon3 = await fresh("/salon");
  const liveDoc = await fetch(`${SB_URL}/rest/v1/site_content?select=published&key=eq.page:salon`, { headers: { apikey: PUB } }).then((x) => x.json()).catch(() => []);
  check("rollback brings an earlier version back as a draft; the original content is the published version again", restore.status === 200 && restored[0]?.has === true && Array.isArray(liveDoc) && liveDoc.length === 1 && !JSON.stringify(liveDoc).includes(marker), `${restore.status} ${JSON.stringify(restored)}`);
  pageFreshness.push(["salon page after rollback", !pubSalon3.text.includes(marker)]);
  await post(sa.jar, W("entwurf"), { json: { key: "page:impressum", content: basePages.find((p) => p.slug === "impressum") } });
  const impPub = await post(sa.jar, W("veroeffentlichen"), { json: { key: "page:impressum" } });
  check("legal pages are not published without the confirmed legal review", impPub.status === 400, `${impPub.status} ${impPub.data?.message ?? ""}`);
  await post(sa.jar, W("verwerfen"), { json: { key: "page:impressum" } });
  const tag = `E2E Fusszeile ${RUN}`;
  const set11 = await post(sa.jar, W("entwurf"), { json: { key: "site:settings", content: { ...baseSettings, footerTagline: tag } } });
  const setPub = await post(sa.jar, W("veroeffentlichen"), { json: { key: "site:settings" } });
  const home = await fresh("/");
  await post(sa.jar, W("entwurf"), { json: { key: "site:settings", content: baseSettings } });
  await post(sa.jar, W("veroeffentlichen"), { json: { key: "site:settings" } });
  const home2 = await fresh("/");
  const setDoc = await fetch(`${SB_URL}/rest/v1/site_content?select=published&key=eq.site:settings`, { headers: { apikey: PUB } }).then((x) => x.json()).catch(() => []);
  check("site settings: publication and restoration of the original are stored as public versions", set11.status === 200 && setPub.status === 200 && !JSON.stringify(setDoc).includes(tag), `${set11.status}/${setPub.status} ${set11.data?.message ?? ""}`);
  pageFreshness.push(["footer on the home page after publication", home.text.includes(tag) && !home2.text.includes(tag)]);
  // Page freshness after on-demand revalidation cannot be measured reliably while the app runs
  // under the corrected TEST CLOCK (the dev PC's OS clock is VPN-skewed; Next mixes Date with OS
  // timestamps). It was verified separately on the production build with a consistent clock
  // (docs §25.9). Reported here for information only, never counted as pass/fail.
  console.log("page freshness under the test clock (informational):", JSON.stringify(pageFreshness));

  // media library
  const mid = `e2e-bild-${RUN.toLowerCase()}`.slice(0, 40);
  const mUp = await form(sa.jar, "/api/website/medien", { id: mid, alt: "E2E Testbild Salon" }, { file: { bytes: png, type: "image/png", name: "bild.png" } });
  const mRow = await sqlRetry(`select storage_path, mime_type from public.media_assets where id = '${mid}'`);
  const mPublic = mRow[0] ? await fetch(`${SB_URL}/storage/v1/object/public/website-media/${mRow[0].storage_path}`) : null;
  check("website image uploaded, converted to WebP and publicly reachable", mUp.status === 201 && mRow[0]?.mime_type === "image/webp" && mPublic?.status === 200 && /image\/webp/.test(mPublic?.headers.get("content-type") ?? ""), `${mUp.status} ${mUp.data?.message ?? ""} ${mPublic?.status}`);
  const mBad = await form(sa.jar, "/api/website/medien", { id: `${mid}-x`, alt: "Kaputt" }, { file: { bytes: Buffer.from("<svg onload=alert(1)>"), type: "image/png", name: "x.png" } });
  check("invalid or disguised images are refused (no SVG/script)", mBad.status === 400, String(mBad.status));
  const stMedia = await form(st5, "/api/website/medien", { id: `${mid}-s`, alt: "Staff" }, { file: { bytes: png, type: "image/png", name: "s.png" } });
  check("staff cannot upload website media", stMedia.status === 403, String(stMedia.status));
  const galDraft = await post(sa.jar, W("entwurf"), { json: { key: "gallery", content: [{ id: "e2e-galerie", imageId: mid, group: "salon", ratio: "portrait", caption: null, collection: "portfolio", order: 1, visible: true }] } });
  const delUsed = await post(sa.jar, W("medium-loeschen"), { json: { id: mid } });
  check("images in use (even in drafts) cannot be deleted", galDraft.status === 200 && delUsed.status === 409, `${galDraft.status}/${delUsed.status} ${galDraft.data?.message ?? ""}`);
  await post(sa.jar, W("verwerfen"), { json: { key: "gallery" } });
  const delOk = await post(sa.jar, W("medium-loeschen"), { json: { id: mid } });
  const mLeft = await sqlRetry(`select (select count(*)::int from public.media_assets) rows, (select count(*)::int from storage.objects where bucket_id = 'website-media') files`);
  check("unused image deleted: row and file removed", delOk.status === 200 && mLeft[0]?.rows === 0 && mLeft[0]?.files === 0, `${delOk.status} ${JSON.stringify(mLeft)}`);
  const pgWeb = await get(sa.jar, "/admin/website?bereich=medien", { ua: UA_MOBILE });
  check("website CMS (mobile) shows storage usage against the free quota", pgWeb.status === 200 && pgWeb.text.includes("von 1024 MB"), String(pgWeb.status));
  for (const path of ["/admin/settings?bereich=zeiten", "/admin/settings?bereich=buchung", "/admin/settings?bereich=datenschutz", "/admin/settings?bereich=personal", "/admin/settings?bereich=regeln", "/admin/website", "/admin/services", "/admin/reports"]) {
    const r = await get(sa.jar, path, { ua: UA_MOBILE });
    check(`live page without demo data: ${path}`, r.status === 200 && !/>DEMO</.test(r.text) && !r.text.includes("Demonstrationsdaten"), String(r.status));
  }

  }

  // termination closes access, even for previously issued tokens
  const stRefresh5 = st5.session().refresh_token;
  const term = await post(sa.jar, P("beenden"), { json: { id: staffEmp, endDate: "2026-12-31", reason: "E2E Austritt" } });
  check("super admin terminates the employment", term.status === 200 && !term.data?.warning, `${term.status} ${JSON.stringify(term.data)}`);
  const e6 = await rest(stTok5, "employees?select=id");
  check("REST: old token of the terminated employee reads nothing", Array.isArray(e6.body) && e6.body.length === 0, JSON.stringify(e6.body).slice(0, 80));
  check("refresh token of the terminated employee no longer works", !(await refreshWorks(stRefresh5)));
  const termLogin = await login(mail("staff"), PW.staff);
  check("terminated employee cannot sign in", termLogin.r.redirect === "/anmelden?fehler=anmeldung", termLogin.r.redirect);
  const del = await rest(saTok, `employees?id=eq.${staffEmp}`, { method: "DELETE" });
  check("employees cannot be deleted through the API (archive only)", del.status >= 400 || (Array.isArray(del.body) && del.body.length === 0), String(del.status));
  const arch = await post(sa.jar, P("archivieren"), { json: { id: staffEmp } });
  check("terminated employee can be archived", arch.status === 200, `${arch.status} ${arch.data?.message ?? ""}`);
  void saMfa;
  check("server logged no Next.js render/prerender errors during the run", renderErrors.length === 0, renderErrors.slice(0, 2).join(" | "));
}

async function cleanup() {
  section("Clean-up");
  for (const s of servers) s.kill();
  if (!guard?.ok) { console.log("clean-up skipped: the production guard did not release this database (nothing was changed)"); return; }
  await assertTarget({ tool: "e2e-cleanup", mode: "cleanup", sql });
  const auditActions = await sqlRetry(`select action, count(*)::int as n from audit.log where occurred_at > now() - interval '2 hours' group by action order by action`).catch(() => []);
  console.log("audit entries written during the run (kept, immutable):", JSON.stringify(auditActions));
  const since = runInfo.startedAt ? `'${runInfo.startedAt}'::timestamptz` : "now()";
  const q = (v) => (v === null || v === undefined ? "null" : `'${String(v).replace(/'/g, "''")}'`);
  // Step 7: CV files go through the AUTHORISED path (super admin session + storage policy:
  // aborted submissions may be deleted) — never by SQL, never with the secret key.
  if (sweepJar && runInfo.startedAt) {
    try {
      const tok = sweepJar.session()?.access_token;
      const asAdmin = createClient(SB_URL, PUB, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${tok}` } } });
      const { data: apps } = await asAdmin.from("job_applications").select("id");
      for (const a of apps ?? []) {
        const { data: path } = await asAdmin.rpc("request_application_erasure", { p_id: a.id, p_reason: "E2E: Testdaten entfernen" });
        if (path) await asAdmin.storage.from("applications").remove([path]);
        const { error: eErr } = await asAdmin.rpc("erase_application", { p_id: a.id });
        if (eErr) console.log("CV clean-up fallback: erasure failed:", eErr.code);
      }
      for (let i = 0; i < 3; i++) {
        const { data, error } = await asAdmin.rpc("application_intake_cleanup");
        if (error) { console.log("CV clean-up fallback (admin session) failed:", error.code, String(error.message).slice(0, 120)); break; }
        const paths = data?.delete_paths ?? [];
        if (!paths.length) break;
        const { error: rmErr } = await asAdmin.storage.from("applications").remove(paths);
        if (rmErr) console.log("CV file removal failed:", rmErr.name);
      }
    } catch (e) { console.log("CV clean-up error:", String(e?.message ?? e).slice(0, 120)); }
  }
  const rsOrig = runInfo.recruitment;
  await sqlRetry(`do $$ begin
      perform private.assert_test_run_allowed('e2e-cleanup', false, '${guard.ref}');
      perform set_config('app.maintenance_allow_last_super_admin', 'on', true);
      perform set_config('app.maintenance_cleanup', 'on', true);
      delete from public.appointments where created_at >= ${runInfo.startedAt ? `'${runInfo.startedAt}'::timestamptz` : "now()"};
      delete from public.customers where created_at >= ${runInfo.startedAt ? `'${runInfo.startedAt}'::timestamptz` : "now()"};
      delete from public.job_applications where received_at >= ${since} or intake <> 'vollstaendig';
      delete from public.job_vacancies where created_at >= ${since};
      delete from private.cv_access_grants;
      delete from public.conversations where created_at >= ${since};
      delete from public.announcements where created_at >= ${since};
      delete from public.email_outbox where created_at >= ${since};
      perform set_config('app.audit_purge', 'on', true);
      delete from public.site_content_versions;
      delete from public.site_content;
      delete from public.media_assets;
      delete from public.privacy_notice_versions;
      delete from public.locations where slug like 'e2e-%';
      ${runInfo.payroll ? `update public.payroll_settings set dual_approval_required = ${runInfo.payroll.dual_approval_required}, single_admin_mode = ${runInfo.payroll.single_admin_mode},
        single_admin_reason = ${q(runInfo.payroll.single_admin_reason)}, hourly_pay_credited = ${runInfo.payroll.hourly_pay_credited}, single_admin_enabled_by = null, single_admin_enabled_at = null;` : ""}
      delete from private.cv_upload_slots;
      ${rsOrig ? `update public.recruitment_settings set unsolicited_enabled = ${rsOrig.unsolicited_enabled}, privacy_notice_version = ${q(rsOrig.privacy_notice_version)},
        retention_months = ${rsOrig.retention_months ?? "null"}, keep_on_file_months = ${rsOrig.keep_on_file_months ?? "null"},
        retention_approved_at = null, retention_approved_by = null;` : ""}
      ${runInfo.startedAt ? `update public.booking_settings set privacy_notice_version = ${q(runInfo.bookingPrivacy)}, staff_may_decide_own = true, staff_may_cancel_own = false;` : ""}
      delete from auth.users where email like 'e2e-%@example.com';
      delete from public.account_invitations where email like 'e2e-%@example.com';
      delete from public.employees where email like 'e2e-%@example.com';
      delete from private.auth_rate_limits;
      ${runInfo.bookingMode ? `update public.booking_settings set mode = '${runInfo.bookingMode}'::public.booking_mode;` : ""}
    end $$`);
  const left = await sqlRetry(`select (select count(*) from auth.users)::int users, (select count(*) from auth.identities)::int identities,
      (select count(*) from auth.sessions)::int sessions, (select count(*) from auth.refresh_tokens)::int refresh_tokens,
      (select count(*) from auth.mfa_factors)::int mfa_factors, (select count(*) from public.profiles)::int profiles,
      (select count(*) from public.employees)::int employees, (select count(*) from public.account_invitations)::int invitations,
      (select count(*) from public.profile_permission_overrides)::int overrides, (select count(*) from private.auth_rate_limits)::int rate_limits,
      (select count(*) from storage.objects where bucket_id in ('hr-documents', 'employee-photos'))::int storage_objects,
      (select count(*) from public.leave_requests)::int leave_requests, (select count(*) from public.work_schedules)::int schedules,
      (select count(*) from public.customers)::int customers, (select count(*) from public.appointments)::int appointments,
      (select count(*) from public.notification_events)::int notification_events, (select mode::text from public.booking_settings limit 1) booking_mode,
      (select count(*) from public.job_applications)::int applications, (select count(*) from public.job_vacancies)::int vacancies,
      (select count(*) from storage.objects where bucket_id = 'applications')::int cv_files,
      (select count(*) from private.cv_access_grants)::int cv_grants, (select count(*) from private.cv_upload_slots)::int cv_slots,
      (select count(*) from public.attendance_sessions)::int att_sessions, (select count(*) from public.attendance_corrections)::int att_corrections,
      (select count(*) from public.working_time_adjustments)::int wt_adjustments, (select count(*) from public.working_time_accounts)::int wt_accounts,
      (select count(*) from public.payroll_records)::int pay_records, (select count(*) from public.payroll_items)::int pay_items,
      (select count(*) from public.employee_compensation)::int compensation,
      (select count(*) from public.notifications)::int notifications, (select count(*) from public.conversations)::int conversations,
      (select count(*) from public.messages)::int messages, (select count(*) from public.site_content)::int cms, (select count(*) from public.site_content_versions)::int cms_versions, (select count(*) from public.media_assets)::int media, (select count(*) from storage.objects where bucket_id = 'website-media')::int media_files, (select count(*) from public.locations)::int locations, (select count(*) from public.work_schedule_breaks)::int breaks, (select count(*) from public.announcements)::int announcements, (select count(*) from public.email_outbox)::int outbox, (select single_admin_mode from public.payroll_settings) single_admin,
      (select privacy_notice_version from public.recruitment_settings) recruitment_privacy, (select privacy_notice_version from public.booking_settings limit 1) booking_privacy`);
  const l = left[0] ?? {};
  check("clean-up: no auth users, identities, sessions, refresh tokens or MFA factors left",
    l.users === 0 && l.identities === 0 && l.sessions === 0 && l.refresh_tokens === 0 && l.mfa_factors === 0, JSON.stringify(l));
  check("clean-up: no profiles, employees, invitations, overrides or rate-limit rows left",
    l.profiles === 0 && l.employees === 0 && l.invitations === 0 && l.overrides === 0 && l.rate_limits === 0 && l.storage_objects === 0 && l.leave_requests === 0 && l.schedules === 0
    && l.customers === 0 && l.appointments === 0 && l.notification_events === 0 && (!runInfo.bookingMode || l.booking_mode === runInfo.bookingMode), JSON.stringify(l));
  check("clean-up: no notifications, conversations, messages, announcements or queued e-mails left",
    l.notifications === 0 && l.conversations === 0 && l.messages === 0 && l.announcements === 0 && l.outbox === 0, JSON.stringify(l));
  check("clean-up: no payroll records, items or compensation left; approval rules restored",
    l.pay_records === 0 && l.pay_items === 0 && l.compensation === 0 && l.single_admin === (runInfo.payroll?.single_admin_mode ?? false), JSON.stringify(l));
  check("clean-up: no attendance sessions, corrections or working-time records left",
    l.att_sessions === 0 && l.att_corrections === 0 && l.wt_adjustments === 0 && l.wt_accounts === 0, JSON.stringify(l));
  check("clean-up: no CMS documents, versions, media rows or files, test locations or planned breaks left",
    l.cms === 0 && l.cms_versions === 0 && l.media === 0 && l.media_files === 0 && l.locations === 1 && l.breaks === 0, JSON.stringify(l));
  check("clean-up: no applications, vacancies, CV files, grants or upload slots left; privacy settings restored",
    l.applications === 0 && l.vacancies === 0 && l.cv_files === 0 && l.cv_grants === 0 && l.cv_slots === 0
    && (l.recruitment_privacy ?? null) === (runInfo.recruitment?.privacy_notice_version ?? null) && (l.booking_privacy ?? null) === (runInfo.bookingPrivacy ?? null), JSON.stringify(l));
}

try {
  await main();
} catch (e) {
  check("test run completed without exception", false, String(e?.message ?? e).split(DB_URL).join("***").slice(0, 400));
} finally {
  try { await cleanup(); } catch (e) { check("clean-up completed", false, String(e?.message ?? e).slice(0, 300)); }
  const failed = results.filter((r) => !r.ok);
  console.log(`\nRESULT: ${results.length - failed.length}/${results.length} passed${failed.length ? `, ${failed.length} failed` : ""}`);
  process.exit(failed.length ? 1 : 0);
}
