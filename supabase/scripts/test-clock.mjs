/**
 * TEST-ONLY corrected clock for the authentication end-to-end test (Phase 5B Step 4).
 *
 * Why: the development PC's Windows clock is managed by a VPN and has been observed to be
 * hours off. Supabase issues 1-hour JWTs and TOTP codes are 30-second windows, so a wrong
 * local clock makes valid sessions look expired. The Windows clock must not be changed.
 *
 * What it does (only inside the processes started by supabase/scripts/e2e-auth.mjs):
 *  - measures the time of the Supabase server over HTTPS (normal TLS verification) from the
 *    HTTP `Date` header, with latency bounds: every sample gives an interval for the offset,
 *    samples with a round trip > 1.5 s are rejected, the intersection must be consistent and
 *    narrower than 1.5 s — otherwise the process aborts
 *  - anchors that server time to the MONOTONIC clock `process.hrtime` (QueryPerformanceCounter
 *    on Windows: system-wide, unaffected by Windows clock jumps), so the corrected time cannot
 *    jump even if the VPN moves the Windows clock during the test
 *  - replaces Date.now() / new Date() / Date() of this process with the corrected time.
 *    JWT expiry checks and MFA are NOT disabled: they simply see the correct current time.
 *  - child processes inherit it via NODE_OPTIONS, worker threads via execArgv (enforced by a
 *    Worker hook); every process/thread writes a marker file so the test can prove coverage
 *  - re-verifies against the server every 30 s; on drift > 2 s it marks the clock unreliable
 *    and exits, the test aborts and cleans up
 *
 * It can NOT be active in production:
 *  - lives outside src/, is never imported by the app, so it is not part of any build
 *    (the e2e test greps the build output to prove it)
 *  - refuses to load unless E2E_TEST_CLOCK=1, VERCEL is unset and the site URL is localhost
 *
 * Load with:  node --import ./supabase/scripts/test-clock.mjs …
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMainThread, threadId } from "node:worker_threads";
import workerThreads from "node:worker_threads";

const FLAG = Symbol.for("ph.e2e.testClock");

if (!globalThis[FLAG]) {
  globalThis[FLAG] = true;

  if (process.env.E2E_TEST_CLOCK !== "1") throw new Error("[test-clock] refused: E2E_TEST_CLOCK is not set");
  if (process.env.VERCEL) throw new Error("[test-clock] refused: never on Vercel");
  if (!(process.env.NEXT_PUBLIC_SITE_URL ?? "").startsWith("http://localhost")) throw new Error("[test-clock] refused: site URL is not localhost");
  const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!SUPABASE_URL?.startsWith("https://")) throw new Error("[test-clock] refused: Supabase URL must be https");

  const RealDate = Date;
  const hrMs = () => Number(process.hrtime.bigint()) / 1e6;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** One HTTPS sample → interval [lo, hi] for (serverEpochMs − hrMs). */
  async function sample() {
    const a = hrMs();
    const res = await fetch(`${SUPABASE_URL}/auth/v1/health`, { cache: "no-store" });
    const b = hrMs();
    await res.arrayBuffer().catch(() => {});
    const d = RealDate.parse(res.headers.get("date") ?? "");
    if (!Number.isFinite(d) || b - a > 1500) return null; // unusable or too slow
    return { lo: d - b, hi: d + 1000 - a };               // Date header has 1-second resolution
  }

  async function measure(n) {
    const good = [];
    for (let i = 0; i < n; i++) {
      try { const s = await sample(); if (s) good.push(s); } catch { /* network error → sample rejected */ }
      await sleep(113 + ((i * 271) % 440)); // irregular spacing narrows the 1-second ambiguity
    }
    if (good.length < Math.ceil(n * 0.6)) throw new Error(`[test-clock] unreliable: only ${good.length}/${n} usable samples`);
    const lo = Math.max(...good.map((s) => s.lo));
    const hi = Math.min(...good.map((s) => s.hi));
    if (lo > hi) throw new Error("[test-clock] unreliable: inconsistent server time samples");
    if (hi - lo > 1500) throw new Error(`[test-clock] unreliable: uncertainty ${Math.round(hi - lo)} ms`);
    return { anchor: (lo + hi) / 2, uncertainty: (hi - lo) / 2 };
  }

  // 1. anchor: inherited from the parent test process (same monotonic clock) or measured now
  let anchor, uncertainty, source;
  if (process.env.E2E_TEST_CLOCK_ANCHOR) {
    anchor = Number(process.env.E2E_TEST_CLOCK_ANCHOR);
    uncertainty = Number(process.env.E2E_TEST_CLOCK_UNCERTAINTY ?? "750");
    source = "inherited";
    if (!Number.isFinite(anchor)) throw new Error("[test-clock] invalid inherited anchor");
  } else {
    ({ anchor, uncertainty } = await measure(9));
    source = "measured";
    process.env.E2E_TEST_CLOCK_ANCHOR = String(anchor);
    process.env.E2E_TEST_CLOCK_UNCERTAINTY = String(uncertainty);
  }
  // optional extra shift — used ONLY by the dedicated "token is expired" probe server
  const extra = Number(process.env.E2E_TEST_CLOCK_EXTRA_SKEW_MS ?? "0");
  const nowMs = () => Math.round(hrMs() + anchor + extra);

  // 2. verify the anchor against the server once more (also in inherited processes)
  async function verify() {
    const fresh = await measure(5);
    return Math.abs(fresh.anchor - anchor);
  }
  if (extra === 0) {
    let drift;
    try {
      drift = await verify();
    } catch {
      await sleep(2500); // one retry for a transient network problem; a second failure refuses to start
      drift = await verify();
    }
    if (drift > 2000) throw new Error(`[test-clock] unreliable: drift ${Math.round(drift)} ms against the server`);
  }

  // 3. replace Date in this process
  globalThis.Date = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      return Reflect.construct(target, args.length ? args : [nowMs()], newTarget);
    },
    apply() {
      return new RealDate(nowMs()).toString();
    },
    get(target, prop, receiver) {
      if (prop === "now") return nowMs;
      return Reflect.get(target, prop, receiver);
    },
  });

  // 4. worker threads must load this module too
  const selfUrl = import.meta.url;
  const RealWorker = workerThreads.Worker;
  workerThreads.Worker = class TestClockWorker extends RealWorker {
    constructor(filename, options = {}) {
      const execArgv = options.execArgv ?? process.execArgv;
      const hasImport = execArgv.some((a, i) => a.includes(selfUrl) || (a === "--import" && String(execArgv[i + 1]).includes(selfUrl)));
      super(filename, { ...options, execArgv: hasImport ? execArgv : [...execArgv, "--import", selfUrl] });
    }
  };

  // 5. coverage info for this process (in-process + marker file)
  globalThis[Symbol.for("ph.e2e.testClockInfo")] = {
    source, uncertaintyMs: Math.round(uncertainty), extraSkewMs: extra,
    systemClockOffsetMs: Math.round(nowMs() - extra - RealDate.now()),
  };
  const markerDir = process.env.E2E_TEST_CLOCK_MARKERS;
  if (markerDir) {
    mkdirSync(markerDir, { recursive: true });
    writeFileSync(join(markerDir, `${process.pid}-${threadId}.json`), JSON.stringify({
      pid: process.pid, ppid: process.ppid, threadId, isMainThread, source, extraSkewMs: extra,
      script: process.argv[1] ?? null, systemClockOffsetMs: Math.round(nowMs() - extra - RealDate.now()), uncertaintyMs: Math.round(uncertainty),
    }));
  }

  // 6. periodic re-verification. The monotonic anchor should never drift.
  //    - real drift > 2 s (with good samples)        → unreliable immediately
  //    - no usable samples (network problem)         → retried; 3 failed rounds in a row → unreliable
  //    Unreliable: the MAIN test process only sets a flag (its next clock check throws, so the
  //    test's `finally` clean-up still runs); child processes (app servers) exit.
  if (extra === 0) {
    const isMainTestProcess = source === "measured";
    const UNRELIABLE = Symbol.for("ph.e2e.testClockUnreliable");
    let failedRounds = 0;
    const markUnreliable = (reason) => {
      console.error(`[test-clock] UNRELIABLE in pid ${process.pid}: ${reason}`);
      if (isMainTestProcess) globalThis[UNRELIABLE] = reason;
      else process.exit(70);
    };
    const timer = setInterval(async () => {
      if (globalThis[UNRELIABLE]) return;
      try {
        const drift = await verify();
        failedRounds = 0;
        if (drift > 2000) markUnreliable(`drift ${Math.round(drift)} ms against the server`);
      } catch (e) {
        failedRounds += 1;
        console.error(`[test-clock] verification round failed (${failedRounds}/3): ${e.message}`);
        if (failedRounds >= 3) markUnreliable(`server time not verifiable for ${failedRounds} rounds`);
      }
    }, 30_000);
    timer.unref();
  }

  if (isMainThread) {
    console.error(`[test-clock] active in pid ${process.pid} (${source}); system clock offset ${Math.round((nowMs() - extra - RealDate.now()) / 1000)} s; uncertainty ±${Math.round(uncertainty)} ms${extra ? `; EXTRA SKEW ${extra / 1000} s (expiry probe)` : ""}`);
  }
}
