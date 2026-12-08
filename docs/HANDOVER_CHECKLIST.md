# Handover checklist — open items before delivery

Living list of everything that must be done before the project is handed to the salon.
Update it whenever an item is completed or a new gap appears. Last update: 2026-12-06 (after Phase 5B Step 12.1 + owner configuration 12.2–12.4).

## Current status (2026-12-06)
| Item | State |
| --- | --- |
| Completed and committed locally | Phase 5B Steps 1–11 (Step 11: `e7d8628`), Step 12.1 production protection (`ae3920c`), SR1 Turnstile hostname validation (`a196a61`), reconciliation merge with `origin/main` incl. Turbopack fix (`8bb4e5d`), backup/restore tooling + production configuration reference (commit after it) |
| Database | Supabase production (EU, Ireland), marker `production`, `pre_launch = false` since 2026-12-07; one account (`info@perfectly-hair.de`, super_admin); no customer/appointment data yet |
| Test protection | destructive tools refuse this database unless the owner explicitly authorises a time-limited window; **no authorisation active** |
| Last verification | 2026-12-07 final pre-production run (owner-authorised, revoked): pgTAP 937/937; E2E 369/370 + rerun covering the remaining check (failures caused by the VPN-skewed clock / network drops on the dev PC, not by the application); clean-up verified, database empty; unit tests 53/53; typecheck/lint/build green |
| GitHub / Vercel | **live since 2026-12-07** on https://perfectly-hair.de (Vercel Pro of the developer — owner decision 2026-12-08: hosting and technical maintenance stay with the developer; no ownership transfer for now) |
| Configured by the owner (2026-12-06, manually) | Resend domain `perfectly-hair.de` verified; Supabase custom SMTP via Resend, German Auth templates, Site URL + redirect URL, Auth security settings, TOTP MFA; Cloudflare Turnstile production widget; Vercel Production variables `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `SUPABASE_PRODUCTION_PROJECT_REF` (+ Preview); no redeploy |
| Not done yet (by decision) | `SUPABASE_SECRET_KEY` in Vercel (after key rotation, 12.6); Vercel domain/DNS; backup + restore rehearsal (12.7); final pre-production run + key rotation + closing pre-launch (12.6); merge/push (12.8); deployment; first super admin (12.10); legal review + privacy versions |

### Next actions
1. **Owner:** remaining Step-12.2 answers (approval of the temporary restore project, backup place/rhythm + encryption password holder, owner e-mail + authenticator for the first super admin, legal reviewer); approve the backup/restore plan (docs/BACKUP_RESTORE.md §7). Never send keys or passwords in chat.
2. **Claude — after approval:** restore rehearsal Part A on the temporary project, then the order in docs/LAUNCH_CHECKLIST.md §H (H2–H11). Backup tooling, SR1 and the branch reconciliation are done locally.
3. Then Steps 12.3–12.11 in `docs/REMAINING_WORK.md` §8; launch gates in `docs/LAUNCH_CHECKLIST.md` (incl. mandatory backup/restore rehearsal and the cache-invalidation check with a correct clock in Step 12.6).

## A. Needed from the owner
- [ ] Impressum data: owner name, e-mail, USt-IdNr. or Kleinunternehmer status, Handwerkskammer, Betriebsnummer
- [ ] Salon e-mail address (public contact + notification recipient `siteSettings.notificationEmail`)
- [x] Real prices per audience — from the official price list (Dec 2026), Damen by hair length (Kurz / Mittel / Lang). Open: confirm Kinder split (Jungen ab 20 € / Mädchen bis 13 J. ab 28 €)
- [x] Which services are offered for which audience — taken from the price list
- [ ] Duration of every service per audience (needed for appointments and online booking) — enter in Leistungen & Preise
- [ ] Approval of all German texts
- [ ] Cancellation policy; booking approval mode (auto / manual / hybrid)
- [ ] May employees accept/decline their own requests (database default: yes) and cancel their own appointments (default: no)? `booking_settings.staff_may_decide_own / staff_may_cancel_own`
- [ ] Retention period for customer data and appointment history (report-only today, docs/PHASE_5B_ARCHITECTURE.md §20.5). Needs legal confirmation
- [ ] Wording of the optional marketing consent on the request form (currently: unchecked checkbox, salon news by e-mail/SMS, revocable anytime)
- [ ] Retention period for job applications (proposal: 6 months after rejection). Needs legal confirmation; then enter it in Bewerbungen → Datenschutz & Fristen
- [ ] Optional longer retention of applications with consent (talent pool): yes/no and how many months
- [ ] Accept unsolicited applications? (database default: yes, as the Karriere text says)
- [ ] Real job vacancies (title, description, requirements, type, deadline) — none are invented
- [ ] Who besides the owner may see applications (`applications.manage`)?
- [ ] Attendance rules: tolerance for late arrival / early departure, credit for salon closures and "Sonstige" absences, which admins/managers record their own time
- [ ] Communication: may employees write to each other? Retention of messages/notifications/announcements; who publishes announcements (`settings.manage`)
- [ ] Decision on real-time updates (Supabase Realtime needs a short-lived token in the browser) — until then polling every 60 s
- [ ] E-mail notifications: only after SMTP/Resend approval (sender domain, SPF/DKIM)
- [ ] Compensation agreements per employee from the employment contracts (hourly/fixed, overtime rate only if agreed)
- [ ] Payroll: who prepares and who approves (two persons recommended; single-admin mode only if there is no second person)
- [ ] Tax advisor: confirm payroll assumptions (docs §23.8) and the import layout of the handover file; verify minimum-wage rates
- [ ] Legal confirmation of the working-time assumptions and retention periods (docs/PHASE_5B_ARCHITECTURE.md §22.6, §22.9)
- [ ] Is the salon closed on public holidays (Hessen)? Database: `locations.closed_on_public_holidays`, currently NULL = treated as closed
- [ ] Online-booking rules (only needed if online booking is switched on later): minimum notice, maximum advance days, slot interval
- [ ] Real photos of salon and work (optional; stock images are labelled "Symbolbild")
- [ ] Team page: names, roles, portraits with consent (page is hidden until then) — Mitarbeiter → Foto & Website (consent date + proof), then Website → Einstellungen → Team-Seite sichtbar
- [ ] Retention decisions per category (Einstellungen → Datenschutz & Aufbewahrung) — legal confirmation first; report-only until Step 12
- [ ] Privacy-notice versions: create, mark as legally reviewed, activate (Einstellungen → Datenschutz)
- [ ] Staff list (names + e-mails) for account invitations

## B. Accounts / services (set up by the developer or owner, owned by the salon)
- [x] Hosting: the owner has a paid Vercel plan (commercial use allowed). Keep usage within the included limits; no plan upgrade
- [ ] Supabase Free: avoid the 7-day inactivity pause (regular use by the salon counts). Independent backups + restore drill **deferred by owner decision 2026-12-06** — limitation explained to the client at handover (docs/BACKUP_RESTORE.md)
- [ ] Production guard active (environment marker = production) and keys rotated before real data; development project only on demand; temporary isolated project for the restore rehearsal — owner approval (docs/REMAINING_WORK.md §8)
- [ ] CV antivirus: organisational rule "open CVs only on a device with current antivirus" or ClamAV on a salon device (docs §22.13)
- [ ] Supabase project, region **Frankfurt (eu-central-1)**, owned by the salon or developer, not by the assistant
- [ ] Resend account + API key (e-mail sending)
- [ ] Domain + DNS records (website and e-mail sender: SPF / DKIM)
- [ ] Vercel production environment variables (Supabase, Resend, `NEXT_PUBLIC_SITE_URL`)
- [ ] Supabase Auth settings before the first real invitation (docs/PHASE_5B_ARCHITECTURE.md §18.6):
  - custom SMTP (Resend);
  - e-mail templates with the `token_hash` link, German texts;
  - Site URL + redirect URLs;
  - minimum password length 10, leaked-password protection, "Secure password change";
  - optional: shorter JWT expiry.
- [x] First super admin created 2026-12-07 (`info@perfectly-hair.de`)
- [ ] **Hand over the Super Admin account securely:** the developer set the password and holds the TOTP factor today. At handover, in the client's presence: client sets a new password (Konto → Passwort ändern / reset link to info@perfectly-hair.de), client enrols the TOTP factor on their own phone (+ a second device), developer's factor is removed afterwards; optionally a second super admin for the salon manager. Procedure in docs/PRODUCTION_TEST_PLAN.md §13
- [ ] Manual test of sign-in, MFA and logout on a real iPhone and Android phone (desktop browsers tested 2026-12-08: activation, password, MFA, second browser, session, logout, /admin blocked after logout)
- [ ] Authentication test with an unmodified system clock (e.g. GitHub Actions or another machine). The dev PC's clock is VPN-controlled
- [ ] Employee data (Step 5): enter real employees only after go-live approval. Per person:
  - employment type, contract hours and annual entitlement per year (from the employment contract);
  - schedule.
- [ ] Legal confirmation of the leave assumptions (docs/PHASE_5B_ARCHITECTURE.md §19.5):
  - collective agreement;
  - carry-over and expiry;
  - half days;
  - self-recorded absences of the owner.
- [ ] **Cloudflare Turnstile** (free, owner account): add the site (production domain + localhost), set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` in Vercel (Production), redeploy. Until then the public request form stays disabled (docs/PHASE_5B_ARCHITECTURE.md §20.4)
- [x] Open UI from Steps 5–6 completed in Step 11: per-user permissions, documents and photo upload, team profiles with consent, multi-location assignment, type configuration, settings, reports, CMS (remaining small items: docs/BACKLOG.md §A)

## C. Technical — Phase 5B (Supabase + Auth)
- [ ] Database migrations, Row Level Security, server-side role checks (docs/DATABASE.md, docs/DASHBOARDS.md §5)
- [ ] Real login for admin and staff (invitations, own passwords, deactivate without deleting data)
- [x] Replace demo data in all dashboards with real data (live mode; the protected client demo keeps its demo data) — Step 11
- [x] Admin edits saved for real: Leistungen & Preise (with price history), Website (CMS with drafts, preview, versions), Einstellungen, booking mode — Step 11
- [x] **Job application form (/karriere)** → vacancies, applications, private CV bucket (PDF only, signature check, quarantine), logged downloads, admin "Bewerbungen" (Step 7). Open: e-mail notice (Step 10), Turnstile keys + privacy version (B), virus scanner (C11 in BACKLOG)
- [x] **Request form ("Termin anfragen & Rückruf erhalten")** → `customers` + `appointments` (status requested), admin Termine → Anfragen, Turnstile, rate limit, duplicate check, server validation (Step 6). Open: e-mail to the salon (Step 10), Turnstile keys (B)
- [x] Notification centre with real data (Step 10; 60-s polling, Realtime is an owner/security decision)
- [x] Attendance with server time, no offline clocking; corrections with originals kept; monthly accounts; audit (Step 8)
- [x] Walk-in rule (Herren Friday/Saturday) also enforced on the server (Steps 2 + 6, database)
- [x] Dashboard preview gate replaced by real authentication in production (2026-12-08, `88205d1`: it had caused a 404 on /admin after the first sign-in; all earlier test builds used DASHBOARD_PREVIEW=local)

## D. Before go-live
- [ ] Merge `client-demo` fixes into `main`, especially `turbopackFileSystemCacheForBuild: false` in `next.config.ts`. Without it Vercel served stale CSS and the dashboards looked white
- [ ] Final Datenschutz text: forms (incl. Cloudflare Turnstile, legal basis Art. 6 (1) b, optional marketing consent), applications, hosting (Vercel), Supabase, Resend. Then raise `PRIVACY_NOTICE_VERSION` in `src/app/api/anfrage/route.ts`
- [ ] Legal review of Impressum and Datenschutz
- [ ] Test on real devices (iPhone Safari, Android Chrome), especially login and forms
- [ ] Domain live, `NEXT_PUBLIC_SITE_URL` set, sitemap and canonical URLs correct
- [ ] Google Search Console + Google Business Profile
- [ ] End the client demo: rotate or delete `DEMO_*` variables, revoke the Vercel shareable link, delete the `client-demo` branch if no longer needed
- [ ] Never set `DEMO_ENVIRONMENT` or `DASHBOARD_PREVIEW` in Production

## E. Later (not required for launch)
- [ ] Online booking (mode ONLINE_ONLY / BOTH). Only after the availability engine and double-booking protection are tested
- [ ] 3D experience — removed from the code on 2026-12-02 (was an isolated prototype at `/3d-preview`). Restorable from git history (tag `pre-phase4` / commits before the removal) if wanted later

## Current state of the public forms
| Form | Today | After Phase 5B |
| --- | --- | --- |
| Termin anfragen & Rückruf | **Built (Step 6).** Disabled until the Turnstile keys are set; then stored as a request in Supabase, visible in Admin → Termine → Anfragen | + e-mail to the salon (Step 10) |
| Bewerbung (/karriere) | **Built (Step 7).** Disabled until the Turnstile keys AND the privacy-notice version (Bewerbungen → Datenschutz & Fristen) are set; then stored with the CV in a private bucket, visible in Admin → Bewerbungen | + e-mail notice without attachment (Step 10) |
