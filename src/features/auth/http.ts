import "server-only";
import { NextResponse, type NextRequest } from "next/server";

/**
 * CSRF defence for cookie-authenticated POST handlers (in addition to SameSite=Lax cookies):
 * the browser's Origin header must name this site. Requests without Origin are accepted only
 * when the browser marks them same-origin.
 */
export function sameOrigin(request: NextRequest): boolean {
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const origin = request.headers.get("origin");
  if (!host) return false;
  if (!origin) return request.headers.get("sec-fetch-site") === "same-origin";
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function clientIp(request: NextRequest): string {
  return (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || request.headers.get("x-real-ip") || "unknown";
}

/** 303 redirect (form POST → GET) to a path on this site with query params. */
export function redirectTo(request: NextRequest, path: string, params: Record<string, string> = {}): NextResponse {
  const url = new URL(path, request.url);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  return NextResponse.redirect(url, 303);
}

export const forbiddenOrigin = () =>
  new NextResponse("Ungültige Anfrage.", { status: 403, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });

export const json = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,}$/;

/** Small constant delay on failures (slows down guessing, hides timing differences). */
export const slowDown = () => new Promise((r) => setTimeout(r, 350 + Math.floor(Math.random() * 150)));
