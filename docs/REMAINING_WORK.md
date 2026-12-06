# Remaining work — consolidated inventory after Phase 5B Step 11

Status: 2026-12-05. Sources: `docs/BACKLOG.md`, `docs/HANDOVER_CHECKLIST.md`,
`docs/PHASE_5B_ARCHITECTURE.md` §14–25, `docs/BACKUP_RESTORE.md`, review of every route.

Legend:
- **Owner** = needs the owner's decision or action (✔ / –).
- **Free** = possible without additional cost (✔ / ✖ / ?).
- **Blocker** = must be done before go-live (✔) or optional (–).

## 1. Route-by-route dashboard inventory (live mode)
| Route | Data | Functions | Remaining |
| --- | --- | --- | --- |
| `/admin` | real (Steps 6–10) | today, requests, attendance, leave, badges | revenue tile needs a POS (A19, optional) |
| `/admin/appointments` | real | requests, confirm/reject/assign/cancel, conflicts incl. planned breaks | location filter (A14, appears with a 2nd location) |
| `/admin/callbacks` | real | request inbox | – |
| `/admin/customers` | real | search, duplicates, merge, anonymise | – |
| `/admin/employees`, `/admin/employees/[id]` | real | profile, access, services, schedule with exact breaks + conflicts, leave, **documents**, **photo & team profile**, **locations** (with 2+ locations), history | location per shift in the editor (A5), warning outside opening hours (A7) |
| `/admin/attendance` | real | board, corrections, accounts, rules | – |
| `/admin/leave` | real | approvals | – |
| `/admin/payroll` | real | preparation, approvals, exports, rules | – |
| `/admin/nachrichten` | real | notifications, messages, announcements, e-mail status (disabled) | – |
| `/admin/reports` | **real (Step 11)** | 9 reports, filters, CSV/XLSX/PDF, export log | – |
| `/admin/services` | **real (Step 11)** | services, prices per audience/length/location, durations, publication, order, archive, qualifications, price history, category texts | durations to be entered by the owner |
| `/admin/applications` | real | applications, vacancies, privacy/retention | – |
| `/admin/website` | **real (Step 11)** | pages (texts, sections, SEO), settings, gallery, media library, drafts → preview → publish → versions → rollback | gallery/settings draft preview on the public layout (A28, optional) |
| `/admin/settings` | **real (Step 11)** | salon, locations, hours, exceptions, holidays, booking, audiences/walk-in, employment/absence types, rules overview, privacy versions, retention decisions, users & roles | – |
| `/staff` … `/staff/leave` | real | own data | – |
| `/staff/schedule` | real | shifts + exact planned breaks | – |
| `/staff/compensation` | real | released summaries + history incl. corrected versions | – |
| `/staff/dokumente` | **new (Step 11)** | own shared documents | – |
| `/staff/nachrichten`, `/staff/ankuendigungen` | real | – | – |
| Public pages | approved files + **published database content** | forms disabled until Turnstile/privacy version | owner content (§3) |
| `/vorschau/…` | drafts (admins only) | – | – |
Demo data remains only in the protected client demo (separate mode, never in production).

## 2. Remaining unfinished features
| # | Item | Status | Required work | Dependencies | Sec. | Owner | Free | Blocker |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A5/A14 | Location per shift, location filters | data + API ready | selectors in the schedule editor and lists | a second location | L | – | ✔ | – |
| A7 | Schedule warning outside opening hours | DB blocks appointments anyway | hint in the editor | – | L | – | ✔ | – |
| A18 | Several interviews, calendar invitation | one interview | table + ICS | – | L | – | ✔ | – |
| A19/A26 | Real revenue, commission from revenue | estimates only (labelled) | POS integration | POS choice | M | ✔ | ✖/? | – |
| A20 | Auto-cancel on erasure request | manual | only if decided | – | M | ✔ | ✔ | – |
| A24 | JArbSchG weekly checks | manual | weekly check | – | L | – | ✔ | – (✔ if minors are employed) |
| A27 | Location-scoped administrators | not implemented | location filters in all RLS policies | decision | **H** | ✔ | ✔ | – |
| A28 | Gallery/settings draft preview on the public layout | editor preview | preview route extension | – | L | – | ✔ | – |
| A29 | Navigation editing | protected in code | only if requested | – | L | ✔ | ✔ | – |
| R12 | Web Push | deferred | PWA | – | L | – | ✔ | – |
| R11 | Realtime | polling 60 s | token decision | security review | M | ✔ | ✔ | – |
| B5 | Retention/deletion job | report-only | Step 12+ after decisions | S6, L4 | **H** | ✔ | ✔ | – (✔ before real data ages) |

## 3. Owner decisions (enter in the dashboard; nothing was invented)
| # | Decision | Where | Until decided |
| --- | --- | --- | --- |
| S1 | Service durations per audience | Leistungen & Preise | confirmation needs a duration in the appointment |
| S2 | Cancellation policy, approval mode | Einstellungen → Buchung | none published; manual confirmation |
| S3 | Open on public holidays? | Einstellungen → Standorte | treated as closed |
| S5 | Attendance tolerances, closure/"Sonstige" credit | Zeiterfassung → Regeln | 0 min / no credit |
| S6 | Retention per category | Einstellungen → Datenschutz & Aufbewahrung (+ Bewerbungen, Nachrichten) | report-only |
| S7 | Unsolicited applications, talent pool, `applications.manage` holders | Bewerbungen / Benutzer & Rollen | allowed / not offered / admins |
| S8 | Payroll dual approval vs. single admin, compensation agreements | Lohnvorbereitung → Regeln, Mitarbeiter | dual approval; none entered |
| S9 | Staff-to-staff messages, announcement publishers | Nachrichten → Einstellungen | off; `settings.manage` |
| S10 | Kinder price split, approval of all German texts | Website / Leistungen | as in the content files |
| S11 | Team page on/off, team profiles with consent, real photos | Mitarbeiter → Foto & Website, Website → Einstellungen/Medien | team page hidden; stock images labelled |
| S12 | Location-scoped admins (A27), Realtime (R11), POS (A19) | – | not implemented |

## 4. Legal assumptions requiring professional confirmation
| # | Topic | Reference |
| --- | --- | --- |
| L1 | Leave rules (collective agreement, carry-over, half days) | §19.5 |
| L2 | Working-time assumptions (averaging Mon–Sat, rest period, Sunday/holiday), statutory values in the attendance rules | §22.6 |
| L3 | Payroll assumptions, minimum-wage rates | §23.8 |
| L4 | Retention periods (HGB/AO/EStG/ArbZG/MiLoG/AGG/GDPR) incl. HR documents and backups | §6, §11.7, §21.6, §22.9, §23.8, BACKUP_RESTORE §3 |
| L5 | Datenschutz texts (requests, applications, Turnstile, hosting, Supabase, Resend, CMS media) and Impressum; CMS publishes legal pages only with confirmation | HANDOVER D, §25.4 |
| L6 | Accountant/DATEV import layout | §23.7 |
| L7 | Consent wording for team profiles and photos | §25.2 |

## 5. Production configuration requirements
| # | Item | Status | Sec. | Owner | Free | Blocker |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | First super admin (bootstrap) | documented | **H** | ✔ | ✔ | ✔ |
| R2 | SMTP (Resend) + German Auth templates | not configured (approval) | M | ✔ | ✔ (free tier) | ✔ (invitations need e-mail) |
| R3 | Cloudflare Turnstile keys | forms disabled | M | ✔ | ✔ | ✔ for the public forms |
| R4 | Real-device tests (iPhone Safari, Android Chrome) | open | M | ✔ | ✔ | ✔ |
| R5 | Auth tests with an unmodified clock (CI/other machine) | open | M | – | ✔ | ✔ |
| R6 | Production safety guard (environment marker; destructive tests/clean-up refuse production) + rotate DB password + secret key; dev project only on demand (owner decision 2026-12-05) | planned (§8) | **H** | ✔ | ✔ | ✔ |
| R7 | Backups + **restore drill** | scripts ready + tools verified 2026-12-06 (BACKUP_RESTORE §8); **deferred by owner decision 2026-12-06** (no second project, no local client data); limitation documented | **H** | ✔ | ✔ | – (documented risk) |
| R8 | Vercel production env vars (no test variables) | open | **H** | ✔ | ✔ | ✔ |
| R9 | Reconcile `main` with `origin/main` (+ `client-demo` fixes) | **done locally 2026-12-06** (merge `8bb4e5d`, Turbopack fix included; push = fast-forward, only with approval) | M | ✔ (push) | ✔ | ✔ |
| R10 | Antivirus rule for CVs/HR documents | heuristics only | M | ✔ | ✔ | ✔ (organisational rule) |
| R13 | Dependency re-check (cross-spawn, glob) | 2026-12-13 | M | – | ✔ | – |
| R15 | Domain, DNS, sitemap/canonical, Search Console, Business Profile | open | L | ✔ | ✔ | ✔ (domain) |
| R16 | End the client demo | open | M | ✔ | ✔ | ✔ |
| R17 | Supabase Auth settings (site/redirect URLs, sign-up off, password policy, MFA) | documented §18.6 | **H** | ✔ | ✔ | ✔ |

## 6. Free-tier estimate (after Step 11)
Database < 50 MB for years at 5–25 employees (500 MB limit); Storage 50–200 MB (1 GB limit;
overview in Website → Medien); egress well below 5 GB (cached pages and images); Vercel within
the existing plan (no image optimisation used for uploads, reports on demand). Details: §24.4,
§25.7.

## 7. Launch blockers vs. optional improvements
- **Blockers:** R1, R2, R3 (public forms), R4, R5, R6 (production guard + key rotation), R7 (restore drill on a temporary isolated project), R8, R9, R10, R15, R16,
  R17; legal confirmations L4, L5 (texts before forms open); owner content needed for a correct
  website (S2 if a policy is published, S3, S10 approval).
- **Optional / later:** A5/A14, A7, A18, A19/A26, A20, A24 (unless minors), A27, A28, A29, R11,
  R12, B5 (before data reaches the first retention limit).

## 8. Step 12 — production launch plan (revised 2026-12-05)

Owner decision: **no permanent second Supabase project.** The existing project stays the
production database. A free development project is created only when database development or
testing requires it, and deleted afterwards. A **temporary isolated free project** is used for the
mandatory backup/restore rehearsal (owner approval required). No infrastructure change without
approval; no additional cost.

### 8.1 Guarantees (built in Step 12.1, code only — no infrastructure)
| # | Guarantee | How |
| --- | --- | --- |
| G1 | Migrations and seeds reproducible | all schema in `supabase/migrations` (+ rollback per migration); reference data seeded inside the migrations; a documented "fresh project" procedure applies them in order and verifies them with the schema snapshot + pgTAP suites |
| G2 | Destructive tests and clean-up blocked against production | a database **environment marker** (`private.environment`: `development` / `production`, changeable only by the owner in the SQL console) checked by every pgTAP suite, the E2E test, the clean-up SQL and the migration trial runner; they refuse to run when the marker says `production` — in addition to today's "no users / no customers" pre-flight. The marker is set to `production` at go-live (Step 12.6) |
| G3 | Development environments easy to recreate | script/runbook: create free project → `db push` → optional anonymised fixtures (no real data) → set marker `development` → `.env.development.local` (never committed) → run suites; teardown = delete the project |
| G4 | Backup/restore verification mandatory | launch checklist item that blocks go-live until the rehearsal (docs/BACKUP_RESTORE.md §5) has been recorded as successful |
| G5 | No real production data in development | dev projects get migrations + synthetic fixtures only; backups are restored only into the temporary rehearsal project, which is deleted right after verification |
| G6 | No additional cost | Free plan for every temporary project; nothing is upgraded |

### 8.2 Roadmap
| # | Task | Who | Approval |
| --- | --- | --- | --- |
| 12.1 | **Done (2026-12-05)**: marker + guards in all destructive tools (DB + Node), deployment gate, runbook `docs/DEV_ENVIRONMENT.md`, `docs/LAUNCH_CHECKLIST.md` (§26). Open: positive-path verification under an owner-approved authorisation | Claude | ✔ |
| 12.2 | **Done (owner, 2026-12-06):** decisions taken — domain `perfectly-hair.de`, Resend (free) as SMTP, Cloudflare Turnstile (free). Open from this list: approval of the temporary restore project, backup place/rhythm, owner e-mail for the first super admin, legal reviewer | **Owner** | – |
| 12.3 | **Done (owner, manually, 2026-12-06):** Supabase custom SMTP via Resend, German Auth e-mail templates, Site URL + redirect URL, Auth security settings, TOTP MFA. To confirm once: templates use the `token_hash` links, redirect allow-list covers `https://perfectly-hair.de/auth/confirm**`, public sign-up off, minimum password length 10 | **Owner** | ✔ |
| 12.4 | **Done (owner, manually, 2026-12-06):** Resend domain verification for `perfectly-hair.de` (SPF/DKIM), Cloudflare Turnstile production widget. Recommended (free): DMARC record; widget hostnames `perfectly-hair.de` (+ `www` if used) | **Owner** | ✔ |
| 12.5 | Legal review of Datenschutz/Impressum; texts entered in the CMS, published with confirmation; privacy versions reviewed + activated | **Owner** + professional; Claude assists | ✔ |
| 12.6 | Final test run on the still-empty production project (owner-approved authorisation) **incl. mandatory public-page cache-invalidation check with a correct clock**, then: rotate DB password + secret key, set `pre_launch = false` (from then on no destructive tool runs against production) | Claude runs tests; **Owner** authorises, rotates keys and closes pre-launch | ✔ |
| 12.7 | **Tooling ready (2026-12-06):** `backup-export.mjs` + `restore-verify.mjs`, built-in encryption, tools verified (BACKUP_RESTORE §8). Open: backup export + **restore rehearsal** on a temporary isolated free project — detailed plan in docs/BACKUP_RESTORE.md §7 (tools: PostgreSQL 17 client tools ZIP, free; owner creates/deletes the temporary project) | Claude (scripts, export, restore, verification) + **Owner** (approvals, project, encryption password) | ✔ |
| 12.8 | **Done locally (2026-12-06, `8bb4e5d`):** reconciled `main` with `origin/main`, Turbopack build-cache fix from client-demo; typecheck/lint/build green. Safety branch `safety/main-before-reconcile-2026-12-06`. Demo-only login tweaks of `client-demo` (e6b0165) intentionally not merged (demo ends at launch) | Claude (local); **push only with approval** | ✔ |
| 12.9 | Vercel production variables — **partly done (owner, 2026-12-06):** `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` (Production), `SUPABASE_PRODUCTION_PROJECT_REF` (Production + Preview). **Pending:** `SUPABASE_SECRET_KEY` (Production, Sensitive) after the key rotation in 12.6; domain on Vercel + DNS; deployment only with approval (no redeploy so far) | **Owner** with Claude's checklist | ✔ |
| 12.10 | First super admin (bootstrap), real-device tests, auth test with an unmodified clock (CI) | **Owner** + Claude | ✔ |
| 12.11 | Real data (employees, invitations, schedules, durations, retention decisions), Search Console/Business Profile, end the client demo | **Owner** | – |
| later | Future database work: create a free dev project on demand (G3), develop/test there, apply reviewed migrations to production, delete the dev project | Claude + **Owner** (project) | ✔ each time |
| later | Retention/deletion job after decisions (B5) | Claude | ✔ |

## 9. Final security review before go-live (checklist, code changes only with approval)
| # | Item | Status |
| --- | --- | --- |
| SR1 | **Server-side Turnstile hostname validation:** `verifyTurnstile` accepts a token only if the `siteverify` response has `success = true` **and** `hostname` equals the production host (from `NEXT_PUBLIC_SITE_URL`, optionally `www`); optional `action` per form. Expected hosts only from configuration (`NEXT_PUBLIC_SITE_URL` + optional server-only `TURNSTILE_ALLOWED_HOSTNAMES`); Cloudflare test secrets refused on every Vercel deployment; fail closed | **done 2026-12-06** (unit tests 15/15, docs §20.4) |
| SR2 | Vercel scopes: production keys only in Production; Preview without production keys (app gate blocks anyway) | owner configured; verify after the first production deployment |
| SR3 | Supabase Auth: sign-up off, password length ≥ 10, MFA, redirect allow-list only the production domain (+ localhost for development, without wildcards on foreign hosts) | owner configured; confirm |
| SR4 | Secrets: key rotation (12.6), `SUPABASE_SECRET_KEY` only in Vercel Production (Sensitive) and the local `.env.local`; nothing in Git (scan before every commit) | open (12.6) |
| SR5 | Dependency re-check (cross-spawn, glob; docs §25.6) | open (C17) |
| SR6 | Production guard: `pre_launch = false` after the final run; marker verified | open (12.6) |
| SR7 | Headers/caching: dashboards and APIs `no-store`; public pages contain only published data (anon RLS) | verified in Steps 10–11; re-check on the production deployment |
