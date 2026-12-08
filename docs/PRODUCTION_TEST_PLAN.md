# Production test plan — dashboard, website and handover (2026-12-08)

Manual, step-by-step verification on **https://perfectly-hair.de** after go-live. Automated E2E
can no longer run against production (`pre_launch = false`, by design), so every section is
executed by the developer in the browser while Claude verifies the stored data **read-only** in
Supabase. A section is closed only when every item passed or its defect was fixed, deployed and
re-tested.

## 0. Rules for test data
| Rule | Detail |
| --- | --- |
| Marker | every test record starts with **`TEST`** (e.g. `TEST Kundin Erika`, `TEST Vollzeit`), phone numbers `0611 0000xxx`, e-mails `…@example.invalid` (never delivered) |
| Real e-mails | only to an address the developer controls and approved for the test (staff invitation, password reset). Never to customers, applicants or salon staff |
| Super Admin | `info@perfectly-hair.de` is never deleted, deactivated or downgraded |
| Public forms | stay closed (no active privacy-notice version) until the legal configuration is complete |
| Clean-up | §15 — through the dashboard's own functions (cancel, anonymise, deactivate, archive). The audit log keeps entries by design; anonymised/deactivated TEST rows may remain and are clearly marked |
| Defects | stop, report the exact page + action + message, Claude fixes, deploys, the item is repeated |

Legend per item: **Action** (developer in the browser) → **Expected** → **DB check** (Claude, read-only).

## 1. Navigation, overview, account
1. `/admin` loads: today's overview, tiles, notification bell, sidebar with every section; no error.
2. Open every sidebar entry once: Termine, Anfragen, Kunden, Mitarbeiter, Abwesenheiten, Zeiterfassung, Lohnvorbereitung, Nachrichten, Berichte, Leistungen & Preise, Bewerbungen, Website, Einstellungen → each page renders (empty states are fine).
3. Light/dark display, collapsed sidebar on a narrow window.
4. Logout → `/admin` redirects to `/anmelden`; login + MFA → back to the requested page.

## 2. Einstellungen (7 tabs)
1. **Salon & Standorte**: enter Inhaber/in, USt-IdNr., Kammer, contact e-mail (real salon data if available, otherwise leave empty) → save → reload shows the values. DB: `business_settings`.
2. **Öffnungszeiten**: change one day, add one exception (TEST date in the future) → save → `/kontakt` and footer show it (§3 cache check).
3. **Buchung**: approval mode, staff rules → save → reload. DB: `booking_settings`.
4. **Beschäftigung & Abwesenheit**: add employment type `TEST Typ` and absence type → visible in employee forms.
5. **Betriebsregeln**: overview loads.
6. **Datenschutz & Aufbewahrung**: create privacy versions only in the legal step (not now); retention decisions stay report-only.
7. **Benutzer & Rollen**: list shows the super admin; role/permission overview loads.

## 3. Leistungen & Preise → public website
1. Edit one price (e.g. +1 €) → save → `/preise` shows the new price on the **first** reload (cache invalidation gate). Revert afterwards → `/preise` shows the old price. DB: price history has both versions.
2. Enter the duration of one service per audience → saved.
3. Unpublish one service → disappears from `/preise`/`/leistungen`; republish → back.
4. Change order → public order follows.

## 4. Website (CMS)
1. **Seiten**: edit a text on one page as draft → **Vorschau** shows the draft, public page still old → **Veröffentlichen** → public page shows it on first reload → **Versionen → Zurücksetzen** → old text is back.
2. **Einstellungen**: change the footer tagline → publish → footer; revert.
3. **Medien**: upload a small test image (`TEST-bild.jpg`) → appears in the library; storage usage shown.
4. **Galerie**: add the test image to the gallery → `/galerie`; remove again.
5. Team page stays hidden (`/team` = 404).

## 5. Mitarbeiter, Einladungen, Berechtigungen
1. **Neu**: create `TEST Mara Beispiel` (e-mail = the approved developer test address) → profile page opens.
2. Tabs of the profile: Stammdaten, Zugang, Leistungen, Dienstplan (with breaks), Abwesenheiten, Dokumente, Foto & Website, Standorte, Verlauf → each saves and reloads correctly.
3. **Zugang → Einladen** (role `staff`) → invitation e-mail arrives at the test address → accept, set password → staff lands on `/staff`, never on `/admin` (try `/admin` → redirected).
4. Permissions: as admin grant/revoke one permission → staff sees/loses the related function; staff cannot open other employees' data.
5. Deactivate access → staff can no longer sign in; reactivate → works again (data kept).

## 6. Dienstplan & Abwesenheiten
1. Admin creates a week schedule for TEST Mara with a planned break → staff `/staff/schedule` shows it.
2. Staff requests leave → admin `/admin/leave` approves/rejects → staff sees the status; balance updates.
3. Conflict: appointment in an absence is refused or warned.

## 7. Zeiterfassung
1. Staff `/staff/attendance`: clock in → break → clock out (server time).
2. Admin **Heute** shows the session; **Korrekturen**: staff requests a correction → admin approves (original kept).
3. **Mitarbeiter & Monat**: monthly account; **Regeln** loads.

## 8. Lohnvorbereitung
1. Compensation agreement for TEST Mara (hourly, fictional rate) in the employee profile.
2. **Monat**: prepare the month → approve (dual or single mode per rule) → export XLSX/PDF opens.
3. Staff `/staff/compensation` shows only the released summary.

## 9. Kunden, Termine, Anfragen
1. **Kunden**: create `TEST Kundin Erika` (`0611 0000001`, `erika@example.invalid`) → search finds her; edit; duplicate hint with a second TEST customer → merge.
2. **Termine**: new appointment for TEST Erika with TEST Mara → confirm → reschedule → complete; second one → cancel; overlap with an absence/break is refused.
3. Staff `/staff/appointments` sees only own appointments.
4. **Anfragen** inbox loads (public form closed → empty).

## 10. Bewerbungen
1. **Stellen**: create a draft `TEST Friseur/in (bitte ignorieren)` → not on `/karriere`; publish → on `/karriere`; close/archive → gone. (Only while testing; never leave it published.)
2. **Bewerbungen** list and **Datenschutz & Fristen** load. Submitting applications waits for the legal step.

## 11. Nachrichten, Ankündigungen, Benachrichtigungen
1. Admin → message to TEST Mara → staff `/staff/nachrichten` receives it (≤ 60 s polling) → reply → admin sees it.
2. Announcement → staff `/staff/ankuendigungen`.
3. Bell notifications for leave/correction requests; mark as read.
4. **Einstellungen**: staff-to-staff messaging stays off unless decided.

## 12. Dokumente, Berichte, Exporte
1. Upload `TEST-vertrag.pdf` to TEST Mara (shared with employee) → staff `/staff/dokumente` downloads it; non-shared document invisible to staff.
2. **Berichte**: open each of the 9 reports with a date filter; export CSV, XLSX, PDF → files open; export log lists them.

## 13. Super Admin handover (later, with the client present)
1. Developer signs in (password + own TOTP) → adds a **second** authenticator on the **client's** phone (`/anmelden/mfa` → weiteres Gerät, only possible from an MFA-verified session) → client confirms the code.
2. Client sets a **new password** via „Passwort vergessen“ on `/anmelden` (link to `info@perfectly-hair.de`) → signs in with the new password + own TOTP.
3. Developer's factor is removed (Supabase → Authentication → Users → user → MFA factors) → developer can no longer sign in to the dashboard.
4. Optional: client invites a second super admin (salon manager) → break-glass safety.
5. Read-only check by Claude: exactly the expected factors, last sign-in by the client.
Hosting/maintenance stays with the developer (Vercel Pro, Supabase organisation) — decision 2026-12-08.

## 14. Mobile (iPhone Safari, Android Chrome)
Public pages (menu, Karriere, Preise), login + MFA, `/admin` overview, Termine, Kunden, one save action, `/staff` area incl. clock in/out, logout.

## 15. Clean-up of test data (through the dashboard)
Cancel TEST appointments; anonymise TEST customers; close TEST vacancy; deactivate TEST Mara's access and set employment end; delete TEST media/gallery entries and TEST documents where the UI allows; revert settings, prices and texts. Claude lists every remaining `TEST` record read-only. Audit entries stay (immutable by design).

## 16. Backup and restore — free plan (proposal, owner decision)
Supabase Free has no downloadable backups and no point-in-time recovery. Free options, no extra service:
| Level | What | Who / where | Restores |
| --- | --- | --- | --- |
| 1 | Monthly exports from **Berichte** (XLSX/PDF: customers, appointments, attendance, payroll, employees) | client, on a salon device, kept with the business records | business records for reference (not a technical restore) |
| 2 | Monthly **encrypted full backup** with the existing `supabase/scripts/backup-export.mjs` (schema, data incl. Auth, Storage files; AES-256, password known only to the client) | developer as hosting provider; the encrypted folder is moved to the client's storage (USB in the salon + client cloud) and deleted from the developer PC right after | full technical restore |
| 3 | Restore test once (and after major changes) into a **temporary free project** (allowed: 2 active free projects), deleted the same day | developer, with the client's approval | proves Level 2 works |
Decision needed: Level 1 only, or Levels 1–3 (recommended). Nothing is set up without approval.

## 17. Results of the automated production UI test (2026-12-07/08)

Executed by Claude with Playwright (installed Chrome, real sign-in incl. MFA done by the developer,
no bypass of authentication, RLS or production guards). Every save was verified read-only in the
database; public reflection was checked with a separate visitor browser.

| Section | Result | Notes |
| --- | --- | --- |
| 1 Pages (desktop + mobile) | ✅ 56/56 | 14 dashboard + 14 public pages, no console/network errors, no horizontal overflow |
| 2 Einstellungen | ✅ | save/revert; walk-in text visible on the website on the **first** request (cache-invalidation gate passed); exception + holiday added/removed |
| 3 Leistungen & Preise | ✅ | TEST service: publish → `/preise` first request; price change kept in history; unpublish → gone; archived |
| 4 Website-CMS | ✅ | draft → admin preview → not public → discard; visitors get the 404 page on `/vorschau`; media upload (WebP) + delete. Publication not exercised on a real page on purpose (first publish pins a page to the CMS) — happens with the legal texts |
| 5 Mitarbeiter, Einladung, Rechte | ✅ | TEST employee + one invitation (developer address); staff sign-in; staff blocked from `/admin`, customer list, admin APIs (403); service qualification required for confirmation |
| 6 Dienstplan & Abwesenheit | ✅ | schedule with planned break; exception; leave needs an entitlement (correctly refused before), request → admin approval → visible to staff |
| 7 Zeiterfassung | ✅ | clock in / break / end (server time); future corrections refused; correction for yesterday → admin approval, original kept |
| 8 Lohnvorbereitung | ✅ (partial by design) | rules enforced: account must be closed after month end, compensation versions only forward, no submission without compensation, dual approval; exports XLSX/PDF; staff sees nothing unreleased, export 403. Full approval chain needs a second admin and a closed month with compensation |
| 9 Kunden & Termine | ✅ | request with new customer → confirm with assignment; double booking refused; move into planned break refused; reschedule, note, cancel/reject with reason; customer edit, note, history |
| 10 Bewerbungen | ✅ | vacancy draft (not public) → published (on `/karriere` first request) → closed (gone) → archived. Submissions wait for the legal step |
| 11 Nachrichten & Ankündigungen | ✅ | admin ↔ staff message + reply; announcement draft → publish → visible to staff |
| 12 Dokumente & Berichte | ✅ | shared PDF downloadable by staff (signed URL), internal one 403; report exports deliver files; staff 403 |
| 15 Clean-up | ✅ | staff logged out, account locked (ban) and employment ended; TEST customers merged + anonymised; documents deleted (storage empty); announcement, vacancy, service archived; settings reverted. Audit log unchanged |

Defects found and fixed during the test:
1. **Timestamps without time zone** (React hydration error #418 around midnight; server HTML showed the previous day) → all instant-based dates formatted in `Europe/Berlin` (`71184e5`).
2. **`/vorschau` not excluded in robots.txt** → added (`a565442`).
Earlier the same day: dashboard preview gate caused a 404 after sign-in (`88205d1`).

Remaining TEST traces (intended, clearly marked): archived TEST service, vacancy and announcement;
terminated + locked TEST employee with her schedule, leave, attendance, compensation and a November
draft payroll record; two anonymised customer rows with one cancelled and one rejected appointment;
the TEST conversation; audit entries. Not deletable by design (retention/audit).

Still to test by hand: real iPhone/Android devices (layout was checked with a mobile viewport), the
public forms after the legal configuration, payroll final approval with a second admin.
