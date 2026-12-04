"use client";

import { useEffect, useRef } from "react";

/** Cloudflare Turnstile (explicit rendering). Loaded only when a site key is configured. */
export function useTurnstile(siteKey: string | null) {
  const ref = useRef<HTMLDivElement | null>(null);
  const widget = useRef<string | null>(null);
  useEffect(() => {
    if (!siteKey || !ref.current) return;
    type TS = { render: (el: HTMLElement, o: Record<string, unknown>) => string; reset: (id?: string) => void; getResponse: (id?: string) => string | undefined };
    const w = window as unknown as { turnstile?: TS };
    const mount = () => { if (w.turnstile && ref.current && !widget.current) widget.current = w.turnstile.render(ref.current, { sitekey: siteKey, language: "de", appearance: "interaction-only" }); };
    if (w.turnstile) { mount(); return; }
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = mount;
    document.head.appendChild(s);
  }, [siteKey]);
  return {
    ref,
    token: () => (window as unknown as { turnstile?: { getResponse: (id?: string) => string | undefined } }).turnstile?.getResponse(widget.current ?? undefined) ?? null,
    reset: () => (window as unknown as { turnstile?: { reset: (id?: string) => void } }).turnstile?.reset(widget.current ?? undefined),
  };
}
