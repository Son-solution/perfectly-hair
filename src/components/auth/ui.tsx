import type { ReactNode } from "react";

/** Building blocks of the sign-in pages (server components, monochrome, mobile-first). */

export function AuthTitle({ title, intro }: { title: string; intro?: ReactNode }) {
  return (
    <>
      <h1 className="mt-3 text-center font-display text-3xl sm:text-4xl">{title}</h1>
      {intro && <p className="mt-4 text-center text-sm leading-relaxed text-white/70">{intro}</p>}
    </>
  );
}

export function AuthField({
  id, name, label, type = "text", autoComplete, required = true, autoFocus = false, hint, invalid = false, inputMode, defaultValue,
}: {
  id: string; name: string; label: string; type?: string; autoComplete?: string; required?: boolean; autoFocus?: boolean;
  hint?: string; invalid?: boolean; inputMode?: "text" | "email" | "numeric"; defaultValue?: string;
}) {
  return (
    <div>
      <label htmlFor={id} className="text-eyebrow uppercase text-white/60">{label}</label>
      <input
        id={id}
        name={name}
        type={type}
        required={required}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        inputMode={inputMode}
        defaultValue={defaultValue}
        aria-invalid={invalid || undefined}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className="mt-3 block w-full rounded-none border-b border-white/40 bg-transparent py-3 text-base outline-none focus:border-white sm:text-lg"
      />
      {hint && <p id={`${id}-hint`} className="mt-2 text-xs text-white/50">{hint}</p>}
    </div>
  );
}

export function AuthButton({ children }: { children: ReactNode }) {
  return (
    <button type="submit" className="inline-flex min-h-12 w-full items-center justify-center bg-white px-7 text-[0.8125rem] font-medium uppercase tracking-[0.2em] text-ink hover:bg-mist focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
      {children}
    </button>
  );
}

export function AuthMessage({ kind, children }: { kind: "error" | "info"; children: ReactNode }) {
  return (
    <p role={kind === "error" ? "alert" : "status"} className={kind === "error" ? "border-l-2 border-white pl-3 text-sm text-white" : "border-l border-white/40 pl-3 text-sm text-white/75"}>
      {children}
    </p>
  );
}

export const authLink = "underline decoration-white/40 underline-offset-4 hover:decoration-white";

/** One value of a search param (Next passes string | string[]). */
export const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
