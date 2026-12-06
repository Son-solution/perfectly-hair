# Implementation backlog (unfinished features)

Living list. Every feature that was deferred, prepared without UI, or is still running on demo
data. Ordered by phase; items move to "done" only after implementation + tests.

Last update: 2026-12-05 (after Step 11). Consolidated inventory with dependencies, security, approval and cost per item: docs/REMAINING_WORK.md.

## A. Remaining interface items
| # | Feature | Prepared in | State |
| --- | --- | --- | --- |
| A5 | Location per shift in the schedule editor; location filters in appointments/attendance (A14) | Steps 5/6/11 (data model, API accepts `locationId`) | shifts use the default location in the UI; filters appear only when it matters (one location today) |
| A7 | Warning in the schedule editor when shifts fall outside opening hours | Step 5 | not implemented (appointments are still blocked outside opening hours by the database) |
| A14 | Location filter / multi-location in the appointment UI | Step 6 | single location |
| A18 | Interview calendar invitation / several interviews per application | Step 7 | one interview (date, time, note) |
| A19 | Revenue card from real revenue | Step 7 | needs a POS (cost decision); reports show estimated values only, clearly labelled |
| A20 | Optional automatic cancellation of open appointments when a customer requests erasure | Step 6/7 | owner decision; today: cancel first, then anonymise |
| A24 | JArbSchG weekly checks (40 h, 5-day week) automated | Step 8 | manual review |
| A26 | Commission basis from real POS revenue (needs a POS/payment integration — cost decision) | Step 9 | preview from catalogue prices |
| A27 | Location-scoped administrators (an admin restricted to one location) | Step 11 (decision) | owner decision; would require location filters in all RLS policies (docs §25.6) |
| A28 | Preview of gallery and site-settings drafts on the public layout | Step 11 | page drafts are previewed on `/vorschau/…`; gallery/settings drafts in the editor |
| A29 | Navigation labels/order in the CMS | Step 11 | protected in code (route structure) — only if requested |
| A23 | Overnight shifts in plans | Step 8/11 | decided: not supported (opening hours and appointments cannot cross midnight); attendance stamps may |

## B. Later implementation steps (planned)
| # | Feature | Step |
| --- | --- | --- |
| B5 | Retention policies, legal holds, report-only → enforced deletion after approval | 12 |

## C. Production readiness (open)
| # | Item |
| --- | --- |
| C1 | Real e-mail delivery: custom SMTP (Resend) + German templates with `token_hash` links |
| C2 | Browser-based tests on real phones (iPhone Safari, Android Chrome) |
| C3 | Authentication tests with an unmodified system clock (CI or another machine) |
| C4 | First super admin via `supabase/bootstrap/first-super-admin.md` |
| C5 | Production guard **implemented (Step 12.1, §26)**; open: owner-approved final pre-production run, key rotation and `pre_launch = false` before real data (docs/LAUNCH_CHECKLIST.md §A) |
| C6 | Backup/restore: zero-cost manual strategy prepared (docs/BACKUP_RESTORE.md); **restore drill not yet performed** (needs the temporary second project) |
| C7 | Legal confirmations: leave rules (§19.5), retention periods (§6/§11.7), Datenschutz texts |
| C8 | Vercel production environment variables; never set test variables there |
| C9 | Cloudflare Turnstile site + keys (`NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`); public request form stays disabled until then. Server-side hostname validation (SR1) done 2026-12-06; optional `TURNSTILE_ALLOWED_HOSTNAMES` for `www` |
| C10 | Datenschutz text for appointment requests AND applications; then create, mark as legally reviewed and activate both privacy-notice versions in Einstellungen → Datenschutz |
| C11 | Virus scanning of uploaded CVs and HR documents (today: content checks, active-PDF rejection, quarantine heuristic — NOT equivalent to antivirus) |
| C13 | Hosting: owner has a **paid Vercel plan** (commercial use allowed) — keep usage within its included limits, no upgrade |
| C14 | Supabase Free pauses after 7 days without activity: weekly backup export also keeps the project active |
| C15 | Attendance owner/legal decisions: tolerances, salon-closure credit, credit for "Sonstige", averaging assumption, retention periods, which admins record their own time |
| C16 | Payroll: professional review of the legal assumptions (docs §23.8), minimum-wage rates, accountant/DATEV import layout |
| C17 | Dependencies: **re-check 2026-12-13** — cross-spawn (eslint, dev only, pinned 7.0.6) and glob ≤ 14.0.5 via exceljs (GHSA-c6wh-w8c3-cv3g; vulnerable path not used, fix only in a breaking major; docs §25.6) |
| C18 | Realtime decision (token in page JavaScript vs. polling fallback, docs §24.4) |
| C19 | E-mail activation (after SMTP approval): SPF/DKIM, Resend key, cron trigger, owner approval in the dashboard |
| C20 | Web Push deferred (docs §24.8) |
| C21 | Retention periods for messages, notifications, announcements, customers, attendance, payroll, documents, website versions (Einstellungen → Datenschutz & Aufbewahrung; report-only until Step 12) |
| C12 | Recruitment owner decisions: retention after rejection, talent-pool duration, unsolicited applications, who gets `applications.manage` |
| C22 | Owner content decisions: service durations per audience, cancellation policy, approval mode, public-holiday opening, team page on/off and team profiles with consent, real salon photos |

## Done
- Steps 1–11 (see docs/PHASE_5B_ARCHITECTURE.md §14–25).
- Step 11: A1 (users, roles, individual permissions, history), A2 (HR documents upload/download/share/archive/delete with retention), A3 (internal photo), A4 (team profiles with recorded consent), A5 partially (multi-location assignment per employee), A6 (employment/absence types), A9 (settings on real data incl. locations, hours, exceptions, holidays, booking/walk-in, privacy versions, retention decisions), A10 + A17 (catalogue editor with durations and price history), A11 (website reads published database content), A16 (exact planned breaks + conflict handling), A21 (working-time exports via reports), A25 (staff compensation history incl. corrected versions), B4 (lightweight CMS with drafts, preview, versions, rollback, media library), B7 (CSV/XLSX/PDF reports).
- Step 10: former B3, A22, A8, uuid advisory. Step 9: B2, B7 partially. Step 8: B1. Step 7: A12, A13, A15, B6.
