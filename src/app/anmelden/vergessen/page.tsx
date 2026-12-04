import Link from "next/link";
import { Suspense } from "react";
import { AuthButton, AuthField, AuthMessage, AuthTitle, authLink, one } from "@/components/auth/ui";

async function ResetForm({ searchParams }: { searchParams: PageProps<"/anmelden/vergessen">["searchParams"] }) {
  const sp = await searchParams;
  const fehler = one(sp.fehler);
  return (
    <form method="post" action="/anmelden/vergessen/senden" className="mt-10 space-y-6">
      {fehler === "ungueltig" && <AuthMessage kind="error">Bitte geben Sie eine gültige E-Mail-Adresse ein.</AuthMessage>}
      <AuthField id="reset-email" name="email" label="E-Mail-Adresse" type="email" inputMode="email" autoComplete="username" autoFocus />
      <AuthButton>Link anfordern</AuthButton>
    </form>
  );
}

export default function ForgotPasswordPage({ searchParams }: PageProps<"/anmelden/vergessen">) {
  return (
    <>
      <AuthTitle title="Passwort vergessen" intro="Geben Sie die E-Mail-Adresse Ihres Kontos ein. Wir senden Ihnen einen Link, mit dem Sie ein neues Passwort festlegen." />
      <Suspense fallback={<div className="mt-10 h-48" aria-busy="true" />}>
        <ResetForm searchParams={searchParams} />
      </Suspense>
      <p className="mt-10 text-center text-sm text-white/60">
        <Link href="/anmelden" className={authLink}>Zurück zur Anmeldung</Link>
      </p>
    </>
  );
}
