# Production launch checklist

Status: 2026-12-05 (Step 12.1). Go-live is allowed only when **every** item marked **[GATE]** is
checked and recorded (date, person). Zero additional cost: no item requires a paid plan.
Roadmap and responsibilities: docs/REMAINING_WORK.md §8.

## A. Database and environments
- [x] Environment marker installed; this project = `production`, `pre_launch` (Step 12.1)
- [x] Destructive tools (pgTAP, trials, E2E, clean-up, seeds) refuse production without an explicit authorisation; database-side guard in every generated SQL; fail closed without marker (Step 12.1)
- [x] Vercel preview and client-demo deployments cannot use the production project (app gate, Step 12.1)
- [ ] **[GATE]** Final pre-production test run on the still empty database — only with the owner's written approval and a time-limited authorisation (`authorize-test-run.mjs`); all suites + E2E green; authorisation revoked afterwards
- [ ] **[GATE]** Clean-up verified after that run (0 users, employees, customers, appointments, files)
- [ ] **[GATE]** Immediate public-page cache invalidation verified in an environment with a **correct clock** (production build, not under the E2E test clock): unpublish/republish a service → `/preise`; publish/roll back a CMS page → page; publish site settings → footer — each visible on the first request after the change. (Under the dev PC's VPN-skewed clock this is recorded only as information; verified once on 2026-12-06 with a local production build, §25.9 #7.)
- [ ] **[GATE]** Owner rotates the database password and the secret key (Supabase dashboard); `.env.local` updated locally; old values invalid
- [ ] **[GATE]** Owner sets `pre_launch = false` in the SQL console (from then on no destructive tool can ever run against production): `select set_config('ph.environment_change','confirmed',true); update private.environment set pre_launch = false, note = 'live seit <Datum>';`
- [ ] Migrations reproducible: a fresh project built from `supabase/migrations` passes all suites (verified at the latest during the restore rehearsal or the next on-demand dev project)

## B. Backup and restore — mandatory
- [ ] **[GATE]** First encrypted backup export (data, Auth, Storage) — docs/BACKUP_RESTORE.md §2–4
- [ ] **[GATE]** Restore rehearsal on a **temporary isolated** Free project (owner approval), marker `restore`, production marker not imported, verification per §5 recorded with date and duration
- [ ] **[GATE]** Rehearsal project deleted, local env file and decrypted dump copies deleted
- [ ] Weekly backup routine agreed (who, where, encryption password in the password manager)

## C. Authentication and e-mail
- [ ] **[GATE]** Supabase Auth: site URL + redirect URLs (production domain), public sign-up off, minimum password length 10, leaked-password protection, MFA enabled (docs §18.6)
- [ ] **[GATE]** SMTP via Resend (free tier) with German templates (`token_hash` links); sender domain verified (SPF/DKIM)
- [ ] **[GATE]** First super admin via `supabase/bootstrap/first-super-admin.md` (owner e-mail + authenticator app)
- [ ] Auth test with an unmodified system clock (CI or another machine)

## D. Public forms and legal texts
- [ ] **[GATE]** Cloudflare Turnstile site + keys (production scope)
- [ ] **[GATE]** Legal review: Datenschutz (forms, Turnstile, hosting, Supabase, Resend, media) and Impressum; texts entered in the CMS and published with the legal confirmation
- [ ] **[GATE]** Privacy-notice versions created, marked as reviewed and activated (requests, applications)
- [ ] Owner decisions entered: durations, cancellation policy (if published), public-holiday opening, retention periods (legal confirmation)

## E. Vercel and code
- [ ] **[GATE]** Local `main` reconciled with `origin/main` incl. client-demo fixes; final build, lint, typecheck, unit tests; push only with approval
- [ ] **[GATE]** Vercel production variables in the **Production** scope only: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `NEXT_PUBLIC_SITE_URL`, Turnstile keys, `SUPABASE_PRODUCTION_PROJECT_REF`; **never** `SUPABASE_DB_URL`, `DEMO_*`, `DASHBOARD_PREVIEW`, `E2E_*`, `AUTH_TEST_LINK_DELIVERY`, `PH_CONFIRM_TARGET` in Vercel
- [ ] **[GATE]** Preview scope: no production keys (the app gate blocks them anyway)
- [ ] Domain + DNS, `NEXT_PUBLIC_SITE_URL`, sitemap/canonical checked
- [ ] Deployment by the owner after approval

## F. After deployment
- [ ] Smoke test: public pages, request form (Turnstile), sign-in + MFA, dashboard pages, one document upload/download, one report export
- [ ] **[GATE]** Real-device test: iPhone Safari, Android Chrome (sign-in, forms, dashboards)
- [ ] Real data entered by the owner (employees + invitations, schedules, compensation agreements)
- [ ] Search Console, Google Business Profile
- [ ] Client demo ended (`DEMO_*` rotated/removed, share link revoked)
- [ ] Antivirus rule for CVs and HR documents communicated
- [ ] Dependency re-check (C17) done
