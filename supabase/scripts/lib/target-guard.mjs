/**
 * Production protection for every DESTRUCTIVE tool (pgTAP runner, migration trials, E2E,
 * clean-up, synthetic seeds). Phase 5B Step 12.1, docs/PHASE_5B_ARCHITECTURE.md §26.
 *
 * A tool may touch a database only if ALL of these agree (otherwise it stops – fail closed):
 *   1. the project id in NEXT_PUBLIC_SUPABASE_URL  (https://<ref>.supabase.co)
 *   2. the project id in SUPABASE_DB_URL            (pooler user postgres.<ref> or host db.<ref>.supabase.co)
 *   3. the project id stored in the database marker (private.environment)
 *   4. the project id typed by the operator          (PH_CONFIRM_TARGET)
 *   5. the database's own verdict                    (private.test_run_status → 'allowed:…')
 *   6. not running on Vercel / in a deployment
 * Production is refused unless it is still empty AND an explicit, time-limited authorisation
 * exists (pre-launch only). Seeds additionally require a development database.
 * Project ids are never printed in full.
 */

export const mask = (ref) => (typeof ref === "string" && ref.length >= 6 ? `${ref.slice(0, 3)}…${ref.slice(-2)}` : "?");

export function refFromSupabaseUrl(url) {
  try {
    const h = new URL(url).hostname;
    const m = /^([a-z0-9]{20})\.supabase\.co$/.exec(h);
    return m ? m[1] : null;
  } catch { return null; }
}

export function refFromDbUrl(dbUrl) {
  try {
    const u = new URL(dbUrl);
    const user = decodeURIComponent(u.username);
    const fromUser = /^postgres\.([a-z0-9]{20})$/.exec(user);
    if (fromUser) return fromUser[1];
    const fromHost = /^db\.([a-z0-9]{20})\.supabase\.co$/.exec(u.hostname);
    return fromHost ? fromHost[1] : null;
  } catch { return null; }
}

/**
 * Pure decision (unit-tested). marker = { environment, ref, preLaunch, status } or null.
 * mode: 'test' (pgTAP, trials, E2E start), 'cleanup' (no emptiness check), 'seed' (development only).
 */
export function decide({ supabaseUrl, dbUrl, confirm, onVercel, marker, mode = "test" }) {
  const refused = (reason) => ({ ok: false, reason });
  if (onVercel) return refused("Destruktive Werkzeuge laufen nie in einer Vercel-Umgebung.");
  const urlRef = refFromSupabaseUrl(supabaseUrl);
  const dbRef = refFromDbUrl(dbUrl);
  if (!urlRef) return refused("Projekt-ID aus NEXT_PUBLIC_SUPABASE_URL nicht ermittelbar.");
  if (!dbRef) return refused("Projekt-ID aus SUPABASE_DB_URL nicht ermittelbar.");
  if (urlRef !== dbRef) return refused("Supabase-URL und Datenbank-URL gehören zu verschiedenen Projekten.");
  if (!confirm) return refused("PH_CONFIRM_TARGET fehlt (Projekt-ID der Zieldatenbank ausdrücklich angeben).");
  if (confirm !== urlRef) return refused("PH_CONFIRM_TARGET passt nicht zur Zieldatenbank.");
  if (!marker || typeof marker !== "object") return refused("Umgebung nicht identifizierbar (Kennung fehlt oder ist nicht lesbar).");
  if (marker.ref !== urlRef) return refused("Die Kennung in der Datenbank gehört zu einem anderen Projekt.");
  if (!["development", "production", "restore"].includes(marker.environment)) return refused("Unbekannte Umgebung.");
  if (mode === "seed" && marker.environment !== "development") return refused("Testdaten werden nur in eine Entwicklungsdatenbank geschrieben.");
  if (typeof marker.status !== "string" || !marker.status.startsWith("allowed:")) return refused(`Datenbank verweigert: ${marker.status ?? "keine Antwort"}.`);
  if (marker.environment === "production" && !marker.preLaunch) return refused("Produktion nach dem Start: niemals.");
  return { ok: true, environment: marker.environment, ref: urlRef, status: marker.status };
}

/** Reads the marker with a READ-ONLY query through the caller's SQL function and decides. */
export async function assertTarget({ tool, mode = "test", sql, env = process.env }) {
  let marker = null;
  try {
    const rows = await sql(`select environment, project_ref as ref, pre_launch as "preLaunch", private.test_run_status(${mode === "test" ? "true" : "false"}) as status from private.environment`, { readOnly: true });
    if (Array.isArray(rows) && rows.length === 1) marker = rows[0];
  } catch (e) { marker = null; console.error(`guard (${tool}): marker query failed: ${String(e?.message ?? e).slice(0, 300)}`); }
  const d = decide({
    supabaseUrl: env.NEXT_PUBLIC_SUPABASE_URL, dbUrl: env.SUPABASE_DB_URL, confirm: env.PH_CONFIRM_TARGET,
    onVercel: !!(env.VERCEL || env.VERCEL_ENV), marker, mode,
  });
  if (!d.ok) {
    console.error(`PRODUCTION_GUARD (${tool}): ${d.reason}`);
    throw new Error(`PRODUCTION_GUARD (${tool}): ${d.reason}`);
  }
  console.log(`guard (${tool}): ${d.environment} ${mask(d.ref)} → ${d.status}`);
  return d;
}
