"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CALLBACK_MAX_DAYS_AHEAD, CALLBACK_MIN_DURATION, callbackDateIssues, callbackRequestSchema } from "@/features/forms/schemas";
import { hoursOn, isoWeekdayOf, isWalkInOnly, type HourRow, type WalkInPolicy } from "@/lib/booking-rules";
import { cn } from "@/lib/utils";

type Props = {
  texts: { eyebrow: string; title: string; description: string; disclaimer: string; privacyText: string; unavailableNotice: string };
  categories: { slug: string; label: string }[];
  services: { id: string; name: string; audiences: string[] }[];
  hours: HourRow[];
  walkIn: WalkInPolicy | null;
  phone: { display: string; href: string };
  /** Public Turnstile site key. Without it the form stays inactive (nothing is sent). */
  turnstileSiteKey?: string | null;
};
type Result = null | "not-sent" | "sent" | "duplicate" | "error";

type Values = { firstName: string; lastName: string; phone: string; email: string; category: string; serviceId: string; date: string; time: string; altTime: string; message: string; consent: boolean; marketing: boolean };
const EMPTY: Values = { firstName: "", lastName: "", phone: "", email: "", category: "", serviceId: "", date: "", time: "", altTime: "", message: "", consent: false, marketing: false };

function Row({ children }: { children: ReactNode }) {
  return <div className="grid gap-8 md:grid-cols-2">{children}</div>;
}

const berlinToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date());
const plusDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/**
 * "Termin anfragen & Rückruf erhalten" — NON-OPERATIONAL until Phase 5B.
 * Validates locally and then says clearly that nothing was sent. No network request,
 * no storage, no fake success message.
 */
export function CallbackForm({ texts, categories, services, hours, walkIn, phone, turnstileSiteKey = null }: Props) {
  const [v, setV] = useState<Values>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<keyof Values, string>>>({});
  const [result, setResult] = useState<Result>(null);
  const [serverMsg, setServerMsg] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [honeypot, setHoneypot] = useState("");
  const live = Boolean(turnstileSiteKey);
  const turnstile = useTurnstile(turnstileSiteKey);
  const [today, setToday] = useState<string | null>(null);
  useEffect(() => { setToday(berlinToday()); }, []);
  const maxDate = today ? plusDays(today, CALLBACK_MAX_DAYS_AHEAD) : undefined;

  const set = (patch: Partial<Values>) => {
    setV((s) => ({ ...s, ...patch }));
    setResult(null);
    // a changed field drops its old error (re-checked on the next submit)
    setErrors((e) => { const n = { ...e }; for (const k of Object.keys(patch)) delete n[k as keyof Values]; return n; });
  };
  const serviceOptions = services.filter((s) => !v.category || s.audiences.includes(v.category));
  const open = v.date ? hoursOn(hours, v.date) : null;
  const walkInDay = !!v.date && !!v.category && isWalkInOnly(walkIn, v.category, isoWeekdayOf(v.date));
  const slots = useMemo(() => {
    if (!open || walkInDay) return [];
    const out: string[] = [];
    for (let m = toMin(open.opens); m + CALLBACK_MIN_DURATION <= toMin(open.closes); m += 30) out.push(fromMin(m));
    return out;
  }, [open, walkInDay]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!today || !maxDate) return;
    const ctx = { hours, walkIn, today, maxDate };
    const parsed = callbackRequestSchema(ctx).safeParse(v);
    if (!parsed.success) {
      const next: typeof errors = {};
      // Date rules first so they show even while other fields are still invalid.
      for (const issue of callbackDateIssues(v, ctx)) if (!next[issue.path]) next[issue.path] = issue.message;
      for (const issue of parsed.error.issues) {
        const k = issue.path[0] as keyof Values;
        if (k && !next[k]) next[k] = issue.message;
      }
      setErrors(next);
      setResult(null);
      const first = Object.keys(next)[0];
      if (first) document.getElementById(`cb-${first}`)?.focus();
      return;
    }
    setErrors({});
    if (!live) { setResult("not-sent"); return; }
    const token = turnstile.token();
    if (!token) { setServerMsg("Bitte bestätigen Sie kurz, dass Sie kein Roboter sind."); setResult("error"); return; }
    setSending(true);
    try {
      const res = await fetch("/api/anfrage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...v, turnstileToken: token, website: honeypot }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setReference(data.reference ?? null);
        setResult(data.duplicate ? "duplicate" : "sent");
        setV(EMPTY);
      } else {
        setServerMsg(data.message ?? "Ihre Anfrage konnte nicht übermittelt werden.");
        setResult("error");
      }
    } catch {
      setServerMsg("Keine Verbindung. Bitte versuchen Sie es erneut oder rufen Sie uns an.");
      setResult("error");
    } finally {
      setSending(false);
      turnstile.reset();
    }
  }

  const label = (key: keyof Values, text: string, required: boolean) => (
    <label htmlFor={`cb-${key}`} className="text-eyebrow uppercase text-stone">{text}{required ? " *" : " (optional)"}</label>
  );
  const err = (key: keyof Values) => errors[key] && <p id={`cb-${key}-err`} className="mt-2 text-sm text-ink">— {errors[key]}</p>;
  const ctl = (key: keyof Values) => ({
    id: `cb-${key}`,
    "aria-invalid": !!errors[key],
    "aria-describedby": errors[key] ? `cb-${key}-err` : undefined,
    className: cn("mt-3 block w-full border-b bg-transparent py-3 text-lg outline-none transition-colors focus:border-ink", errors[key] ? "border-ink" : "border-mist"),
  });

  return (
    <div className="border border-mist bg-white">
      <div className="border-b border-mist p-6 md:p-10">
        <p className="text-eyebrow font-medium uppercase text-stone">{texts.eyebrow}</p>
        <h2 className="mt-[var(--space-label)] font-display text-display-lg">{texts.title}</h2>
        <p className="mt-4 max-w-xl leading-relaxed text-graphite">{texts.description}</p>
        <p role="note" className="mt-6 flex items-start gap-3 border border-dashed border-ash p-4 text-sm leading-relaxed text-graphite">
          <span aria-hidden="true" className="mt-1.5 h-2 w-2 shrink-0 animate-breathe rounded-full bg-ink" />
          <span>{texts.unavailableNotice}</span>
        </p>
      </div>

      <form noValidate onSubmit={submit} className="space-y-10 p-6 md:p-10" aria-describedby="cb-disclaimer">
        <Row>
          <div>{label("firstName", "Vorname", true)}<input {...ctl("firstName")} type="text" autoComplete="given-name" value={v.firstName} onChange={(e) => set({ firstName: e.target.value })} />{err("firstName")}</div>
          <div>{label("lastName", "Nachname", true)}<input {...ctl("lastName")} type="text" autoComplete="family-name" value={v.lastName} onChange={(e) => set({ lastName: e.target.value })} />{err("lastName")}</div>
        </Row>
        <Row>
          <div>{label("phone", "Telefon", true)}<input {...ctl("phone")} type="tel" autoComplete="tel" inputMode="tel" value={v.phone} onChange={(e) => set({ phone: e.target.value })} />{err("phone")}</div>
        </Row>
        <Row>
          <div>{label("email", "E-Mail", false)}<input {...ctl("email")} type="email" autoComplete="email" value={v.email} onChange={(e) => set({ email: e.target.value })} />{err("email")}</div>
          <div>
            {label("category", "Bereich", true)}
            <select {...ctl("category")} value={v.category} onChange={(e) => set({ category: e.target.value, serviceId: "", time: "", altTime: "" })}>
              <option value="">Bitte wählen</option>
              {categories.map((c) => <option key={c.slug} value={c.slug}>{c.label}</option>)}
            </select>
            {err("category")}
          </div>
        </Row>
        <Row>
          <div>
            {label("serviceId", "Leistung", true)}
            <select {...ctl("serviceId")} value={v.serviceId} onChange={(e) => set({ serviceId: e.target.value })}>
              <option value="">Bitte wählen</option>
              {serviceOptions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            {err("serviceId")}
          </div>
          <div>
            {label("date", "Wunschdatum", true)}
            <input {...ctl("date")} type="date" min={today ?? undefined} max={maxDate} value={v.date} onChange={(e) => set({ date: e.target.value, time: "", altTime: "" })} />
            {err("date")}
          </div>
        </Row>

        {walkInDay && walkIn && !errors.date && (
          <div role="note" className="border-l-2 border-ink bg-bone px-5 py-4">
            <p className="font-display text-lg italic">{walkIn.title}</p>
            <p className="mt-1 text-sm leading-relaxed text-graphite">{walkIn.bookingNotice}</p>
          </div>
        )}
        {v.date && !open && !errors.date && <p role="note" className="text-sm text-graphite">— An diesem Tag ist der Salon geschlossen.</p>}

        <Row>
          <div>
            {label("time", "Wunschuhrzeit", true)}
            <select {...ctl("time")} value={v.time} disabled={!slots.length} onChange={(e) => set({ time: e.target.value })}>
              <option value="">{slots.length ? "Bitte wählen" : "Zuerst Bereich und Datum wählen"}</option>
              {slots.map((t) => <option key={t} value={t}>{t} Uhr</option>)}
            </select>
            {err("time")}
          </div>
          <div>
            {label("altTime", "Alternative Uhrzeit", false)}
            <select {...ctl("altTime")} value={v.altTime} disabled={!slots.length} onChange={(e) => set({ altTime: e.target.value })}>
              <option value="">Keine</option>
              {slots.filter((t) => t !== v.time).map((t) => <option key={t} value={t}>{t} Uhr</option>)}
            </select>
            {err("altTime")}
          </div>
        </Row>
        <div>
          {label("message", "Wünsche oder Hinweise", false)}
          <textarea {...ctl("message")} rows={3} maxLength={500} value={v.message} onChange={(e) => set({ message: e.target.value })} />
          {err("message")}
        </div>
        <div>
          <label className="flex items-start gap-3 text-sm leading-relaxed text-graphite">
            <input id="cb-consent" type="checkbox" checked={v.consent} onChange={(e) => set({ consent: e.target.checked })} aria-invalid={!!errors.consent} aria-describedby={errors.consent ? "cb-consent-err" : undefined} className="mt-1 h-4 w-4 shrink-0 accent-ink" />
            <span>{texts.privacyText} <a href="/datenschutz" className="underline underline-offset-4">Datenschutzerklärung</a> *</span>
          </label>
          {err("consent")}
        </div>
        <div>
          <label className="flex items-start gap-3 text-sm leading-relaxed text-graphite">
            <input id="cb-marketing" type="checkbox" checked={v.marketing} onChange={(e) => set({ marketing: e.target.checked })} className="mt-1 h-4 w-4 shrink-0 accent-ink" />
            <span>Optional: Ich möchte gelegentlich Neuigkeiten und Angebote des Salons erhalten. Diese Einwilligung ist freiwillig und jederzeit widerrufbar.</span>
          </label>
        </div>
        {/* spam trap: invisible for people, bots fill it */}
        <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
          <label htmlFor="cb-website">Website</label>
          <input id="cb-website" name="website" tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} />
        </div>
        {live && <div ref={turnstile.ref} className="min-h-[65px]" />}

        <div className="flex flex-col gap-6 border-t border-mist pt-8 md:flex-row md:items-center md:justify-between">
          <p id="cb-disclaimer" className="max-w-md text-sm font-medium">{texts.disclaimer}</p>
          <button type="submit" disabled={sending} className="inline-flex min-h-12 items-center justify-center gap-3 bg-ink px-7 text-[0.8125rem] font-medium uppercase tracking-[0.2em] text-white transition-colors duration-500 hover:bg-graphite disabled:opacity-60">
            {live ? (sending ? "Wird gesendet …" : "Anfrage senden") : "Anfrage prüfen"}
          </button>
        </div>

        <div aria-live="polite">
          {(result === "sent" || result === "duplicate") && (
            <div role="status" className="border border-ink p-6">
              <p className="text-eyebrow font-medium uppercase">{result === "sent" ? "Anfrage eingegangen" : "Anfrage liegt bereits vor"}</p>
              <p className="mt-3 leading-relaxed text-graphite">
                {result === "sent" ? "Vielen Dank – wir haben Ihre Terminanfrage erhalten" : "Diese Anfrage hatten wir bereits erhalten"}{reference ? <> (Vorgang <strong className="text-ink">{reference}</strong>)</> : null}.
                {" "}<strong className="text-ink">Das ist noch keine Terminbestätigung.</strong> Wir melden uns telefonisch bei Ihnen, um einen passenden Termin zu vereinbaren.
              </p>
            </div>
          )}
          {result === "error" && serverMsg && (
            <div role="alert" className="border border-ink p-6">
              <p className="text-eyebrow font-medium uppercase">Nicht gesendet</p>
              <p className="mt-3 leading-relaxed text-graphite">{serverMsg} Telefonisch erreichen Sie uns unter <a href={phone.href} className="underline underline-offset-4">{phone.display}</a>.</p>
            </div>
          )}
          {result === "not-sent" && (
            <div role="status" className="border border-ink p-6">
              <p className="text-eyebrow font-medium uppercase">Nicht gesendet</p>
              <p className="mt-3 leading-relaxed text-graphite">
                Ihre Angaben sind vollständig – das Formular ist jedoch noch nicht aktiv, daher wurde <strong className="text-ink">nichts übermittelt</strong>.
                Bitte rufen Sie uns an: <a href={phone.href} className="underline underline-offset-4">{phone.display}</a>.
              </p>
            </div>
          )}
        </div>
      </form>
    </div>
  );
}

/** Cloudflare Turnstile (explicit rendering). Loaded only when a site key is configured. */
function useTurnstile(siteKey: string | null) {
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
