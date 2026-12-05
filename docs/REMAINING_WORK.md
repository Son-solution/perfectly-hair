# Remaining work — consolidated inventory after Phase 5B Step 10

Status: 2026-12-05. Sources: `docs/BACKLOG.md`, `docs/HANDOVER_CHECKLIST.md`,
`docs/PHASE_5B_ARCHITECTURE.md` §14–24, code review of every dashboard page.

Legend:
- **Owner** = needs the owner's approval or decision (✔ yes, – no).
- **Free** = can be done without additional costs (✔ yes, ✖ no, ? depends).
- **Sec.** = security relevance (H high, M medium, L low).

## 1. Dashboard pages still on demo data (live mode)

The protected client demo may keep demo data; in live mode these pages must use the database.
**Owner** is "–" for every item in this group.

| # | Page / module | Status | Required work | Dependencies | Sec. | Free |
| --- | --- | --- | --- | --- | --- | --- |
| D1 | `/admin/settings` – salon data, opening hours, exceptions, holidays, booking/walk-in rules, booking mode, users & roles | read-only from content files | Real forms on Step-2 tables (`business_settings`, `opening_hours`, `opening_exceptions`, `public_holidays`, `booking_settings`, `walk_in_rules`, `audience_booking_rules`); role/permission UI (see P1) | Step 2 RLS (`settings.manage` + MFA) | M | ✔ |
| D2 | `/admin/services` – services & prices | editor validates, saves nothing | Saving to Step-3 tables with price history; **durations per audience** (S1) | Step 3; S1 values from owner | M | ✔ |
| D3 | `/admin/website` – website content | demo | CMS (pages, sections, media, gallery, navigation); website reads from the DB (W1) | D1, D2, media storage | M | ✔ (Storage within 1 GB) |
| D4 | `/admin/reports` – reports & statistics | demo | Real reports: appointments, attendance, payroll preparation, recruitment; CSV/XLSX/PDF (exceljs/pdf-lib exist) | Steps 6–9 data | M (sensitive aggregates) | ✔ |

## 2. Deferred interfaces (data model ready)
| # | Feature | Status | Required work | Dependencies | Sec. | Owner | Free |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P1 | Per-user permission management (grant/revoke, role changes) | DB, guards, RLS ready; UI demo | UI in settings; super admin only for roles; MFA; audit visible | Step 1 guards | **H** | ✔ (who gets what) | ✔ |
| P2 | Employee documents (contracts, agreements) upload/download, sharing with the employee | bucket + policies tested; no UI | Upload with type/size check, signed access, logging, share toggle | Step 5 bucket `hr-documents` | **H** | – | ✔ (Storage) |
| P3 | Internal profile photos | bucket ready | Upload, crop, size limit | Step 5 bucket | M | – | ✔ |
| P4 | Team page profiles with documented consent | table ready | Editor + consent record + publish; website team page from DB | P3, W1 | M (consent) | ✔ (consent texts) | ✔ |
| P5 | Multi-location assignment, location per shift; location filters (appointments, attendance, payroll) | data model ready | UI only (single location today) | — | L | – | ✔ |
| P6 | Configuration of employment types and absence types (incl. "credits working time") | tables ready | Settings UI | — | M | ✔ (credit rules) | ✔ |
| P7 | Schedule warnings when shifts fall outside opening hours | — | Check in the schedule editor | D1 | L | – | ✔ |
| P8 | Positioned (exact) breaks in schedules | breaks = minutes only | Break start/end per shift; appointment availability checks against breaks | Step 5/6 | L | ✔ (fixed break times?) | ✔ |
| P9 | Overnight shifts in schedules | not supported (stamps may cross midnight) | Only if ever needed | — | L | ✔ | ✔ |
| P10 | Several interviews per application, calendar invitation | one interview | Interview table + ICS file (no e-mail before C1) | Step 7 | L | – | ✔ |
| P11 | Staff access to older released payroll versions | current version only | History view | Step 9 | M | – | ✔ |
| P12 | Attendance XLSX/PDF directly on the attendance page | via payroll export | Buttons + route | Step 8/9 | L | – | ✔ |
| P13 | JArbSchG weekly checks (40 h, 5-day week) | manual review | Weekly check in the month review | Step 8 | L | – | ✔ |
| P14 | Optional automatic cancellation of open appointments on GDPR erasure | refused today (cancel first) | Only if decided | Step 6 | M | ✔ | ✔ |
| P15 | Commission basis from real revenue (POS) | preview from catalogue prices | POS/payment integration | external system | M | ✔ | ✖ / ? (POS costs) |

## 3. Unresolved business rules (owner decisions; tech ready)
**Free** is ✔ for every item in this group.

| # | Rule | Where | Current behaviour until decided |
| --- | --- | --- | --- |
| S1 | Service durations per audience | services | Confirmation requires a duration entered by the admin; no online slot booking |
| S2 | Cancellation policy, booking approval mode | booking settings | request + confirmation workflow |
| S3 | Public holidays: is the salon closed? | locations | treated as closed |
| S4 | Staff may accept/decline own requests (on) / cancel own appointments (off) | booking settings | as stated, editable |
| S5 | Late/early tolerance, salon-closure credit, "Sonstige" credit, admins recording own time | attendance | 0 min / no credit / no credit / no |
| S6 | Retention: applications (6 months proposed), customers, attendance, payroll, messages, notifications, announcements | all | report-only, nothing deleted |
| S7 | Unsolicited applications, talent-pool duration, who gets `applications.manage` | recruitment | allowed / not offered / admins |
| S8 | Approval roles for payroll (dual vs single-admin), compensation agreements per employee | payroll | dual approval; none entered |
| S9 | Staff-to-staff messaging; who publishes announcements | communication | off; `settings.manage` |
| S10 | Kinder price split (Jungen/Mädchen), approval of all German texts, team page content | content | as in content files |

## 4. Legal confirmations (professional review) ⚖
**Owner** is ✔ for every item in this group. **Free** is ✔ unless stated otherwise.

| # | Topic | Reference |
| --- | --- | --- |
| L1 | Leave rules (collective agreement, carry-over, half days) | §19.5 |
| L2 | Working-time assumptions (averaging Mon–Sat, rest period, Sunday/holiday) | §22.6 |
| L3 | Payroll assumptions (BUrlG reference period, EFZG 6 weeks/waiting period, minimum-wage exceptions, garnishment), minimum-wage rates | §23.8 |
| L4 | Retention periods (HGB/AO/EStG/ArbZG/MiLoG/AGG/GDPR) | §6, §11.7, §21.6, §22.9, §23.8 |
| L5 | Datenschutz texts (requests, applications, Turnstile, hosting, Supabase, Resend) and Impressum | HANDOVER D |
| L6 | Accountant/DATEV import layout of the handover file | §23.7 |

Free: ✔, except possible costs for the professionals themselves.

## 5. Production readiness
| # | Item | Status | Dependencies | Sec. | Owner | Free |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | First super admin (bootstrap procedure) | documented, not executed | SMTP (R2) for the invitation e-mail | **H** | ✔ (owner e-mail, authenticator) | ✔ |
| R2 | SMTP (Resend) + German Auth templates; business e-mail activation | not configured (approval required) | domain, SPF/DKIM | M | ✔ | ✔ (free plan 100/day) |
| R3 | Cloudflare Turnstile keys; then both privacy-notice versions | public forms disabled until then | L5 | M | ✔ | ✔ |
| R4 | Mobile tests on real devices (iPhone Safari, Android Chrome) | not done (no browser automation here) | — | M | – | ✔ |
| R5 | Auth tests with an unmodified system clock (CI / other machine) | open (dev PC clock VPN-controlled) | — | M | – | ✔ (GitHub Actions minutes) |
| R6 | Separate dev/test database before real data; rotate DB password + secret key | open | second free project (Supabase allows 2) — **needs approval** (no new project without it) | **H** | ✔ | ✔ |
| R7 | Backups: Supabase Free has no automatic backups/PITR → manual exports + restore drill; avoid the 7-day inactivity pause | open | — | **H** | ✔ | ✔ (manual) / ✖ (Pro PITR) |
| R8 | Vercel production environment variables (never test variables) | open | deployment approval | **H** | ✔ | ✔ (existing plan) |
| R9 | Merge `client-demo` fixes / reconcile local `main` with `origin/main` before go-live | open | — | M | ✔ (push) | ✔ |
| R10 | CV antivirus: organisational rule or ClamAV on a salon device | quarantine heuristic only | — | M | ✔ | ✔ |
| R11 | Realtime decision (token in the browser) | polling fallback active | security review | M | ✔ | ✔ |
| R12 | Web Push (PWA) | deferred | PWA step | L | – | ✔ |
| R13 | Dependency re-check: cross-spawn fix (2026-12-13), regular `npm audit` | open | — | M | – | ✔ |
| R14 | Retention/deletion job (enforce approved periods, legal holds) | Step 12 | S6, L4 | **H** | ✔ | ✔ |
| R15 | Domain, sitemap/canonical, Search Console, Google Business Profile | open | domain | L | ✔ | ✔ |
| R16 | End the client demo (rotate DEMO_* variables, revoke share link) | open | go-live | M | ✔ | ✔ |

## 6. Website (public)
**Owner** is ✔ for every item in this group. **Free** is ✔ unless stated otherwise.

| # | Item | Status | Required work |
| --- | --- | --- | --- |
| W1 | Website reads business data, hours, services, prices, team from the DB | content files | Content repository switch, caching/revalidation |
| W2 | Real photos (optional), team page with consent | stock images labelled "Symbolbild"; team hidden | Assets + consent (P4) |
| W3 | Online slot booking (mode ONLINE_ONLY/BOTH) | off by design | Only after S1 durations and an availability review |

## 7. Suggested order for Step 11 (all free)
1. D1 + P1 + P6: settings, roles/permissions, type configuration (security-relevant, unblocks the rest).
2. D2 + S1 + P8: services/prices with durations, positioned breaks.
3. P2 + P3 + P4 + W1: documents, photos, team profiles, website from the DB.
4. D4 + P12: reports with exports.
5. P5, P7, P10, P11, P13: smaller interface items.
6. D3 (CMS) as the final part of Step 11, or as its own step if the scope is too large.
