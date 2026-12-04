/**
 * Redirect targets after sign-in, MFA, password setup (pure, client-safe).
 *
 * Only same-site relative paths below an allow-listed prefix are accepted, so neither
 * `https://evil.example`, `//evil.example`, `/\evil.example` nor encoded variants can turn
 * the login into an open redirect. Anything else falls back to the role's home.
 */
const ALLOWED_PREFIXES = ["/admin", "/staff", "/anmelden/passwort", "/anmelden/mfa"];
const BASE = "http://ph.invalid";

export function safeNext(value: unknown, fallback: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 300) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || /[\\\s\u0000-\u001f\u007f]/.test(value)) return fallback;
  let url: URL;
  try {
    url = new URL(value, BASE);
  } catch {
    return fallback;
  }
  if (url.origin !== BASE) return fallback;
  if (!ALLOWED_PREFIXES.some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`))) return fallback;
  return `${url.pathname}${url.search}`;
}

export type AppRole = "super_admin" | "admin" | "staff";
export const isAdminRole = (role: AppRole) => role === "admin" || role === "super_admin";

/** Default landing page of a role. */
export const homeFor = (a: { role: AppRole; employeeId: string | null }) => (isAdminRole(a.role) ? "/admin" : "/staff");

/** May this account open the target at all? (Avoids redirect loops, e.g. staff → /admin.) */
export function allowedTarget(a: { role: AppRole; employeeId: string | null }, target: string): boolean {
  if (target.startsWith("/admin")) return isAdminRole(a.role);
  if (target.startsWith("/staff")) return a.employeeId !== null;
  return true;
}
