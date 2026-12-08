"use client";

import Link from "next/link";
import { useState } from "react";
import { ConfirmDialog, Dialog } from "@/components/dashboard/interactive";
import { fmtDay, useApi } from "@/components/dashboard/personal/useApi";
import { Badge, EmptyState, Field, Table, Td, Th, btn, inputCls } from "@/components/dashboard/ui";
import { ROLE_DE, type HistoryRow, type PermissionRow, type UserRow } from "@/features/admin/types";
import { Section } from "./SettingsLive";

const ACTION_DE: Record<string, string> = {
  insert: "angelegt", update: "geändert", delete: "entfernt", invite_sent: "Einladung versendet", invite_failed: "Einladung fehlgeschlagen",
  account_suspended: "Zugang gesperrt", account_reactivated: "Zugang freigegeben", mfa_reset: "Zweiter Faktor zurückgesetzt", invite_withdrawn: "Einladung zurückgezogen",
};

/** Benutzer & Rollen: overview, invitations, roles, individual permissions, status, MFA reset, history. */
export function UsersRoles({ data, canRoles, me }: { data: { users: UserRow[]; permissions: PermissionRow[] }; canRoles: boolean; me: string }) {
  const { run, busy, toastNode } = useApi();
  const [invite, setInvite] = useState({ email: "", role: "admin" as UserRow["role"], firstName: "", lastName: "" });
  const [roleOf, setRoleOf] = useState<UserRow | null>(null);
  const [rightsOf, setRightsOf] = useState<UserRow | null>(null);
  const [suspend, setSuspend] = useState<UserRow | null>(null);
  const [mfa, setMfa] = useState<UserRow | null>(null);
  const [history, setHistory] = useState<{ user: UserRow; rows: HistoryRow[] } | null>(null);
  const superAdmins = data.users.filter((u) => u.role === "super_admin" && u.isActive).length;

  async function openHistory(u: UserRow) {
    const r = await run("/api/verwaltung/verlauf", { userId: u.userId }, "Verlauf geladen.", `h-${u.userId}`);
    if (r) setHistory({ user: u, rows: (r.rows as HistoryRow[]) ?? [] });
  }

  return (
    <>
      <Section title="Benutzer" description={`${data.users.length} Konten · Anmeldung nur per Einladung · Admins nur mit zweitem Faktor. Standortzugriff von Mitarbeitern ergibt sich aus ihren Standorten im Mitarbeiterprofil.`}>
        {data.users.length === 0 ? <EmptyState title="Noch keine Konten" text="Das erste Super-Admin-Konto wird bei der Inbetriebnahme angelegt (siehe Übergabe-Checkliste)." /> : (
          <Table label="Benutzer">
            <thead><tr><Th>Person</Th><Th>Rolle</Th><Th>Status</Th><Th>Sicherheit</Th><Th className="text-right">Aktionen</Th></tr></thead>
            <tbody>
              {data.users.map((u) => {
                const self = u.userId === me;
                const lastSuper = u.role === "super_admin" && u.isActive && superAdmins <= 1;
                return (
                  <tr key={u.userId}>
                    <Td className="font-medium">{u.employeeName ?? u.email}<span className="block text-xs font-normal text-dash-muted">{u.email}{self ? " · Sie" : ""}</span></Td>
                    <Td>{ROLE_DE[u.role]}{u.overrides && u.overrides.length > 0 && <span className="block text-xs text-dash-muted">{u.overrides.length} individuelle Rechte</span>}</Td>
                    <Td>{!u.isActive ? <Badge tone="strike">Gesperrt</Badge> : !u.invitationAccepted ? <Badge tone="dashed">Eingeladen</Badge> : <Badge tone="outline">Aktiv</Badge>}
                      <span className="block text-xs text-dash-muted">{u.lastSignInAt ? `zuletzt ${fmtDay(u.lastSignInAt)}` : "noch nie angemeldet"}</span></Td>
                    <Td>{u.mfaEnrolled ? "2. Faktor eingerichtet" : <span className="text-dash-muted">ohne 2. Faktor</span>}</Td>
                    <Td className="text-right">
                      <div className="flex flex-wrap justify-end gap-1">
                        {canRoles && !self && <button type="button" className={btn("ghost", "sm")} disabled={lastSuper} title={lastSuper ? "Der letzte aktive Super-Admin bleibt geschützt." : undefined} onClick={() => setRoleOf(u)}>Rolle</button>}
                        {canRoles && !self && u.role !== "super_admin" && <button type="button" className={btn("ghost", "sm")} onClick={() => setRightsOf(u)}>Rechte</button>}
                        {!self && (u.isActive
                          ? <button type="button" className={btn("ghost", "sm")} disabled={lastSuper} onClick={() => setSuspend(u)}>Sperren</button>
                          : <button type="button" className={btn("ghost", "sm")} disabled={busy === `un-${u.userId}`} onClick={() => run("/api/konten/entsperren", { userId: u.userId }, "Zugang freigegeben.", `un-${u.userId}`)}>Freigeben</button>)}
                        {canRoles && !self && u.mfaEnrolled && <button type="button" className={btn("ghost", "sm")} onClick={() => setMfa(u)}>2FA zurücksetzen</button>}
                        {!self && !u.invitationAccepted && <button type="button" className={btn("ghost", "sm")} onClick={() => run("/api/konten/einladung-zurueckziehen", { userId: u.userId }, "Einladung zurückgezogen.", `w-${u.userId}`)}>Einladung zurückziehen</button>}
                        <button type="button" className={btn("ghost", "sm")} disabled={busy === `h-${u.userId}`} onClick={() => openHistory(u)}>Verlauf</button>
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Section>

      <Section title="Einladen" description="Mitarbeiterkonten werden im Mitarbeiterprofil (Zugang) eingeladen. Hier: Verwaltungskonten. Ohne eingerichteten E-Mail-Versand (SMTP) kann keine Einladung zugestellt werden.">
        <div className="grid gap-3 md:grid-cols-4 md:items-end">
          <Field label="E-Mail" htmlFor="u-mail"><input id="u-mail" type="email" className={inputCls} value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} /></Field>
          <Field label="Vorname" htmlFor="u-fn"><input id="u-fn" className={inputCls} value={invite.firstName} onChange={(e) => setInvite({ ...invite, firstName: e.target.value })} /></Field>
          <Field label="Nachname" htmlFor="u-ln"><input id="u-ln" className={inputCls} value={invite.lastName} onChange={(e) => setInvite({ ...invite, lastName: e.target.value })} /></Field>
          <Field label="Rolle" htmlFor="u-role">
            <select id="u-role" className={inputCls} value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value as UserRow["role"] })}>
              <option value="admin" disabled={!canRoles}>Admin{canRoles ? "" : " (nur Super-Admin)"}</option>
              <option value="super_admin" disabled={!canRoles}>Super-Admin{canRoles ? "" : " (nur Super-Admin)"}</option>
            </select>
          </Field>
        </div>
        <div className="mt-3 flex justify-end">
          <button type="button" className={btn("primary", "sm")} disabled={!canRoles || busy === "invite" || !invite.email.includes("@")}
            onClick={async () => { if (await run("/api/konten/einladen", { email: invite.email, role: invite.role, ...(invite.firstName && invite.lastName ? { firstName: invite.firstName, lastName: invite.lastName } : {}) }, "Einladung versendet.", "invite")) setInvite({ ...invite, email: "", firstName: "", lastName: "" }); }}>Einladen</button>
        </div>
        <p className="mt-2 text-xs text-dash-muted">Mitarbeiter einladen: <Link href="/admin/employees" className="underline underline-offset-2">Mitarbeiter</Link> → Profil → Zugang.</p>
      </Section>

      <Section title="Rollen und Standardrechte" description="Standardrechte je Rolle sind fest hinterlegt (Sicherheitskonzept). Abweichungen werden je Person mit Begründung vergeben.">
        <Table label="Rechte">
          <thead><tr><Th>Recht</Th><Th>Hinweis</Th></tr></thead>
          <tbody>{data.permissions.map((p) => <tr key={p.key}><Td>{p.label}<span className="block text-xs text-dash-muted"><code>{p.key}</code></span></Td><Td className="text-xs text-dash-muted">{p.superAdminOnly ? "nur Super-Admin, nie einzeln vergebbar" : p.isSensitive ? "sensibel – nur mit zweitem Faktor wirksam" : ""}</Td></tr>)}</tbody>
        </Table>
      </Section>

      {roleOf && <RoleDialog user={roleOf} onClose={() => setRoleOf(null)} />}
      {rightsOf && <RightsDialog user={rightsOf} permissions={data.permissions} onClose={() => setRightsOf(null)} />}
      <ConfirmDialog open={!!suspend} onClose={() => setSuspend(null)} title={`Zugang sperren: ${suspend?.employeeName ?? suspend?.email ?? ""}`} confirmLabel="Sperren" requireReason
        description="Alle Sitzungen werden beendet; die Daten bleiben erhalten." onConfirm={async (reason) => { if (suspend) await run("/api/konten/sperren", { userId: suspend.userId, reason }, "Zugang gesperrt.", "suspend"); setSuspend(null); }} />
      <ConfirmDialog open={!!mfa} onClose={() => setMfa(null)} title="Zweiten Faktor zurücksetzen" confirmLabel="Zurücksetzen"
        description="Die Person muss bei der nächsten Anmeldung einen neuen zweiten Faktor einrichten. Bitte nur nach Rücksprache (z. B. Handy verloren)."
        onConfirm={async () => { if (mfa) await run("/api/konten/mfa-zuruecksetzen", { userId: mfa.userId }, "Zweiter Faktor zurückgesetzt.", "mfa"); setMfa(null); }} />
      <Dialog open={!!history} onClose={() => setHistory(null)} wide title={`Verlauf: ${history?.user.employeeName ?? history?.user.email ?? ""}`} description="Rollen-, Rechte- und Kontoänderungen (unveränderliches Protokoll).">
        {history && (history.rows.length === 0 ? <EmptyState title="Keine Einträge" /> : (
          <ul className="space-y-2 text-sm">
            {history.rows.map((h, i) => (
              <li key={i} className="border-b border-dash-border pb-2">
                <span className="text-xs text-dash-muted">{new Date(h.occurredAt).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })} · {h.actor}</span>
                <span className="block">{h.table === "public.profile_permission_overrides" ? `Recht ${String((h.newData ?? h.oldData)?.permission ?? "")}: ${h.action === "delete" ? "zurück zum Standard" : String(h.newData?.effect) === "grant" ? "zusätzlich erteilt" : "entzogen"}` : h.fields?.includes("role") ? `Rolle: ${ROLE_DE[h.oldData?.role as UserRow["role"]] ?? "–"} → ${ROLE_DE[h.newData?.role as UserRow["role"]] ?? "–"}` : ACTION_DE[h.action] ?? h.action}</span>
                {h.reason && <span className="block text-xs text-dash-muted">Begründung: {h.reason}</span>}
              </li>
            ))}
          </ul>
        ))}
      </Dialog>
      {toastNode}
    </>
  );
}

function RoleDialog({ user, onClose }: { user: UserRow; onClose: () => void }) {
  const { run, busy, toastNode } = useApi();
  const [role, setRole] = useState(user.role);
  const [reason, setReason] = useState("");
  return (
    <Dialog open onClose={onClose} title={`Rolle ändern: ${user.employeeName ?? user.email}`} description="Nur Super-Admins ändern Rollen; die eigene Rolle und der letzte aktive Super-Admin sind geschützt."
      footer={<><button type="button" className={btn("ghost")} onClick={onClose}>Abbrechen</button>
        <button type="button" className={btn("primary")} disabled={busy === "role" || role === user.role || reason.trim().length < 5}
          onClick={async () => { if (await run("/api/verwaltung/rolle", { userId: user.userId, role, reason }, "Rolle geändert.", "role")) onClose(); }}>Speichern</button></>}>
      <div className="space-y-3">
        <Field label="Neue Rolle" htmlFor="r-role">
          <select id="r-role" className={inputCls} value={role} onChange={(e) => setRole(e.target.value as UserRow["role"])}>
            <option value="staff" disabled={!user.employeeId}>Mitarbeiter{user.employeeId ? "" : " (braucht Mitarbeiterdatensatz)"}</option><option value="admin">Admin</option><option value="super_admin">Super-Admin</option>
          </select>
        </Field>
        <Field label="Begründung (Pflichtfeld, protokolliert)" htmlFor="r-why"><input id="r-why" className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
      {toastNode}
    </Dialog>
  );
}

function RightsDialog({ user, permissions, onClose }: { user: UserRow; permissions: PermissionRow[]; onClose: () => void }) {
  const { run, busy, toastNode } = useApi();
  const current = new Map((user.overrides ?? []).map((o) => [o.permission, o.effect]));
  const [state, setState] = useState<Record<string, "" | "grant" | "revoke">>(Object.fromEntries(permissions.map((p) => [p.key, current.get(p.key) ?? ""])));
  const [reason, setReason] = useState("");
  const changed = permissions.filter((p) => (current.get(p.key) ?? "") !== state[p.key]);
  async function save() {
    for (const p of changed) {
      const ok = await run("/api/verwaltung/recht", { userId: user.userId, permission: p.key, effect: state[p.key] || null, reason }, "Rechte gespeichert.", "rights");
      if (!ok) return;
    }
    onClose();
  }
  return (
    <Dialog open onClose={onClose} wide title={`Individuelle Rechte: ${user.employeeName ?? user.email}`}
      description={`Rolle: ${ROLE_DE[user.role]}. „Standard“ = Recht der Rolle. Super-Admin-Rechte können nie einzeln vergeben werden; sensible Rechte wirken nur mit zweitem Faktor.`}
      footer={<><button type="button" className={btn("ghost")} onClick={onClose}>Abbrechen</button>
        <button type="button" className={btn("primary")} disabled={busy === "rights" || changed.length === 0 || reason.trim().length < 5} onClick={save}>{changed.length ? `${changed.length} Änderung(en) speichern` : "Speichern"}</button></>}>
      <div className="space-y-1">
        {permissions.map((p) => (
          <div key={p.key} className="flex flex-wrap items-center justify-between gap-2 border-b border-dash-border py-1.5 text-sm">
            <span>{p.label}{p.isSensitive && <Badge tone="muted" className="ml-1">sensibel</Badge>}</span>
            <select aria-label={p.label} className={`${inputCls} h-8 w-44 text-xs`} value={state[p.key]} onChange={(e) => setState({ ...state, [p.key]: e.target.value as "" | "grant" | "revoke" })}>
              <option value="">Standard der Rolle</option>
              <option value="grant" disabled={p.superAdminOnly}>Zusätzlich erteilen</option>
              <option value="revoke">Entziehen</option>
            </select>
          </div>
        ))}
        <div className="pt-3"><Field label="Begründung (Pflichtfeld, protokolliert)" htmlFor="rg-why"><input id="rg-why" className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} /></Field></div>
      </div>
      {toastNode}
    </Dialog>
  );
}
