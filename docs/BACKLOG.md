# Implementation backlog (unfinished features)

Living list. Every feature that was deferred, prepared without UI, or is still running on demo
data. Ordered by phase; items move to "done" only after implementation + tests.

Last update: 2026-12-05 (after Step 10). Consolidated inventory with dependencies, security, approval and cost per item: docs/REMAINING_WORK.md.

## A. Final dashboard integration phase (deferred by owner decision 2026-12-04)
| # | Feature | Prepared in | State |
| --- | --- | --- | --- |
| A1 | Per-user permission management UI (grant/revoke overrides, role changes by super admin) | Step 1 (`profile_permission_overrides`, guards, RLS) | DB + RLS ready, UI demo ("Einstellungen → Benutzer & Rollen") |
| A2 | Upload UI for employee documents (contracts, agreements) incl. share toggle | Step 5 (`employee_documents`, bucket `hr-documents`, policies) | tested via the Storage API, no UI |
| A3 | Profile photo upload (internal) | Step 5 (bucket `employee-photos`) | no UI |
| A4 | Team profile editing + publishing with documented consent (`employee_public_profiles`) | Step 5 | no UI; website team page still from `catalogue.ts` |
| A5 | Multi-location assignment UI, location per shift | Step 5 (`employee_locations`, `location_id` on shifts) | UI uses the home location |
| A6 | Configuration UI for employment types and absence types | Step 5 | tables + RLS ready |
| A7 | Warning in the schedule editor when shifts fall outside opening hours | Step 5 | closures/holidays shown in the staff schedule only |
| A9 | Settings UI for salon data, hours, exceptions, holidays, booking/walk-in rules, booking mode switch | Step 2 tables | Settings page still demo (read-only from content files) |
| A10 | Services & prices editor saving to the database | Step 3 tables | editor validates only, saves nothing |
| A11 | Website reads business data, hours, services, prices from the database (content repository switch) | Steps 2–3 | website still reads `src/content/data/*` |
| A14 | Location filter / multi-location in the appointment UI | Step 6 (data model ready) | single location |
| A16 | Positioned breaks (start time) so appointments can be checked against breaks | Step 5/6 | breaks are minutes only |
| A17 | Service durations per audience maintained in the catalogue (needed for online slot booking) | Step 3 | all NULL, admin enters duration on confirmation |
| A18 | Interview calendar invitation / several interviews per application | Step 7 | one interview (date, time, note) |
| A19 | Revenue card and reports page on real data | Step 7 (placeholders) | attendance card done (Step 8); revenue needs a POS; reports page demo |
| A21 | XLSX/PDF directly on the attendance page | Step 8 | attendance CSV + XLSX/PDF via the payroll export (`art=zeiten`) |
| A23 | Overnight shifts in the schedule (Step 5) | Step 8 | stamps may cross midnight; plans may not |
| A24 | JArbSchG weekly checks (40 h, 5-day week) automated | Step 8 | manual review |
| A25 | Payroll: staff access to superseded (older) released versions | Step 9 | current version only |
| A26 | Commission basis from real POS revenue (needs a POS/payment integration — cost decision) | Step 9 | preview from catalogue prices |
| A20 | Optional automatic cancellation of open appointments when a customer requests erasure | Step 6/7 | owner decision; today: cancel first, then anonymise |

## B. Later implementation steps (planned)
| # | Feature | Step |
| --- | --- | --- |
| B4 | CMS (pages, sections, media, gallery, navigation) | 11 |
| B5 | Retention policies, legal holds, report-only → enforced deletion after approval | 12 |
| B7 | PDF/Excel reports | 9/12 |

## C. Production readiness (open)
| # | Item |
| --- | --- |
| C1 | Real e-mail delivery: custom SMTP (Resend) + German templates with `token_hash` links |
| C2 | Browser-based tests on real phones (iPhone Safari, Android Chrome) |
| C3 | Authentication tests with an unmodified system clock (CI or another machine) |
| C4 | First super admin via `supabase/bootstrap/first-super-admin.md` |
| C5 | Separate dev/test database before real data; rotate DB password + secret key (§15.3) |
| C6 | Supabase Pro + PITR, backup/restore drill (§13) |
| C7 | Legal confirmations: leave rules (§19.5), retention periods (§6/§11.7), Datenschutz texts |
| C8 | Vercel production environment variables; never set test variables there |
| C9 | Cloudflare Turnstile site + keys (`NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`); public request form stays disabled until then |
| C10 | Datenschutz text for appointment requests AND applications (Turnstile, data, legal basis Art. 6 (1) b, optional marketing / talent-pool consent); then set both privacy-notice versions in the dashboard |
| C11 | Virus scanning of uploaded CVs (today: signature checks + quarantine heuristic only, NOT equivalent to antivirus). Free options in docs §22.13: OS antivirus on download (interim), ClamAV on a salon device; ClamAV does not fit serverless hosting |
| C13 | Hosting: owner has a **paid Vercel plan** (commercial use allowed) — keep usage within its included limits, no upgrade (docs §22.13) |
| C14 | Supabase Free pauses after 7 days without activity and has no automatic backups: keep-alive (regular use / weekly request) + manual backup exports |
| C15 | Attendance owner/legal decisions: late/early tolerance, salon-closure credit, credit for "Sonstige" absences, averaging assumption (Mon–Sat), retention periods (ArbZG § 16, MiLoG § 17, § 41 EStG), which admins record their own time (`attendance.track_own`) |
| C16 | Payroll: professional review of the legal assumptions (docs §23.8), verify minimum-wage rates, verify the accountant/DATEV import layout before using the handover file |
| C17 | Dependencies: uuid finding resolved (override 11.1.1). **cross-spawn (eslint, dev only) pinned to 7.0.6 — re-check 2026-12-13** whether to adopt the fixed 7.1.x (path not used by our scripts) |
| C18 | Realtime decision: enabling Supabase Realtime requires handing a short-lived token to page JavaScript (cookies are httpOnly). Until decided: efficient polling fallback (docs §24.4) |
| C19 | E-mail activation (after SMTP approval): sender domain SPF/DKIM, Resend key, cron trigger for `/api/cron/email`, owner approval in the dashboard; verify current free limits |
| C20 | Web Push deferred (docs §24.8) — with the PWA step |
| C21 | Retention periods for messages, notifications and announcements (owner/legal decision; report-only today) |
| C12 | Recruitment owner decisions: retention period after rejection (proposal 6 months), talent-pool duration, unsolicited applications yes/no, who gets `applications.manage` |

## Done
- Steps 1–10 (see docs/PHASE_5B_ARCHITECTURE.md §14–24).
- Former B1 (attendance) — Step 8.
- Former B2 (payroll preparation), B7 partially (PDF/Excel exports for payroll and attendance via exceljs/pdf-lib) — Step 9.
- Step 10: former B3 (notifications, messaging, announcements, e-mail outbox prepared), A22 (attendance board auto-refresh), A8 (compensation editing — Step 9), uuid advisory.
- Former A12 (request inbox), A13 (overview tiles), A15 (staff decision toggles), B6 (job applications) — Step 7.
