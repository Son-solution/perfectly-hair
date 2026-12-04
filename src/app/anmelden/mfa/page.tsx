import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthMessage, AuthTitle, one } from "@/components/auth/ui";
import { MfaPanel } from "@/components/auth/MfaPanel";
import { allowedTarget, homeFor, safeNext } from "@/features/auth/redirect";
import { getAuthContext } from "@/features/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

async function MfaContent({ searchParams }: { searchParams: PageProps<"/anmelden/mfa">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getAuthContext();
  if (!ctx.enabled || !ctx.userId) redirect("/anmelden");
  if (!ctx.access) redirect("/anmelden?hinweis=kein-zugang");
  const a = ctx.access;
  const weiter = safeNext(one(sp.weiter), "");
  const next = weiter && allowedTarget(a, weiter) ? weiter : homeFor(a);
  if (a.aal === "aal2") redirect(next);

  const { data } = await (await createSupabaseServerClient()).auth.mfa.listFactors();
  const verified = data?.totp.find((f) => f.status === "verified") ?? null;

  return (
    <>
      {one(sp.hinweis) === "passwort" && <div className="mt-8"><AuthMessage kind="info">Ihr Passwort wurde gespeichert.</AuthMessage></div>}
      <MfaPanel mode={verified ? "verify" : "enroll"} factorId={verified?.id ?? null} next={next} required={a.mfaRequired} />
    </>
  );
}

export default function MfaPage({ searchParams }: PageProps<"/anmelden/mfa">) {
  return (
    <>
      <AuthTitle title="Zwei-Faktor-Bestätigung" intro="Für Verwaltungskonten ist ein zweiter Faktor Pflicht: ein 6-stelliger Code aus einer Authenticator-App auf Ihrem Telefon." />
      <Suspense fallback={<div className="mt-10 h-72" aria-busy="true" />}>
        <MfaContent searchParams={searchParams} />
      </Suspense>
      <form method="post" action="/abmelden" className="mt-10 text-center">
        <button type="submit" className="text-sm text-white/60 underline decoration-white/40 underline-offset-4 hover:decoration-white">Abmelden</button>
      </form>
    </>
  );
}
