import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthButton, AuthField, AuthMessage, AuthTitle, one } from "@/components/auth/ui";
import { PASSWORD_MIN } from "@/features/auth/password";
import { safeNext } from "@/features/auth/redirect";
import { getAuthContext } from "@/features/auth/session";

const ERRORS: Record<string, string> = {
  laenge: `Das Passwort muss mindestens ${PASSWORD_MIN} und höchstens 72 Zeichen lang sein.`,
  ungleich: "Die beiden Eingaben stimmen nicht überein.",
  schwach: "Dieses Passwort ist zu einfach. Bitte wählen Sie ein anderes.",
  gleich: "Bitte wählen Sie ein anderes Passwort als bisher.",
  gesperrt: "Zu viele Versuche. Bitte versuchen Sie es später erneut.",
  fehler: "Das Passwort konnte nicht gespeichert werden. Bitte versuchen Sie es erneut.",
};

async function PasswordForm({ searchParams }: { searchParams: PageProps<"/anmelden/passwort">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getAuthContext();
  if (!ctx.enabled || !ctx.userId) redirect("/anmelden?fehler=link");
  const fehler = one(sp.fehler);
  const weiter = safeNext(one(sp.weiter), "");
  return (
    <form method="post" action="/anmelden/passwort/speichern" className="mt-10 space-y-6">
      <input type="hidden" name="weiter" value={weiter} />
      {fehler && ERRORS[fehler] && <AuthMessage kind="error">{ERRORS[fehler]}</AuthMessage>}
      {ctx.email && (
        <p className="text-sm text-white/60">Konto: <span className="text-white">{ctx.email}</span></p>
      )}
      {/* hidden username field helps password managers save the right account */}
      <input type="email" name="username" autoComplete="username" defaultValue={ctx.email ?? ""} hidden readOnly />
      <AuthField id="pw-new" name="passwort" label="Neues Passwort" type="password" autoComplete="new-password" autoFocus
        hint={`Mindestens ${PASSWORD_MIN} Zeichen. Am besten ein Satz oder eine Passphrase aus mehreren Wörtern.`} invalid={!!fehler} />
      <AuthField id="pw-repeat" name="wiederholung" label="Passwort wiederholen" type="password" autoComplete="new-password" invalid={fehler === "ungleich"} />
      <AuthButton>Passwort speichern</AuthButton>
    </form>
  );
}

export default function SetPasswordPage({ searchParams }: PageProps<"/anmelden/passwort">) {
  return (
    <>
      <AuthTitle title="Passwort festlegen" intro="Legen Sie ein persönliches Passwort für Ihr Konto fest. Niemand im Salon kennt oder sieht dieses Passwort." />
      <Suspense fallback={<div className="mt-10 h-80" aria-busy="true" />}>
        <PasswordForm searchParams={searchParams} />
      </Suspense>
    </>
  );
}
