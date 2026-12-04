"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Dialog } from "@/components/dashboard/interactive";
import { Field, btn, inputCls } from "@/components/dashboard/ui";
import type { Option } from "@/features/staff/types";
import { useApi } from "./useApi";

type Draft = {
  firstName: string; lastName: string; email: string; phone: string; position: string; employmentType: string;
  employmentStart: string; contractHoursWeek: string; vacationDaysYear: string; audiences: string[]; invite: boolean; role: "staff" | "admin";
};
const EMPTY: Draft = { firstName: "", lastName: "", email: "", phone: "", position: "", employmentType: "", employmentStart: "", contractHoursWeek: "", vacationDaysYear: "", audiences: [], invite: false, role: "staff" };
const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")));

/** Reads ?neu=1 (quick action on the overview). Must sit inside <Suspense>. */
export function CreateEmployeeFromUrl(props: { types: Option[]; canInviteAdmins: boolean }) {
  return <CreateEmployee {...props} initialOpen={useSearchParams().get("neu") === "1"} />;
}

/**
 * Creates an employee record (only what the admin enters — nothing is pre-filled or invented)
 * and optionally sends the account invitation through /api/konten/einladen.
 */
export function CreateEmployee({ types, canInviteAdmins, initialOpen = false }: { types: Option[]; canInviteAdmins: boolean; initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen);
  const [d, setD] = useState<Draft>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const { run, busy, toastNode } = useApi();
  const router = useRouter();
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  async function submit() {
    setError(null);
    if (d.firstName.trim().length < 1 || d.lastName.trim().length < 1) return setError("Bitte Vor- und Nachnamen angeben.");
    if (d.invite && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) return setError("Für die Einladung wird eine gültige E-Mail-Adresse benötigt.");
    const hours = numOrNull(d.contractHoursWeek), vac = numOrNull(d.vacationDaysYear);
    if ((hours !== null && (!Number.isFinite(hours) || hours < 0 || hours > 60)) || (vac !== null && (!Number.isFinite(vac) || vac < 0 || vac > 60))) {
      return setError("Wochenstunden und Urlaubstage bitte als Zahl zwischen 0 und 60 angeben.");
    }
    const created = await run("/api/personal/mitarbeiter-anlegen", {
      firstName: d.firstName, lastName: d.lastName, email: d.email, phone: d.phone, position: d.position || undefined,
      employmentType: d.employmentType || null, employmentStart: d.employmentStart, contractHoursWeek: hours, vacationDaysYear: vac, audiences: d.audiences,
    }, "Mitarbeiter angelegt.", "create");
    if (!created) return;
    if (d.invite) {
      await run("/api/konten/einladen", { email: d.email, role: d.role, employeeId: created.id }, "Mitarbeiter angelegt und eingeladen.", "create");
    }
    setOpen(false);
    setD(EMPTY);
    router.push(`/admin/employees/${created.id as string}`);
  }

  return (
    <>
      <button type="button" className={btn("primary")} onClick={() => setOpen(true)}>Mitarbeiter hinzufügen</button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Mitarbeiter hinzufügen" wide
        description="Nur die Angaben, die Ihnen vorliegen. Vertragsdaten können später ergänzt werden."
        footer={<>
          <button type="button" className={btn("secondary")} onClick={() => setOpen(false)}>Abbrechen</button>
          <button type="button" className={btn("primary")} onClick={submit} disabled={busy === "create"}>{busy === "create" ? "Wird gespeichert …" : "Speichern"}</button>
        </>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Vorname" htmlFor="ne-first"><input id="ne-first" className={inputCls} value={d.firstName} onChange={(e) => set("firstName", e.target.value)} autoComplete="off" /></Field>
          <Field label="Nachname" htmlFor="ne-last"><input id="ne-last" className={inputCls} value={d.lastName} onChange={(e) => set("lastName", e.target.value)} autoComplete="off" /></Field>
          <Field label="E-Mail (dienstlich)" htmlFor="ne-mail"><input id="ne-mail" type="email" className={inputCls} value={d.email} onChange={(e) => set("email", e.target.value)} autoComplete="off" /></Field>
          <Field label="Telefon" htmlFor="ne-phone"><input id="ne-phone" type="tel" className={inputCls} value={d.phone} onChange={(e) => set("phone", e.target.value)} autoComplete="off" /></Field>
          <Field label="Position" htmlFor="ne-pos"><input id="ne-pos" className={inputCls} value={d.position} onChange={(e) => set("position", e.target.value)} placeholder="z. B. Friseurin" /></Field>
          <Field label="Beschäftigungsart" htmlFor="ne-type">
            <select id="ne-type" className={inputCls} value={d.employmentType} onChange={(e) => set("employmentType", e.target.value)}>
              <option value="">– noch offen –</option>
              {types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>
          </Field>
          <Field label="Eintrittsdatum" htmlFor="ne-start"><input id="ne-start" type="date" className={inputCls} value={d.employmentStart} onChange={(e) => set("employmentStart", e.target.value)} /></Field>
          <Field label="Wochenstunden laut Vertrag" htmlFor="ne-hours" hint="Leer lassen, wenn noch nicht vereinbart."><input id="ne-hours" inputMode="decimal" className={inputCls} value={d.contractHoursWeek} onChange={(e) => set("contractHoursWeek", e.target.value)} /></Field>
          <Field label="Urlaubstage pro Jahr laut Vertrag" htmlFor="ne-vac" hint="Vorlage für den Jahresanspruch – kein gesetzlicher Standardwert."><input id="ne-vac" inputMode="decimal" className={inputCls} value={d.vacationDaysYear} onChange={(e) => set("vacationDaysYear", e.target.value)} /></Field>
          <fieldset className="sm:col-span-2">
            <legend className="mb-2 text-xs font-medium text-dash-muted">Bereiche</legend>
            <div className="flex flex-wrap gap-4 text-sm">
              {(["herren", "damen", "kinder"] as const).map((a) => (
                <label key={a} className="inline-flex items-center gap-2">
                  <input type="checkbox" checked={d.audiences.includes(a)} onChange={(e) => set("audiences", e.target.checked ? [...d.audiences, a] : d.audiences.filter((x) => x !== a))} />
                  {a === "herren" ? "Herren" : a === "damen" ? "Damen" : "Kinder"}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="space-y-3 rounded-lg border border-dash-border p-4 sm:col-span-2">
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={d.invite} onChange={(e) => set("invite", e.target.checked)} className="mt-1" />
              <span>Zugang per E-Mail einladen<span className="block text-xs text-dash-muted">Die Person legt ihr Passwort selbst fest. Ohne Einladung entsteht nur der Personaldatensatz.</span></span>
            </label>
            {d.invite && canInviteAdmins && (
              <Field label="Rolle" htmlFor="ne-role">
                <select id="ne-role" className={inputCls} value={d.role} onChange={(e) => set("role", e.target.value as Draft["role"])}>
                  <option value="staff">Mitarbeiter</option>
                  <option value="admin">Admin (mit Zwei-Faktor-Pflicht)</option>
                </select>
              </Field>
            )}
          </div>
        </div>
        {error && <p role="alert" className="mt-4 text-sm text-dash-text"><span className="font-semibold">Hinweis:</span> {error}</p>}
      </Dialog>
      {toastNode}
    </>
  );
}
