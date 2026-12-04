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
import { safeNext } from "../../src/features/auth/redirect.ts";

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
      const mask = (s) => s.split(DB_URL).join("***");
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
  return { status: res.status, redirect, text, data, cacheControl: res.headers.get("cache-control") ?? "" };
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
async function startApp(port, extraSkewMs = 0) {
  const base = `http://localhost:${port}`;
  const child = spawn(process.execPath, ["--import", CLOCK_URL, "node_modules/next/dist/bin/next", "start", "-p", String(port)], {
    env: {
      ...process.env, // includes E2E_TEST_CLOCK=1, the verified anchor and the marker dir
      NODE_OPTIONS: `--import=${CLOCK_URL}`, // any child process inherits the test clock
      E2E_TEST_CLOCK_EXTRA_SKEW_MS: String(extraSkewMs),
      AUTH_TEST_LINK_DELIVERY: "1", DASHBOARD_PREVIEW: "local", PORT: String(port),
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
async function main() {
  section("Pre-flight");
  const { data: users } = await admin.auth.admin.listUsers({ perPage: 10 });
  if ((users?.users ?? []).length) throw new Error("ABORT: auth users exist – this test only runs on an empty database");
  check("database has no auth users before the test", true);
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
  const auditActions = await sqlRetry(`select action, count(*)::int as n from audit.log where occurred_at > now() - interval '2 hours' group by action order by action`).catch(() => []);
  console.log("audit entries written during the run (kept, immutable):", JSON.stringify(auditActions));
  await sqlRetry(`do $$ begin
      perform set_config('app.maintenance_allow_last_super_admin', 'on', true);
      perform set_config('app.maintenance_cleanup', 'on', true);
      delete from auth.users where email like 'e2e-%@example.com';
      delete from public.account_invitations where email like 'e2e-%@example.com';
      delete from public.employees where email like 'e2e-%@example.com';
      delete from private.auth_rate_limits;
    end $$`);
  const left = await sqlRetry(`select (select count(*) from auth.users)::int users, (select count(*) from auth.identities)::int identities,
      (select count(*) from auth.sessions)::int sessions, (select count(*) from auth.refresh_tokens)::int refresh_tokens,
      (select count(*) from auth.mfa_factors)::int mfa_factors, (select count(*) from public.profiles)::int profiles,
      (select count(*) from public.employees)::int employees, (select count(*) from public.account_invitations)::int invitations,
      (select count(*) from public.profile_permission_overrides)::int overrides, (select count(*) from private.auth_rate_limits)::int rate_limits,
      (select count(*) from storage.objects where bucket_id in ('hr-documents', 'employee-photos'))::int storage_objects,
      (select count(*) from public.leave_requests)::int leave_requests, (select count(*) from public.work_schedules)::int schedules`);
  const l = left[0] ?? {};
  check("clean-up: no auth users, identities, sessions, refresh tokens or MFA factors left",
    l.users === 0 && l.identities === 0 && l.sessions === 0 && l.refresh_tokens === 0 && l.mfa_factors === 0, JSON.stringify(l));
  check("clean-up: no profiles, employees, invitations, overrides or rate-limit rows left",
    l.profiles === 0 && l.employees === 0 && l.invitations === 0 && l.overrides === 0 && l.rate_limits === 0 && l.storage_objects === 0 && l.leave_requests === 0 && l.schedules === 0, JSON.stringify(l));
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
