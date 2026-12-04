"use client";

import { useState, type FormEvent } from "react";

type Enrollment = { factorId: string; qr: string; secret: string; uri: string };

const btn =
  "inline-flex min-h-12 w-full items-center justify-center bg-white px-7 text-[0.8125rem] font-medium uppercase tracking-[0.2em] text-ink hover:bg-mist disabled:opacity-50";

/**
 * TOTP enrolment (QR code / key / app link for phones) and code verification. Talks only to
 * same-site route handlers; the session cookies are HTTP-only and never touched here.
 */
export function MfaPanel({ mode, factorId, next, required }: { mode: "enroll" | "verify"; factorId: string | null; next: string; required: boolean }) {
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeFactor = mode === "verify" ? factorId : enrollment?.factorId ?? null;

  async function startEnrollment() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/anmelden/mfa/einrichten", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const data = await res.json();
      if (!res.ok || !data.ok) setError(data.message ?? "Die Einrichtung ist gerade nicht möglich.");
      else setEnrollment(data);
    } catch {
      setError("Keine Verbindung. Bitte prüfen Sie Ihre Internetverbindung.");
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    if (!activeFactor) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/anmelden/mfa/pruefen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ factorId: activeFactor, code, weiter: next }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.message ?? "Der Code ist nicht gültig.");
        setCode("");
      } else {
        window.location.assign(data.next);
      }
    } catch {
      setError("Keine Verbindung. Bitte prüfen Sie Ihre Internetverbindung.");
    } finally {
      setBusy(false);
    }
  }

  const codeForm = (
    <form onSubmit={verify} className="space-y-6">
      <div>
        <label htmlFor="mfa-code" className="text-eyebrow uppercase text-white/60">6-stelliger Code</label>
        <input
          id="mfa-code"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{6}"
          maxLength={6}
          required
          autoFocus
          aria-invalid={!!error || undefined}
          className="mt-3 block w-full rounded-none border-b border-white/40 bg-transparent py-3 text-center font-mono text-2xl tracking-[0.5em] outline-none focus:border-white"
        />
      </div>
      <button type="submit" className={btn} disabled={busy || code.length !== 6}>{busy ? "Wird geprüft …" : "Bestätigen"}</button>
    </form>
  );

  return (
    <div className="mt-10 space-y-8">
      {error && <p role="alert" className="border-l-2 border-white pl-3 text-sm text-white">{error}</p>}

      {mode === "verify" && (
        <>
          <p className="text-sm leading-relaxed text-white/70">Öffnen Sie Ihre Authenticator-App und geben Sie den aktuellen Code für „Perfectly Hair“ ein.</p>
          {codeForm}
          <p className="text-xs leading-relaxed text-white/50">Telefon verloren? Wenden Sie sich an die Salonleitung. Der zweite Faktor kann nach persönlicher Prüfung zurückgesetzt werden.</p>
        </>
      )}

      {mode === "enroll" && !enrollment && (
        <>
          <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed text-white/70">
            <li>Installieren Sie eine Authenticator-App, z. B. Google Authenticator, Microsoft Authenticator oder 1Password.</li>
            <li>Starten Sie die Einrichtung und scannen Sie den QR-Code – oder öffnen Sie den Link direkt auf dem Telefon.</li>
            <li>Geben Sie zur Bestätigung den angezeigten 6-stelligen Code ein.</li>
          </ol>
          {required && <p className="text-xs text-white/50">Ohne zweiten Faktor ist der Verwaltungsbereich nicht zugänglich.</p>}
          <button type="button" onClick={startEnrollment} className={btn} disabled={busy}>{busy ? "Einen Moment …" : "Einrichtung starten"}</button>
        </>
      )}

      {mode === "enroll" && enrollment && (
        <>
          <div className="flex flex-col items-center gap-4">
            {/* QR code comes as an SVG data URL from Supabase Auth */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={enrollment.qr} alt="QR-Code für die Authenticator-App" width={200} height={200} className="h-[200px] w-[200px] bg-white p-3" />
            <a href={enrollment.uri} className="text-sm underline decoration-white/40 underline-offset-4 hover:decoration-white sm:hidden">In der Authenticator-App öffnen</a>
            <details className="w-full text-sm text-white/70">
              <summary className="cursor-pointer text-center text-white/60">Schlüssel manuell eingeben</summary>
              <p className="mt-3 break-all text-center font-mono text-base tracking-wider text-white select-all">{enrollment.secret.replace(/(.{4})/g, "$1 ").trim()}</p>
            </details>
          </div>
          {codeForm}
        </>
      )}
    </div>
  );
}
