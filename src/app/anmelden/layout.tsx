import type { Metadata } from "next";
import { LogoMark } from "@/components/brand/LogoMark";

export const metadata: Metadata = {
  title: { absolute: "Anmeldung – Perfectly Hair by Gabriel" },
  robots: { index: false, follow: false },
};

/** Shared frame of all sign-in pages (same monochrome style as the client-demo access page). */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-ink px-4 py-12 text-white sm:py-16">
      <div className="w-full max-w-md">
        <LogoMark decorative className="mx-auto h-12 w-12 text-white sm:h-14 sm:w-14" />
        <p className="mt-6 text-center text-eyebrow uppercase text-white/60 sm:mt-8">Perfectly Hair by Gabriel</p>
        {children}
      </div>
    </main>
  );
}
