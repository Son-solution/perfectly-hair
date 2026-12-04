import type { CookieOptionsWithName } from "@supabase/ssr";

/**
 * Auth cookie options, shared by the proxy and the server client so both write identical
 * cookies.
 *  - httpOnly: page scripts can never read the session tokens (XSS cannot steal them). The
 *    app performs every auth call on the server, so no browser access is needed.
 *  - sameSite=lax: cookies are not sent on cross-site POSTs (CSRF protection).
 *  - secure in production (HTTPS only). Browsers also accept secure cookies on localhost.
 */
export const authCookieOptions: CookieOptionsWithName = {
  path: "/",
  sameSite: "lax",
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
};
