"use client";

import { useState } from "react";
import { Card, Field, btn, inputCls } from "@/components/dashboard/ui";
import { useApi } from "@/components/dashboard/personal/useApi";

/** Owner decisions for appointment requests (settings.manage + MFA). Saved in booking_settings. */
export function BookingSettingsCard({ privacyVersion, staffMayDecide, staffMayCancel }: { privacyVersion: string | null; staffMayDecide: boolean; staffMayCancel: boolean }) {
  const { run, busy, toastNode } = useApi();
  const [f, setF] = useState({ privacyVersion: privacyVersion ?? "", staffMayDecide, staffMayCancel });
  return (
    <div className="mt-6">
      <Card title="Anfragen: Datenschutz & Mitarbeiterregeln" description="Ohne Version der Datenschutzhinweise bleibt das öffentliche Anfrageformular deaktiviert (zusätzlich zu den Turnstile-Schlüsseln).">
        <div className="grid gap-3 text-sm md:grid-cols-[1fr_1fr_auto] md:items-end">
          <Field label="Version der Datenschutzhinweise (Terminanfrage)" hint="Erst eintragen, wenn der Text auf /datenschutz final ist." htmlFor="bs-priv">
            <input id="bs-priv" className={inputCls} placeholder="z. B. 2027-01" value={f.privacyVersion} onChange={(e) => setF({ ...f, privacyVersion: e.target.value })} />
          </Field>
          <div className="space-y-2 pb-1">
            <label className="flex items-center gap-2"><input type="checkbox" checked={f.staffMayDecide} onChange={(e) => setF({ ...f, staffMayDecide: e.target.checked })} /> Mitarbeiter dürfen eigene Anfragen annehmen/ablehnen</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={f.staffMayCancel} onChange={(e) => setF({ ...f, staffMayCancel: e.target.checked })} /> Mitarbeiter dürfen eigene Termine stornieren</label>
          </div>
          <button type="button" className={btn("primary", "sm")} disabled={!!busy} onClick={() => run("/api/termine/einstellungen", {
            privacyVersion: f.privacyVersion.trim() || null, staffMayDecide: f.staffMayDecide, staffMayCancel: f.staffMayCancel,
          }, "Einstellungen gespeichert")}>Speichern</button>
        </div>
      </Card>
      {toastNode}
    </div>
  );
}
