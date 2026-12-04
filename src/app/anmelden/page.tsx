import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthButton, AuthField, AuthMessage, AuthTitle, authLink, one } from "@/components/auth/ui";
import { authEnabled } from "@/features/auth/config";
import { allowedTarget, homeFor, safeNext } from "@/features/auth/redirect";
import { getAuthContext } from "@/features/auth/session";

const ERRORS: Record<string, string> = {
  anmeldung: "E-Mail-Adresse oder Passwort ist nicht korrekt.",
  ungueltig: "Bitte geben Sie Ihre E-Mail-Adresse und Ihr Passwort ein.",
  gesperrt: "Zu viele Versuche. Bitte versuchen Sie es in 15 Minuten erneut.",
  link: "Der Link ist ungültig oder abgelaufen. Bitte fordern Sie einen neuen an.",
};
const NOTICES: Record<string, string> = {
  abgemeldet: "Sie wurden abgemeldet.",
  gesendet: "Falls ein Konto mit dieser E-Mail-Adresse besteht, erhalten Sie in Kürze eine E-Mail mit einem Link.",
  "kein-zugang": "Für dieses Konto besteht derzeit kein Zugang. Bitte wenden Sie sich an die Salonleitung.",
};

/** Reads the session + ?weiter/?fehler/?hinweis at request time (inside <Suspense>). */
async function LoginContent({ searchParams }: { searchParams: PageProps<"/anmelden">["searchParams"] }) {
  const sp = await searchParams;
  const weiter = safeNext(one(sp.weiter), "");
  const fehler = one(sp.fehler);
  const hinweis = one(sp.hinweis);

  if (!authEnabled()) {
    return <div className="mt-10"><AuthMessage kind="info">Die Anmeldung ist in dieser Umgebung nicht aktiviert.</AuthMessage></div>;
  }

  const ctx = await getAuthContext();
  // Signed in with valid access → straight on (never back here: no loop).
  if (ctx.enabled && ctx.userId && ctx.access) {
    const a = ctx.access;
    const target = weiter && allowedTarget(a, weiter) ? weiter : homeFor(a);
    redirect(a.mfaRequired && a.aal !== "aal2" ? `/anmelden/mfa?weiter=${encodeURIComponent(target)}` : target);
  }

  // Signed in but without access (deactivated / no profile): explain and offer sign-out only.
  if (ctx.enabled && ctx.userId && !ctx.access) {
    return (
      <div className="mt-10 space-y-6">
        <AuthMessage kind="error">{NOTICES["kein-zugang"]}</AuthMessage>
        <form method="post" action="/abmelden"><AuthButton>Abmelden</AuthButton></form>
      </div>
    );
  }

  return (
    <form method="post" action="/anmelden/login" className="mt-10 space-y-6">
      <input type="hidden" name="weiter" value={weiter} />
      {fehler && ERRORS[fehler] && <AuthMessage kind="error">{ERRORS[fehler]}</AuthMessage>}
      {!fehler && hinweis && NOTICES[hinweis] && <AuthMessage kind="info">{NOTICES[hinweis]}</AuthMessage>}
      <AuthField id="login-email" name="email" label="E-Mail-Adresse" type="email" inputMode="email" autoComplete="username" autoFocus />
      <AuthField id="login-pw" name="passwort" label="Passwort" type="password" autoComplete="current-password" invalid={fehler === "anmeldung"} />
      <AuthButton>Anmelden</AuthButton>
      <p className="text-center text-sm text-white/60">
        <Link href="/anmelden/vergessen" className={authLink}>Passwort vergessen?</Link>
      </p>
    </form>
  );
}

export default function LoginPage({ searchParams }: PageProps<"/anmelden">) {
  return (
    <>
      <AuthTitle title="Anmeldung" intro="Zugang für das Team von Perfectly Hair. Konten werden ausschließlich per Einladung vergeben." />
      <Suspense fallback={<div className="mt-10 h-72" aria-busy="true" />}>
        <LoginContent searchParams={searchParams} />
      </Suspense>
      <p className="mt-10 text-center text-xs text-white/50">
        <Link href="/" className={authLink}>Zur Website</Link>
      </p>
    </>
  );
}
