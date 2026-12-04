"use client";

import { useRef, useState, type ReactNode } from "react";
import { applicationSchema, checkCv } from "@/features/forms/schemas";
import type { PublicCareerState } from "@/features/recruitment/types";
import { cn } from "@/lib/utils";
import { useTurnstile } from "./useTurnstile";

type Props = {
  texts: { eyebrow: string; title: string; intro: string; privacyText: string; unavailableNotice: string };
  positions: string[];
  employmentOptions: string[];
  experienceOptions: string[];
  cvMaxMb: number;
  phone: { display: string; href: string };
  /** Live data from the database (published vacancies, form state). Null = not connected. */
  career?: PublicCareerState | null;
  /** Public Turnstile site key. Without it (or without a privacy-notice version) nothing is sent. */
  turnstileSiteKey?: string | null;
};

type Values = { firstName: string; lastName: string; email: string; phone: string; position: string; employment: string; experience: string; message: string; consent: boolean; keepOnFile: boolean };
type Key = keyof Values | "cv";
type Result = null | "not-sent" | "sent" | "duplicate" | "error";
const EMPTY: Values = { firstName: "", lastName: "", email: "", phone: "", position: "", employment: "", experience: "", message: "", consent: false, keepOnFile: false };
const UNSOLICITED = "__initiativ__";

function Row({ children }: { children: ReactNode }) {
  return <div className="grid gap-8 md:grid-cols-2">{children}</div>;
}
const fmtDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("de-DE", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });

/**
 * Job application. Sends ONLY when the database is connected, a privacy-notice version is
 * configured and the Turnstile site key exists; otherwise it validates locally and states
 * clearly that nothing was sent. The CV is checked again on the server (signature, size,
 * active content) and stored in a private bucket — never public.
 */
export function ApplicationForm({ texts, positions, employmentOptions, experienceOptions, cvMaxMb, phone, career = null, turnstileSiteKey = null }: Props) {
  const live = Boolean(career?.privacyVersion && turnstileSiteKey && (career.vacancies.length > 0 || career.unsolicited));
  const positionOptions = career && live
    ? [...career.vacancies.map((v) => ({ value: v.id, label: v.title })), ...(career.unsolicited ? [{ value: UNSOLICITED, label: "Initiativbewerbung" }] : [])]
    : positions.map((p) => ({ value: p, label: p }));
  const [v, setV] = useState<Values>(EMPTY);
  const [cv, setCv] = useState<File | null>(null);
  const [errors, setErrors] = useState<Partial<Record<Key, string>>>({});
  const [result, setResult] = useState<Result>(null);
  const [serverMsg, setServerMsg] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [honeypot, setHoneypot] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const turnstile = useTurnstile(live ? turnstileSiteKey : null);
  const set = (patch: Partial<Values>) => {
    setV((s) => ({ ...s, ...patch }));
    setResult(null);
    // a changed field drops its old error (re-checked on the next submit)
    setErrors((e) => { const n = { ...e }; for (const k of Object.keys(patch)) delete n[k as Key]; return n; });
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = applicationSchema({ positions: positionOptions.map((o) => o.value), employment: employmentOptions, experience: experienceOptions }).safeParse(v);
    const next: Partial<Record<Key, string>> = {};
    if (!parsed.success) for (const i of parsed.error.issues) { const k = i.path[0] as Key; if (k && !next[k]) next[k] = i.message; }
    const cvError = checkCv(cv, cvMaxMb);
    if (cvError) next.cv = cvError;
    setErrors(next);
    if (Object.keys(next).length) {
      setResult(null);
      document.getElementById(`ap-${Object.keys(next)[0]}`)?.focus();
      return;
    }
    if (!live || !career?.privacyVersion) { setResult("not-sent"); return; }
    const token = turnstile.token();
    if (!token) { setServerMsg("Bitte bestätigen Sie kurz, dass Sie kein Roboter sind."); setResult("error"); return; }

    const body = new FormData();
    body.set("firstName", v.firstName); body.set("lastName", v.lastName); body.set("email", v.email); body.set("phone", v.phone);
    body.set("vacancyId", v.position === UNSOLICITED ? "" : v.position);
    body.set("employment", v.employment); body.set("experience", v.experience); body.set("message", v.message);
    body.set("consent", String(v.consent)); body.set("keepOnFile", String(v.keepOnFile && career.keepOnFileMonths !== null));
    body.set("privacyVersion", career.privacyVersion); body.set("turnstileToken", token); body.set("website", honeypot);
    if (cv) body.set("cv", cv);
    setSending(true);
    try {
      const res = await fetch("/api/bewerbung", { method: "POST", body });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setReference(data.reference ?? null);
        setResult(data.duplicate ? "duplicate" : "sent");
        setV(EMPTY); setCv(null); if (fileRef.current) fileRef.current.value = "";
      } else {
        if (data.field === "cv") setErrors({ cv: data.message });
        setServerMsg(data.message ?? "Ihre Bewerbung konnte nicht übermittelt werden.");
        setResult("error");
      }
    } catch {
      setServerMsg("Keine Verbindung. Bitte versuchen Sie es erneut.");
      setResult("error");
    } finally {
      setSending(false);
      turnstile.reset();
    }
  }

  const label = (key: Key, text: string, required: boolean) => (
    <label htmlFor={`ap-${key}`} className="text-eyebrow uppercase text-stone">{text}{required ? " *" : " (optional)"}</label>
  );
  const err = (key: Key) => errors[key] && <p id={`ap-${key}-err`} className="mt-2 text-sm text-ink">— {errors[key]}</p>;
  const ctl = (key: Key) => ({
    id: `ap-${key}`,
    "aria-invalid": !!errors[key],
    "aria-describedby": errors[key] ? `ap-${key}-err` : undefined,
    className: cn("mt-3 block w-full border-b bg-transparent py-3 text-lg outline-none transition-colors focus:border-ink", errors[key] ? "border-ink" : "border-mist"),
  });
  const select = (key: "position" | "employment" | "experience", text: string, options: { value: string; label: string }[]) => (
    <div>
      {label(key, text, true)}
      <select {...ctl(key)} value={v[key]} onChange={(e) => set({ [key]: e.target.value })}>
        <option value="">Bitte wählen</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {err(key)}
    </div>
  );

  return (
    <div className="border border-mist bg-white">
      <div className="border-b border-mist p-6 md:p-10">
        <p className="text-eyebrow font-medium uppercase text-stone">{texts.eyebrow}</p>
        <h2 className="mt-[var(--space-label)] font-display text-display-lg">{texts.title}</h2>
        <p className="mt-4 max-w-xl leading-relaxed text-graphite">{texts.intro}</p>
        {!live && (
          <p role="note" className="mt-6 flex items-start gap-3 border border-dashed border-ash p-4 text-sm leading-relaxed text-graphite">
            <span aria-hidden="true" className="mt-1.5 h-2 w-2 shrink-0 animate-breathe rounded-full bg-ink" />
            <span>{texts.unavailableNotice}</span>
          </p>
        )}
      </div>

      {career && career.vacancies.length > 0 && (
        <div className="border-b border-mist p-6 md:p-10">
          <p className="text-eyebrow font-medium uppercase text-stone">Offene Stellen</p>
          <ul className="mt-4 divide-y divide-mist border-y border-mist">
            {career.vacancies.map((job) => (
              <li key={job.id}>
                <details className="group py-5">
                  <summary className="flex cursor-pointer list-none items-baseline justify-between gap-4">
                    <span className="font-display text-xl">{job.title}</span>
                    <span className="shrink-0 text-sm text-stone">{[job.employmentLabel, job.deadline ? `bis ${fmtDate(job.deadline)}` : null].filter(Boolean).join(" · ")}</span>
                  </summary>
                  {job.description && <p className="mt-4 whitespace-pre-line leading-relaxed text-graphite">{job.description}</p>}
                  {job.requirements && (
                    <div className="mt-4">
                      <p className="text-eyebrow uppercase text-stone">Das bringen Sie mit</p>
                      <p className="mt-2 whitespace-pre-line leading-relaxed text-graphite">{job.requirements}</p>
                    </div>
                  )}
                </details>
              </li>
            ))}
          </ul>
        </div>
      )}

      <form noValidate onSubmit={submit} className="space-y-10 p-6 md:p-10">
        <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
          <label htmlFor="ap-website">Website</label>
          <input id="ap-website" tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} />
        </div>
        <Row>
          <div>{label("firstName", "Vorname", true)}<input {...ctl("firstName")} autoComplete="given-name" value={v.firstName} onChange={(e) => set({ firstName: e.target.value })} />{err("firstName")}</div>
          <div>{label("lastName", "Nachname", true)}<input {...ctl("lastName")} autoComplete="family-name" value={v.lastName} onChange={(e) => set({ lastName: e.target.value })} />{err("lastName")}</div>
        </Row>
        <Row>
          <div>{label("email", "E-Mail", true)}<input {...ctl("email")} type="email" autoComplete="email" value={v.email} onChange={(e) => set({ email: e.target.value })} />{err("email")}</div>
          <div>{label("phone", "Telefon", true)}<input {...ctl("phone")} type="tel" inputMode="tel" autoComplete="tel" value={v.phone} onChange={(e) => set({ phone: e.target.value })} />{err("phone")}</div>
        </Row>
        <Row>
          {select("position", live ? "Stelle" : "Gewünschte Position", positionOptions)}
          {select("employment", "Beschäftigungsart", employmentOptions.map((o) => ({ value: o, label: o })))}
        </Row>
        <Row>
          {select("experience", "Berufserfahrung", experienceOptions.map((o) => ({ value: o, label: o })))}
          <div>
            {label("cv", `Lebenslauf (PDF, max. ${cvMaxMb} MB)`, false)}
            <input
              ref={fileRef}
              id="ap-cv"
              type="file"
              accept="application/pdf,.pdf"
              aria-invalid={!!errors.cv}
              aria-describedby={errors.cv ? "ap-cv-err" : "ap-cv-hint"}
              onChange={(e) => { setCv(e.target.files?.[0] ?? null); setErrors((s) => ({ ...s, cv: undefined })); setResult(null); }}
              className="mt-3 block w-full border-b border-mist py-3 text-sm file:mr-4 file:border file:border-ink file:bg-transparent file:px-4 file:py-2 file:text-[0.75rem] file:uppercase file:tracking-[0.16em]"
            />
            {cv && !errors.cv && (
              <p id="ap-cv-hint" className="mt-2 flex items-center gap-3 text-sm text-graphite">
                {cv.name}
                <button type="button" className="underline underline-offset-4" onClick={() => { setCv(null); if (fileRef.current) fileRef.current.value = ""; }}>Entfernen</button>
              </p>
            )}
            {err("cv")}
          </div>
        </Row>
        <div>
          {label("message", "Nachricht", false)}
          <textarea {...ctl("message")} rows={4} maxLength={1500} value={v.message} onChange={(e) => set({ message: e.target.value })} />
          {err("message")}
        </div>
        <div className="space-y-4">
          <label className="flex items-start gap-3 text-sm leading-relaxed text-graphite">
            <input id="ap-consent" type="checkbox" checked={v.consent} onChange={(e) => set({ consent: e.target.checked })} aria-invalid={!!errors.consent} aria-describedby={errors.consent ? "ap-consent-err" : undefined} className="mt-1 h-4 w-4 shrink-0 accent-ink" />
            <span>{texts.privacyText} <a href="/datenschutz" className="underline underline-offset-4">Datenschutzerklärung</a> *</span>
          </label>
          {err("consent")}
          {live && career?.keepOnFileMonths && (
            <label className="flex items-start gap-3 text-sm leading-relaxed text-graphite">
              <input id="ap-keepOnFile" type="checkbox" checked={v.keepOnFile} onChange={(e) => set({ keepOnFile: e.target.checked })} className="mt-1 h-4 w-4 shrink-0 accent-ink" />
              <span>
                Optional: Ich bin einverstanden, dass meine Bewerbung bis zu {career.keepOnFileMonths} Monate aufbewahrt wird, damit Sie mich bei
                künftigen passenden Stellen ansprechen können. Diese Einwilligung ist freiwillig und jederzeit widerrufbar.
              </span>
            </label>
          )}
        </div>
        {live && <div ref={turnstile.ref} />}
        <div className="flex justify-end border-t border-mist pt-8">
          <button type="submit" disabled={sending} className="inline-flex min-h-12 items-center justify-center gap-3 bg-ink px-7 text-[0.8125rem] font-medium uppercase tracking-[0.2em] text-white transition-colors duration-500 hover:bg-graphite disabled:opacity-60">
            {live ? (sending ? "Wird gesendet …" : "Bewerbung senden") : "Bewerbung prüfen"}
          </button>
        </div>
        <div aria-live="polite">
          {result === "not-sent" && (
            <div role="status" className="border border-ink p-6">
              <p className="text-eyebrow font-medium uppercase">Nicht gesendet</p>
              <p className="mt-3 leading-relaxed text-graphite">
                Ihre Angaben sind vollständig – das Formular ist jedoch noch nicht aktiv, daher wurde <strong className="text-ink">nichts übermittelt</strong>
                {cv ? " und keine Datei hochgeladen" : ""}. Bitte melden Sie sich persönlich im Salon oder telefonisch unter{" "}
                <a href={phone.href} className="underline underline-offset-4">{phone.display}</a>.
              </p>
            </div>
          )}
          {(result === "sent" || result === "duplicate") && (
            <div role="status" className="border border-ink p-6">
              <p className="text-eyebrow font-medium uppercase">{result === "sent" ? "Bewerbung eingegangen" : "Bereits eingegangen"}</p>
              <p className="mt-3 leading-relaxed text-graphite">
                {result === "sent"
                  ? "Vielen Dank für Ihre Bewerbung. Wir sehen sie uns sorgfältig an und melden uns bei Ihnen."
                  : "Ihre Bewerbung für diese Stelle liegt uns bereits vor – Sie müssen nichts weiter tun."}
                {reference && <> Ihre Referenz: <strong className="text-ink">{reference}</strong>.</>}
              </p>
            </div>
          )}
          {result === "error" && serverMsg && (
            <div role="alert" className="border border-ink p-6">
              <p className="text-eyebrow font-medium uppercase">Nicht gesendet</p>
              <p className="mt-3 leading-relaxed text-graphite">{serverMsg}</p>
            </div>
          )}
        </div>
      </form>
    </div>
  );
}
