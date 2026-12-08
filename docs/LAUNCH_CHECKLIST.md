# Production launch checklist

Status: 2026-12-05 (Step 12.1). Go-live is allowed only when **every** item marked **[GATE]** is
checked and recorded (date, person). Zero additional cost: no item requires a paid plan.
Roadmap and responsibilities: docs/REMAINING_WORK.md §8.

## A. Database and environments
- [x] Environment marker installed; this project = `production`, `pre_launch` (Step 12.1)
- [x] Destructive tools (pgTAP, trials, E2E, clean-up, seeds) refuse production without an explicit authorisation; database-side guard in every generated SQL; fail closed without marker (Step 12.1)
- [x] Vercel preview and client-demo deployments cannot use the production project (app gate, Step 12.1)
- [x] **[GATE]** (done 2026-12-07, owner-authorised 180 min, revoked afterwards: pgTAP **937/937**; E2E run 1 369/370 — one TOTP code at the 30-s boundary under the VPN-skewed PC clock; run 2 passed that check and stopped later on a network drop (`fetch failed`); every one of the 370 checks passed in at least one run) Final pre-production test run on the still empty database — only with the owner's written approval and a time-limited authorisation (`authorize-test-run.mjs`); all suites + E2E green; authorisation revoked afterwards
- [x] **[GATE]** (2026-12-07: both runs cleaned up and verified; database read-only check: 0 users, profiles, employees, customers, appointments, applications, files) Clean-up verified after that run (0 users, employees, customers, appointments, files)
- [ ] **[GATE]** Immediate public-page cache invalidation verified in an environment with a **correct clock** (production build, not under the E2E test clock): unpublish/republish a service → `/preise`; publish/roll back a CMS page → page; publish site settings → footer — each visible on the first request after the change. (Under the dev PC's VPN-skewed clock this is recorded only as information; verified once on 2026-12-06 with a local production build, §25.9 #7.)
- [x] **[GATE]** (2026-12-07: new secret key `vercel_production`, old `default` deleted, legacy JWT keys disabled, DB password reset; verified read-only) Owner rotates the database password and the secret key (Supabase dashboard); `.env.local` updated locally; old values invalid
- [x] **[GATE]** (2026-12-07, verified) Owner sets `pre_launch = false` in the SQL console (from then on no destructive tool can ever run against production): `select set_config('ph.environment_change','confirmed',true); update private.environment set pre_launch = false, note = 'live seit <Datum>';`
- [ ] Migrations reproducible: a fresh project built from `supabase/migrations` passes all suites (verified at the latest during the restore rehearsal or the next on-demand dev project)

## B. Backup and restore — DEFERRED by owner decision 2026-12-06 (not a launch gate; limitation documented in docs/BACKUP_RESTORE.md)
- [ ] (deferred) First encrypted backup export (data, Auth, Storage) — docs/BACKUP_RESTORE.md §2–4
- [ ] (deferred) Restore rehearsal on a **temporary isolated** Free project (owner approval), marker `restore`, production marker not imported, verification per §5 recorded with date and duration
- [ ] (deferred) Rehearsal project deleted, local env file and decrypted dump copies deleted
- [ ] Weekly backup routine agreed (who, where, encryption password in the password manager)

## C. Authentication and e-mail
- [x] **[GATE]** Supabase Auth: site URL + redirect URLs (production domain), Auth security settings, TOTP MFA — configured by the owner 2026-12-06 (confirm once: public sign-up off, minimum password length 10, redirect allow-list covers `https://perfectly-hair.de/auth/confirm**`)
- [x] **[GATE]** SMTP via Resend (free tier) with German templates; sender domain `perfectly-hair.de` verified — owner 2026-12-06 (confirm once: invite/recovery templates use `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite|recovery`)
- [x] **[GATE]** (2026-12-07: `info@perfectly-hair.de`, super_admin, TOTP verified, sign-in/logout tested on production 2026-12-08; MFA currently on the developer's phone → handover item in HANDOVER_CHECKLIST) First super admin via `supabase/bootstrap/first-super-admin.md` (owner e-mail + authenticator app)
- [ ] Auth test with an unmodified system clock (CI or another machine)

## D. Public forms and legal texts
- [x] **[GATE]** Cloudflare Turnstile production widget + keys in Vercel (Production) — owner 2026-12-06
- [x] **[GATE]** Server-side Turnstile hostname validation (`siteverify` response `hostname` must be the production host; test secrets refused on every Vercel deployment) — implemented 2026-12-06 (SR1, unit tests 15/15). Set `TURNSTILE_ALLOWED_HOSTNAMES=www.perfectly-hair.de` in Vercel Production **only** if `www` is served and listed in the widget
- [ ] **[GATE]** Legal review: Datenschutz (forms, Turnstile, hosting, Supabase, Resend, media) and Impressum; texts entered in the CMS and published with the legal confirmation
- [ ] **[GATE]** Privacy-notice versions created, marked as reviewed and activated (requests, applications)
- [ ] Owner decisions entered: durations, cancellation policy (if published), public-holiday opening, retention periods (legal confirmation)

## E. Vercel and code
- [x] **[GATE]** Local `main` reconciled with `origin/main` incl. client-demo Turbopack fix (`8bb4e5d`, 2026-12-06); build, lint, typecheck, unit tests green. Push only with approval (fast-forward)
- [x] **[GATE]** (2026-12-07: all 7 variables set by the owner, `SUPABASE_SECRET_KEY` Sensitive) Vercel production variables in the **Production** scope only — set by the owner 2026-12-06: `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `SUPABASE_PRODUCTION_PROJECT_REF` (also Preview). **Open:** `SUPABASE_SECRET_KEY` (Sensitive) after the key rotation (12.6). **Never** in Vercel: `SUPABASE_DB_URL`, `DEMO_*` (Production), `DASHBOARD_PREVIEW`, `E2E_*`, `AUTH_TEST_LINK_DELIVERY`, `PH_CONFIRM_TARGET`, `SUPABASE_CLI_BIN`. Not needed while business e-mail stays disabled: `RESEND_API_KEY`, `EMAIL_FROM`, `CRON_SECRET`
- [ ] **[GATE]** Preview scope: no production keys (the app gate blocks them anyway)
- [x] (2026-12-07: apex A → Vercel, www CNAME + 308 redirect, Let's Encrypt certificate, mail records unchanged, sitemap on https://perfectly-hair.de) Domain + DNS, `NEXT_PUBLIC_SITE_URL`, sitemap/canonical checked
- [x] (2026-12-07 `12c94a2`, fix 2026-12-08 `88205d1`) Deployment by the owner after approval

## F. After deployment
- [ ] Smoke test: public pages, request form (Turnstile), sign-in + MFA, dashboard pages, one document upload/download, one report export
- [ ] **[GATE]** Real-device test: iPhone Safari, Android Chrome (sign-in, forms, dashboards)
- [ ] Real data entered by the owner (employees + invitations, schedules, compensation agreements)
- [ ] Search Console, Google Business Profile
- [ ] Client demo ended (`DEMO_*` rotated/removed, share link revoked)
- [ ] Antivirus rule for CVs and HR documents communicated
- [ ] Dependency re-check (C17) done

## G. Production configuration reference (2026-12-06)

Vercel → Project → Settings → Environment Variables. "Sensitive" = Vercel's write-only secret
flag (value cannot be read back). `NEXT_PUBLIC_*` values are compiled into the browser bundle at
build time: they are public by design and a change needs a new deployment.

| Variable | Value / source | Vercel environment | Type | Status |
| --- | --- | --- | --- | --- |
| `NEXT_PUBLIC_SITE_URL` | `https://perfectly-hair.de` (the canonical host; Supabase Site URL and Turnstile hostname check use it) | Production | plain (public) | set by owner |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase → Project Settings → Data API → Project URL | Production | plain (public) | set |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase → Project Settings → API Keys → publishable key | Production | plain (public) | set |
| `SUPABASE_SECRET_KEY` | Supabase → API Keys → **new** secret key created during rotation (H4) | **Production only** | **Sensitive** | open — after rotation. Without it `/api/anfrage`, `/api/bewerbung`, rate limits, invitations and admin actions answer 503/fail |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Cloudflare → Turnstile → widget → Site Key | Production | plain (public) | set |
| `TURNSTILE_SECRET_KEY` | Cloudflare → Turnstile → widget → Secret Key (never a `1x…/2x…/3x…` test key — refused in every Vercel environment) | **Production only** | **Sensitive** | set (confirm the Sensitive flag) |
| `TURNSTILE_ALLOWED_HOSTNAMES` | `www.perfectly-hair.de` **only if** www is served directly and listed in the widget; not needed when www redirects to the apex | Production | plain | optional, not set |
| `SUPABASE_PRODUCTION_PROJECT_REF` | project id (the part before `.supabase.co`) | Production **and** Preview | plain | set |
| `SUPABASE_PREVIEW_PROJECT_REF` | only if a separate dev project exists | Preview | plain | not set (previews get no database — intended) |
| `RESEND_API_KEY`, `EMAIL_FROM`, `CRON_SECRET` | business e-mail outbox (Step 10) — disabled | Production (later) | key + cron: Sensitive | not needed now (Auth e-mails use the SMTP inside Supabase) |
| `VERCEL`, `VERCEL_ENV` | set automatically by Vercel | – | system | – |

**Never on Vercel:** `SUPABASE_DB_URL`, `DASHBOARD_PREVIEW`, `DEMO_*` (Production), `E2E_*`,
`AUTH_TEST_LINK_DELIVERY`, `PH_CONFIRM_TARGET`, `SUPABASE_CLI_BIN`, `PH_PG_BIN`, `PH_BACKUP_*`, `RESTORE_*`.
Local only: `.env.local` (production tooling: URL, publishable key, secret key, `SUPABASE_DB_URL`) and
`.env.restore.local` (temporary rehearsal project) — both git-ignored.

## H. Order of the remaining production steps (each step needs the owner's approval)

| # | Step | Who | Why this position |
| --- | --- | --- | --- |
| H1 | ~~Restore rehearsal Part A~~ — **deferred** (owner decision 2026-12-06) | – | – |
| H1-old | (was) Owner approves ONE temporary Free project → restore rehearsal **Part A** (synthetic data + test super admin with TOTP), docs/BACKUP_RESTORE.md §8.4 | Owner (project, password) + Claude (scripts) | proves backup/restore incl. Auth and MFA before anything real exists |
| H2 | Final pre-production test run on the empty production DB (time-limited authorisation) → clean-up verified → authorisation revoked | Owner authorises, Claude runs | last time destructive tests may touch production |
| H3 | Push `main` to GitHub (approval) — **no** automatic production deployment yet, or deploy only after H4 | Owner approves | code incl. SR1 + Turbopack fix |
| H4 | **Credential rotation:** reset the database password; create a new secret key and delete the old one (Supabase → API Keys); update `.env.local` locally; set `SUPABASE_SECRET_KEY` (Sensitive, Production) in Vercel | Owner | old values were used on the development PC and in test tooling |
| H5 | Close pre-launch: `pre_launch = false` (SQL in §A) — from now on no destructive tool can ever run against production | Owner | after H2/H4, before any real person exists in the database |
| H6 | Production deployment (approval), check it on the `*.vercel.app` URL (public pages; forms stay disabled — no active privacy version) | Owner approves; Claude checks | – |
| H7 | **Domain:** Vercel → Domains → add `perfectly-hair.de` (+ `www` as redirect). At IONOS change **only** the web records Vercel shows (apex A record, `www` CNAME). **Keep** MX (`mx00/mx01.ionos.de`), SPF, DMARC, `resend._domainkey`, `send.*` records | Owner | invitation links and the Turnstile hostname check use `https://perfectly-hair.de` |
| H8 | First super admin (supabase/bootstrap/first-super-admin.md) on the live domain, MFA enrolled | Owner | needs the domain (H7) and SMTP |
| H9 | ~~Restore rehearsal Part B~~ — **deferred**; (was) Restore rehearsal **Part B** with a real production backup (now with the owner's Auth data) → verify → temporary project deleted; weekly backup routine starts | Owner + Claude | gate B of this checklist |
| H10 | Legal review → privacy versions activated → public forms open; real-device tests; smoke test §F | Owner + reviewer | forms open last |
| H11 | Search Console, Business Profile, end the client demo | Owner | – |
