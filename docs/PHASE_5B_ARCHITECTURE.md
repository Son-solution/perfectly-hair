# Phase 5B — Database Architecture Proposal

Status: **Conditionally approved 2026-12-04** (decisions in §10, extra requirements in §11–13).
Where §10–14 differ from earlier sections, §10–14 win. Step 1 is prepared (§14) and **awaiting
approval before any SQL runs**. No SQL has been executed, no table exists.
Date: 2026-12-04. Supersedes the scattered drafts in `docs/DATABASE.md` §2–7 and
`docs/DASHBOARDS.md` §4 once approved (those stay as history).

Scope: the database, auth, permissions, security and data-protection design behind the
**existing** website and dashboards. It changes no design, animation, route or behaviour. Every
table maps to a Zod model that already exists:

- `src/features/dashboard/domain.ts`
- `src/content/schema.ts`
- `src/features/forms/schemas.ts`
- `src/features/booking/types.ts`

The repository functions keep their signatures. In `src/features/dashboard/repository.ts` and
`src/content/repository.ts` only the function bodies switch from mock data to Supabase.

---

## 0. Verified starting point (2026-12-04)

| Check | Result |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | set |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | set, `sb_publishable_` format; Auth API answers 200 |
| `SUPABASE_SECRET_KEY` | set, `sb_secret_` format, **server-only** (no `NEXT_PUBLIC_` prefix); Auth Admin + REST answer 200 |
| `.env.local` | ignored by git (`.gitignore` → `.env.*`), never committed (git history checked) |
| Database | empty: 0 auth users, no application tables |
| Existing code | `src/lib/supabase/{client,server,admin}.ts`, `src/lib/env.ts` (zod-validated), `src/lib/env.server.ts`, `src/proxy.ts` (Next 16), `@supabase/ssr` 0.12 + `supabase-js` 2.119 installed |
| Project region | **Ireland (eu-west-1), EU.** Confirmed by the owner (D9). The project is kept and reserved for production (D2) |

---

## 1. Architecture principles

1. **Three layers of defence.**
   - `src/proxy.ts` redirects signed-out users. This is convenience only.
   - Every Server Action checks `requirePermission()`.
   - **Postgres RLS + explicit grants are the real boundary.** If the first two layers fail,
     RLS still holds.
2. **The browser never talks to tables directly.** All reads and writes go through Server
   Components and Server Actions using the user-session client (`createSupabaseServerClient`).
   RLS applies there. The browser client is used only for Realtime notifications.
3. **The secret key never bypasses user authorization** (`createSupabaseAdminClient`,
   `server-only`):
   - It is **never** used to read or write data on behalf of a signed-in user.
   - `service_role` has **no table grants** on identity, HR, attendance, payroll or customer
     tables. Even a leaked secret key cannot read them through the Data API (tested in §14).
   - Its only uses:
     - **(a) Auth Admin API calls** that have no user-level equivalent: send an invitation, ban a
       deactivated account, reset a lost MFA factor. Each call happens only **after** the
       caller's permission has been verified with their own session (`requirePermission` + MFA),
       and the database part of the action is written with the caller's session, so RLS and the
       audit log apply.
     - **(b) Anonymous public forms:** one RPC per form, executable only by `service_role`. It is
       called after Turnstile, rate limit and Zod validation. There is no user identity to
       bypass; the RPC can only insert one request.
     - **(c) E-mail outbox:** sending only, through RPCs limited to the outbox. Reminders and
       retention run inside the database (`pg_cron`), not with the secret key.
4. **State machines live in the database.** Appointment status, attendance clock and leave
   decisions go through `security definer` RPCs that check permissions and transitions. Plain
   CRUD goes through RLS, for example settings and prices.
5. **Append-only where the law or trust requires it**:
   - attendance events and corrections;
   - status histories;
   - notes;
   - audit log.
   No UPDATE or DELETE is granted on these tables to any client role.
6. **Conventions** (unchanged from DATABASE.md):
   - `uuid` primary keys;
   - `timestamptz` in UTC, displayed in `Europe/Berlin`;
   - money in integer cents;
   - `created_at` / `updated_at` on mutable tables;
   - `snake_case` names;
   - German enum values where the UI already uses them (`neu`, `urlaub`, …).
7. **Schemas**:
   - `public`: exposed via the Data API, RLS on every table.
   - `private`: helpers, rate limits, outbox. Not exposed.
   - `audit`: audit log. Not exposed.

---

## 2. Authentication & roles

| Topic | Decision |
| --- | --- |
| Who signs in | **Admins and staff only.** Customers do **not** get accounts at launch: booking mode is `REQUEST_ONLY`, so customers are CRM records. Customer accounts can be added later with a `customer` role without changing this schema. |
| Method | E-mail + password (own password, set by the employee from the invitation link). Password reset by e-mail. |
| Sign-up | **Public sign-ups disabled** in Supabase Auth. Accounts are created only by invitation:<br>1. The admin's own session inserts an `account_invitations` row (RLS + audit).<br>2. The Server Action sends the invite e-mail (`auth.admin.inviteUserByEmail`, use (a) in §1.3).<br>3. A database trigger on `auth.users` creates the profile **only** if an open invitation for that e-mail exists.<br>Without an invitation a user has no profile and therefore no access. |
| MFA | **TOTP required for `admin` and `super_admin`** (Supabase MFA). RLS on payroll, applications and audit additionally requires `aal2` in the JWT. Staff: optional. |
| Roles | enum `app_role = super_admin \| admin \| staff`. This is the same set as `domain.ts`. |
| Permissions | Table `role_permissions(role, permission)`, seeded from `src/features/dashboard/permissions.ts` (same 24 keys). SQL helper `private.has_permission('payroll.view')` and the TS function `can()` read the same source. |
| Salon policy toggles | `booking_settings.staff_may_decide_own` / `staff_may_cancel_own` (exist in Einstellungen) are combined with the permission inside the RPCs. |
| Role changes | Only `super_admin`, enforced by trigger `prevent_role_escalation` + column grants (the `role` column is not updatable by `authenticated`). The last active super_admin cannot be demoted or deactivated. |
| Deactivation | `profiles.is_active = false` + reason → every helper returns no rights immediately. In the same Server Action, an Auth ban (`ban_duration`) and session revocation. Data is kept (matches "Deaktivieren, Daten bleiben"). |
| Session refresh | `src/proxy.ts` gets the `@supabase/ssr` refresh step **in addition to** the demo gate; the demo branch logic stays byte-for-byte. `/admin/*` and `/staff/*` redirect to the login page when signed out. |
| New routes (needed, design-consistent) | `/anmelden` (login), `/anmelden/passwort` (set or reset password), `/auth/confirm` (invite and reset callback, route handler). Built in the existing dashboard style. Existing routes are unchanged. |
| Preview gate | `preview-gate.ts` is removed only after auth protects all dashboard routes (last step). |

Identity tables:

| Table | Columns | Notes |
| --- | --- | --- |
| `profiles` | `id` (= `auth.users.id`, FK cascade), `role app_role`, `employee_id` (FK unique), `is_active`, `deactivated_at`, `deactivated_reason`, `deactivated_by`, timestamps | One row per login. **Inserted only by the invitation trigger**, never by a client or the secret key. No profile, or `is_active = false`, means no access. |
| `account_invitations` | `id`, `email`, `role`, `employee_id`, `invited_by`, `expires_at` (≤ 14 days), `accepted_at`, `accepted_user_id`, `revoked_at` | Staff invitations need `employees.manage`. Admin invitations need super_admin. One open invitation per e-mail. |
| `profile_permission_overrides` | PK (`profile_id`, `permission`), `effect` (grant/revoke), `reason`, `created_by` | **Configurable employee permissions.** Managed by super_admin. Rules:<br>- Super-admin-only rights can never be granted.<br>- Nobody can change their own rights.<br>- Sensitive grants are active only with MFA. |
| `role_permissions` | PK (`role`, `permission text`) | Read by all signed-in users. Write: super_admin only (`roles.manage`). |

Helper functions (in `private`, `security definer`, `stable`, `set search_path = ''`). Policies
call them as `(select private.fn())` so Postgres evaluates them once per statement:

```sql
private.current_profile()      -- profiles row of auth.uid() if is_active, else null
private.current_role()         -- app_role or null
private.current_employee_id()  -- employees.id linked to auth.uid() or null
private.has_permission(text)   -- role_permissions lookup for the current role
private.is_admin()             -- role in (admin, super_admin) and active
private.is_super_admin()
private.mfa_ok()               -- (auth.jwt()->>'aal') = 'aal2'
```

---

## 3. Data model — tables and relationships

### 3.1 Overview

```
auth.users 1─1 profiles ─1─1 employees ─1─1 employee_public_profiles   (website /team)
                                │
         ┌──────────────┬───────┼───────────────┬─────────────────┬───────────────┐
  work_schedules   leave_requests   time_clock_events   payroll_profiles   employee_services ─ services ─ service_prices
  └ schedule_days  leave_entitlements attendance_corrections payroll_adjustments
  schedule_overrides                 attendance_correction_requests   (payroll_periods / payroll_snapshots)

customers 1─n appointments n─1 services          callback_requests ─0..1→ appointments
    └ customer_notes  └ appointment_events          └ callback_request_events / _notes
job_applications └ job_application_notes   (CV → private bucket `applications`)
notifications → profiles      email_outbox (private)      audit.log (audit)
singletons: business_settings · booking_settings · site_settings · attendance_settings
            opening_hours · opening_exceptions · walk_in_rules
```

### 3.2 Enums

```sql
app_role            super_admin | admin | staff
audience            herren | damen | kinder
hair_length         kurz | mittel | lang
appointment_status  pending | confirmed | rejected | cancelled | completed | no_show
appointment_source  online | telefon | walk_in | rueckruf
callback_status     neu | in_bearbeitung | rueckruf_erfolgt | termin_vereinbart | nicht_erreicht | abgelehnt
application_status  neu | in_pruefung | gespraech | angenommen | abgelehnt
leave_type          urlaub | krank | sonstiges
leave_status        beantragt | genehmigt | abgelehnt | storniert
clock_event_kind    clock_in | break_start | break_end | clock_out
request_status      open | accepted | declined
pay_type            stundenlohn | festgehalt
adjustment_kind     bonus | abzug | korrektur
adjustment_status   vorgeschlagen | freigegeben | abgelehnt
period_status       offen | abgeschlossen
notification_kind   termin | anfrage | bewerbung | zeit | urlaub | system
booking_mode        REQUEST_ONLY | ONLINE_ONLY | BOTH | DISABLED
approval_mode       auto | manual | hybrid
consent_source      callback_form | online_booking | telefon | vor_ort
```

Values are identical to the existing TypeScript unions. Note: the old DATABASE.md had
`accepted`, but the code uses `confirmed`. **`confirmed` wins.**

### 3.3 Employees & schedules

| Table | Key columns | Rules |
| --- | --- | --- |
| `employees` | `id`, `first_name`, `last_name`, `email` (work contact / invite address), `phone`, `position`, `employment_type`, `employment_start`, `employment_end`, `audiences audience[]`, `contract_hours_week numeric(4,1)`, `is_active` | HR record. It can exist before the person has a login (`profiles.employee_id` links later). Staff read **only their own row**. Admins read and write all. |
| `employee_public_profiles` | `employee_id` PK, `slug` unique, `display_name`, `role_label`, `bio`, `photo_media_id`, `specializations text[]`, `sort_order`, `is_visible`, `is_bookable`, `portrait_consent_at` | Website team data (`content/schema.ts` → `employee`). **anon reads only `is_visible`.** Kept separate so public RLS never touches HR columns. |
| `employee_services` | PK (`employee_id`, `service_id`), `duration_override_min`, `price_override_cents` | Who may perform which service (`serviceIds` / `employeeIds`). |
| `employee_notes` | `id`, `employee_id`, `text`, `created_by`, `created_at` | Admin notes on the profile. Append-only, admin only. |
| `work_schedules` | `id`, `employee_id`, `valid_from date`, `valid_to date null` | **Versioned** weekly plan. Changing a shift never rewrites past target hours used by payroll. Exclusion constraint: no overlapping validity per employee. |
| `work_schedule_days` | PK (`schedule_id`, `weekday 1–7`), `starts time`, `ends time`, `break_min` | Missing weekday means a day off (`schedule[weekday] = null`). |
| `schedule_overrides` | `id`, `employee_id`, `date`, `starts`, `ends`, `break_min`, `is_day_off`, `reason` | Exceptions in the two-week shift plan. |
| `leave_requests` | `id`, `employee_id`, `type`, `starts_on`, `ends_on`, `days numeric(4,1)` (computed **by the server**: working days excluding Sunday, Monday, closed days and `opening_exceptions`), `status`, `note`, `decided_by`, `decided_at`, `decision_reason` | Staff insert own (`beantragt`) and may withdraw while open. The decision goes through RPC `decide_leave()`. **`krank` stores no diagnosis or medical certificate** (Art. 9 DSGVO); the note field is hidden for `krank`. |
| `leave_entitlements` | PK (`employee_id`, `year`), `days_total`, `days_carried_over` | Vacation balance (`vacationDaysYear` + carry-over). |

### 3.4 Catalogue (services & prices)

| Table | Key columns | Rules |
| --- | --- | --- |
| `services` | `id` (kebab slug, matches current ids), `name`, `description`, `source` (flyer/salon), `buffer_before_min`, `buffer_after_min`, `sort_order`, `is_visible` | anon reads visible rows. Admin writes (`website.manage`). |
| `service_prices` | PK (`service_id`, `audience`), `is_available`, `price_cents` (null = auf Anfrage), `price_is_from`, `duration_min` (5–480, null = offen), `price_kurz_cents` / `price_mittel_cents` / `price_lang_cents`, `updated_by` | Exactly three rows per service (trigger). Check constraint: if any length price is set, `price_cents` = the lowest of them. This mirrors `audiencePrice` + Phase 5A.3. |

Audience pages, texts, gallery, navigation and media are **CMS tables** (DATABASE.md §6). They
come in the CMS migration step (§9, step 11) so that the website editing in `/admin/website`
stays one coherent piece of work.

### 3.5 Customers

| Table | Key columns | Rules |
| --- | --- | --- |
| `customers` | `id`, `full_name`, `phone_e164`, `phone_display`, `email` (lower-case), `audience`, `consent_at`, `consent_source`, `last_visit_at`, `anonymized_at`, timestamps | Admins (`customers.view`) read and write. **Staff read only name and phone of customers who have an appointment with them**, through the appointment row snapshot, never the customer table. Duplicate detection by `phone_e164` (index, not unique: families share numbers). |
| `customer_notes` | `id`, `customer_id`, `text`, `created_by`, `created_at` | `customers.notes` permission. Append-only. UI hint: no health data. |

### 3.6 Booking & scheduling

| Table | Key columns | Rules |
| --- | --- | --- |
| `appointments` | `id`, `customer_id` (null for anonymous walk-in), snapshots `customer_name`, `customer_phone`, `service_name`, `audience`, `hair_length`, `service_id`, `employee_id` (null while unassigned), `starts_at`, `ends_at`, `duration_min`, `price_cents`, `price_is_from`, `buffer_before_min`, `buffer_after_min`, generated `blocked tstzrange`, `status`, `source`, `callback_request_id`, `customer_note`, `internal_note`, `cancel_reason`, `cancelled_by`, `rescheduled_from`, `created_by`, timestamps | **No direct INSERT/UPDATE by clients.** Changes go only through RPCs (§3.6.1). |
| `appointment_events` | `id`, `appointment_id`, `from_status`, `to_status`, `action`, `actor_id`, `note`, `created_at` | Written by trigger. Append-only. Feeds the "Verlauf" dialog. |
| `waitlist_entries` | as DATABASE.md §2 | **Optional, later**: only if "Warteliste aktivieren" is used. Created disabled. |

Constraints:

```sql
create extension if not exists btree_gist;
alter table appointments add constraint appointments_no_overlap
  exclude using gist (employee_id with =, blocked with &&)
  where (status in ('pending','confirmed') and employee_id is not null);
check (status <> 'confirmed' or employee_id is not null)               -- "Bestätigen erfordert Mitarbeiter"
check (status not in ('rejected','cancelled') or length(trim(cancel_reason)) >= 3)
check (ends_at > starts_at)
```

A race between two requests for the same slot ends in error `23P01`. The Server Action maps it
to a German message.

#### 3.6.1 RPCs

| Function | Who | What it enforces |
| --- | --- | --- |
| `create_appointment(...)` | admin (`appointments.manage`) | opening hours, `opening_exceptions`, walk-in rule (`telefon` blocked on walk-in days; `walk_in` only for today), employee shift and leave, service eligibility, overlap |
| `set_appointment_status(id, to, reason)` | assigned staff (if policy allows) / admin | transition table from DATABASE.md §5 (`accepted` → `confirmed`), `completed`/`no_show` only after `starts_at` |
| `assign_appointment(id, employee_id)` | admin | availability + overlap |
| `reschedule_appointment(id, starts_at, employee_id?)` | admin | atomic, links `rescheduled_from` |
| `convert_callback_to_appointment(callback_id, …)` | admin (`callbacks.manage`) | calls `create_appointment`, sets callback `termin_vereinbart` + `appointment_id` |
| `get_available_slots(service, audience, employee?, date)` | server (later, online booking) | only when `booking_mode` ∈ ONLINE_ONLY/BOTH; prepared, not activated |

### 3.7 Public forms

| Table | Key columns | Rules |
| --- | --- | --- |
| `callback_requests` | as DATABASE.md §7 + `customer_id` (set when converted), `closed_at`, `delete_after` | Insert **only** via `submit_callback_request()` (§10.3). Admin (`callbacks.manage`) reads and updates status through an RPC. |
| `callback_request_events`, `callback_request_notes` | as DATABASE.md §7 | Append-only. |
| `job_applications` | as DATABASE.md §7 + `decided_at`, `delete_after`, `keep_on_file_consent_at` | Insert only via `submit_job_application()`. Read requires `applications.manage` **and MFA**. Staff never. |
| `job_application_notes` | as DATABASE.md §7 | Confidential, admin only. |
| `private.form_rate_limits` | `bucket`, `key_hash` (SHA-256 of IP or phone + daily salt), `window_start`, `count` | 5 per hour per IP hash and per phone. Rows are deleted after 24 h. |

Storage: bucket **`applications`**:
- private, PDF only, max 5 MB;
- path `{application_id}/cv.pdf`;
- no storage policies for anon or authenticated;
- uploaded and read only server-side;
- admins get 60-second signed URLs;
- every access is written to `audit.access_log`.

### 3.8 Attendance (Zeiterfassung)

The current domain has "original (immutable) + corrections". In the database the original is a
log of **clock events stamped by the server**:

| Table | Key columns | Rules |
| --- | --- | --- |
| `time_clock_events` | `id`, `employee_id`, `kind`, `occurred_at` (**always `now()`** — set by RPC, client value ignored), `work_date` (Berlin date), `created_at` | Insert **only** via RPC `clock(kind)`. The RPC checks the state machine (Arbeitsbeginn → Pause → Pausenende → Feierabend) and allows the caller's own employee only. **No UPDATE/DELETE for anyone.** |
| `attendance_corrections` | `id`, `employee_id`, `work_date`, `before jsonb`, `after jsonb` (`clockIn`, `clockOut`, `breakMin`), `reason` (≥ 5 chars), `corrected_by`, `corrected_at`, `request_id` | `attendance.correct`. Append-only. "Fehlenden Eintrag hinzufügen" = correction with `before = null`. Latest correction is the effective value (`calc.ts → effective`). |
| `attendance_correction_requests` | `id`, `employee_id`, `work_date`, `message`, `status`, `decided_by`, `decided_at`, `decision_note` | Staff insert own. Admin decides. No self-editing. |
| view `attendance_days` | `employee_id`, `work_date`, `original`, `effective`, `worked_min`, flags | `security_invoker = true`, so caller RLS applies. Returns exactly the `AttendanceRecord` shape. |
| `attendance_settings` (singleton) | `break_after_6h_min` (30), `break_after_9h_min` (45), `late_tolerance_min` (5), `missing_clockout_reminder` (20:00) | From Einstellungen → Öffnungszeiten & Pausenregeln. |

**No offline clocking.** The RPC requires a live authenticated call, as already specified in
DASHBOARDS.md §6.

### 3.9 Payroll preparation & deductions

The figures are preparation only (gross preview). **Taxes and social security are not
calculated.** That remains with the tax advisor or payroll software, as the UI already states.

| Table | Key columns | Rules |
| --- | --- | --- |
| `payroll_profiles` | `id`, `employee_id`, `valid_from`, `valid_to`, `pay_type`, `hourly_rate_cents`, `monthly_salary_cents`, `overtime_factor numeric(3,2)` | **Versioned**: a raise never changes closed months. Check: hourly ⇒ rate set, salary null (and vice versa). Exclusion: no overlapping validity. Read: `payroll.view` + MFA, or the employee's own rows (`payroll.view_own`). |
| `payroll_periods` | `month date` PK (first day), `status` (offen/abgeschlossen), `closed_by`, `closed_at` | Closing a month freezes adjustments and attendance corrections for that month. Reopening requires super_admin, with a reason, and is logged. |
| `payroll_adjustments` | `id`, `employee_id`, `month`, `kind`, `amount_cents` (sign check: `abzug` < 0, `bonus` > 0), `reason` (≥ 5), `status`, `proposed_by`, `reviewed_by`, `reviewed_at`, `review_note` | **Deductions** = `abzug` (e.g. advance payment, damage agreement). Proposal and approval via RPC. **Four-eyes rule** `reviewed_by <> proposed_by`, switchable (see decision D4). |
| `payroll_snapshots` | PK (`month`, `employee_id`), `data jsonb` (target, actual, overtime, base, adjustments, gross preview), `created_at` | Written when a month is closed. This is the immutable basis for CSV and print. |
| `commission_rules` | `employee_id` PK, `enabled` (false), `percent` 0–50, `updated_by` | Super admin only. Preview only, never feeds payroll automatically. |

### 3.10 Notifications & internal messages

| Table | Key columns | Rules |
| --- | --- | --- |
| `notifications` | `id`, `recipient_id` → profiles, `kind`, `title`, `body`, `link_path`, `entity_table`, `entity_id`, `read_at`, `created_at` | Created **only by triggers or RPCs** on events: new callback, new application, pending appointment, correction request, leave request, missing clock-out. Recipient reads and marks read (column grant on `read_at` only). In the Realtime publication with RLS `recipient_id = auth.uid()`. Feeds `NotificationCenter` (same `kind` values). |
| `notification_preferences` | PK (`profile_id`, `event`), `in_app`, `email` | Toggles from Einstellungen → Benachrichtigungen. |
| `private.email_outbox` | `id`, `to_email`, `template`, `payload jsonb`, `status`, `attempts`, `last_error`, `send_after`, `sent_at` | Processed by `/api/cron/email` (secret key + `CRON_SECRET`) via Resend once it is set up. Payload holds **no form contents or CVs**, only name, date and an admin link. |
| messaging | see §11.5 | **Required (D5).** Admin ↔ staff messages + announcements. |

### 3.11 Salon settings (singletons)

Singleton pattern: `id boolean primary key default true check (id)`.

| Table | Content (from content layer and Einstellungen) |
| --- | --- |
| `business_settings` | name, short name, tagline, description, address, `phone_e164`/`phone_display`, public e-mail, social links, legal (`owner_name`, `vat_id`, `chamber`, `registration_number`), walk-in texts (title, text, booking notice) |
| `booking_settings` | `mode booking_mode` (REQUEST_ONLY), `approval_mode`, `min_lead_hours` (2), `max_advance_days` (60), `cancel_cutoff_hours` (24), `slot_interval_min`, `staff_may_decide_own`, `staff_may_cancel_own`, `waitlist_enabled`, `cancellation_policy` |
| `site_settings` | feature visibility (team, careers, application form), `notification_email`, application options (positions, employment, experience), `cv_max_mb`, `application_retention_months` (6), footer texts |
| `opening_hours` | `weekday` PK, `opens`, `closes` (null = closed). Seed: Di–Fr 09–19, Sa 09–18 |
| `opening_exceptions` | `date` PK, `label`, `opens`, `closes` (null = closed): holidays |
| `walk_in_rules` | PK (`audience`, `weekday`) + `business_settings.walk_in_enabled`. Seed: herren × Fr, Sa |
| `attendance_settings` | see §3.8 |

Read access:
- anon reads the public parts: business, hours, exceptions, walk-in rules, booking mode,
  feature flags.
- `notification_email` and application retention are readable only by admins.
  This is done with column grants.

Write access: `settings.manage`. `booking_settings.mode` ≠ REQUEST_ONLY/DISABLED is rejected
until online booking is released (check in RPC).

### 3.12 Audit logs

| Object | Content |
| --- | --- |
| `audit.log` | `id bigint identity`, `occurred_at`, `actor_id`, `actor_role`, `action` (insert/update/delete/rpc name), `table_name`, `record_id`, `changed_fields text[]`, `old jsonb`, `new jsonb`, `reason` |
| `audit.access_log` | read events on sensitive data: CV opened, customer data exported, payroll CSV exported |
| trigger `audit.capture()` | `security definer`, attached to every table that has admin writes: employees, profiles, role_permissions, services, service_prices, settings, appointments, customers, attendance_corrections, leave decisions, payroll_*, commission_rules, applications |
| Read | RPC `admin_audit_feed(filters)` → requires `is_admin()` + MFA. **No client role can write, update or delete.** Personal fields in `old`/`new` are reduced to field names for customers and applicants (data minimisation). |

### 3.13 CMS (later step, already designed)

The tables are those in DATABASE.md §6, with no change in this proposal:

- `site_pages`, `page_sections`, `page_revisions`
- `media_assets` (bucket `media`, public read)
- `gallery_images`, `navigation_items`
- audience pages

They power `/admin/website` editing and replace `src/content/data/*` through
`src/content/repository.ts`.

---

## 4. Permission matrix (enforced by RLS + RPC)

S = select, I = insert, U = update, D = delete; "own" = row belongs to
`current_employee_id()` / `auth.uid()`.

| Table | anon | staff | admin | super_admin |
| --- | --- | --- | --- | --- |
| services, service_prices, employee_public_profiles (visible), opening_*, walk_in_rules, public settings columns | S | S | S I U D | S I U D |
| profiles | – | S own | S all; U is_active (not role) | S U all incl. role |
| role_permissions | – | S | S | S I U D |
| employees | – | S own | S I U | S I U |
| employee_notes | – | – | S I | S I |
| work_schedules / days / overrides | – | S own | S I U D | S I U D |
| leave_requests | – | S own, I own, withdraw own open | S, decide via RPC | same |
| leave_entitlements | – | S own | S I U | S I U |
| customers | – | – | S I U (anonymise via RPC) | same |
| customer_notes | – | – | S I (`customers.notes`) | S I |
| appointments | – | S assigned; status via RPC (policy) | S; all writes via RPC | same |
| appointment_events | – | S assigned | S | S |
| callback_requests + events/notes | – (submit via server RPC) | – | S, U via RPC, I notes | same |
| job_applications + notes | – (submit via server RPC) | – | S U, MFA | S U, MFA |
| time_clock_events | – | S own; I via `clock()` | S | S |
| attendance_corrections | – | S own | S I | S I |
| attendance_correction_requests | – | S I own | S U (decide) | same |
| payroll_profiles | – | S own | S I U, MFA | same |
| payroll_adjustments | – | S own (freigegeben) | S, propose/review via RPC, MFA | same |
| payroll_periods / snapshots | – | S own snapshot | S, close via RPC, MFA | + reopen |
| commission_rules | – | – | – | S I U |
| notifications | – | S own, U `read_at` own | same | same |
| notification_preferences | – | S U own | S U own | same |
| audit.* | – | – | via RPC, MFA | via RPC, MFA |

Example policies:

```sql
alter table public.leave_requests enable row level security;

create policy leave_select on public.leave_requests for select to authenticated
  using ( employee_id = (select private.current_employee_id())
          or (select private.has_permission('leave.manage')) );

create policy leave_insert_own on public.leave_requests for insert to authenticated
  with check ( employee_id = (select private.current_employee_id())
               and status = 'beantragt' and decided_by is null );

create policy payroll_profiles_select on public.payroll_profiles for select to authenticated
  using ( employee_id = (select private.current_employee_id())
          or ((select private.has_permission('payroll.view')) and (select private.mfa_ok())) );
```

Every policy names its role (`to authenticated` / `to anon`). There are no `using (true)`
policies on non-public data. Every table gets `enable row level security` in the same
migration that creates it. Indexes cover every column used in policies (`employee_id`,
`recipient_id`, …).

---

## 5. Explicit API grants

Supabase exposes `public` through the Data API. Nothing is reachable without an explicit grant:

```sql
-- baseline (first migration)
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
alter default privileges for role postgres in schema public revoke all on tables    from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
revoke all on schema private, audit from anon, authenticated, public;

-- then per table, only what §4 needs, e.g.
grant select on public.services, public.service_prices, public.opening_hours,
                public.opening_exceptions, public.walk_in_rules to anon, authenticated;
grant select (employee_id, slug, display_name, role_label, bio, photo_media_id,
              specializations, sort_order, is_bookable) on public.employee_public_profiles to anon;
grant select, insert on public.leave_requests to authenticated;            -- RLS narrows
grant update (status) on public.leave_requests to authenticated;            -- withdraw only (policy)
grant select, update (read_at) on public.notifications to authenticated;
grant select on public.profiles to authenticated;                           -- no column update of role
grant execute on function public.clock(clock_event_kind) to authenticated;
grant execute on function public.submit_callback_request(jsonb) to service_role;  -- not anon
```

- **Column grants** protect fields that RLS cannot (roles, `notification_email`, prices'
  `updated_by`).
- `service_role` (secret key) is used only for the cases listed in §1.3.
- A test step lists `information_schema.role_table_grants` for `anon` and `authenticated`. The
  migration fails CI if anything outside the allow-list appears.

---

## 6. GDPR (DSGVO) & data retention

| Data | Legal basis | Retention (proposal, needs legal confirmation where marked) | Mechanism |
| --- | --- | --- | --- |
| Callback requests not converted | Art. 6 (1) b (pre-contract) | 6 months after closure ⚖ | `delete_after`; nightly `pg_cron` delete |
| Job applications + CV | § 26 BDSG / Art. 88 | 6 months after rejection (AGG) ⚖; longer only with `keep_on_file_consent_at` | nightly job deletes row + storage object |
| Customers | Art. 6 (1) b/f | anonymise 3 years after last visit ⚖ | `anonymize_customer()`: name → "Gelöschter Kunde", phone/email null, notes deleted; appointments keep price/service for accounting |
| Appointments | HGB § 257 / AO § 147 (where they back invoices) | 10 years for records that back invoices, otherwise 3 years ⚖. Only the customer link is anonymised early | nightly job |
| Attendance events + corrections | § 16 (2) ArbZG, MiLoG § 17 | at least 2 years, proposal 3 years after year-end ⚖ | nightly job, never before the period is closed |
| Payroll profiles, adjustments, snapshots | AO § 147 / HGB § 257 | 8 years for vouchers or 10 years for wage accounts, from year-end ⚖ (tax advisor confirms) | nightly job |
| Leave requests (incl. sick days) | § 26 BDSG | 3 years after year-end ⚖; sick entries contain no diagnosis | nightly job |
| Notifications | Art. 6 (1) f | 90 days | nightly job |
| E-mail outbox | Art. 6 (1) f | 30 days after sending (payload deleted after sending) | nightly job |
| Rate-limit rows | Art. 6 (1) f | 24 h (hashed, daily-rotating salt; no plain IP stored) | hourly job |
| Audit log | Art. 6 (1) c/f | 3 years ⚖ | nightly job |
| Former employees (account) | – | login deleted at exit; HR data per rows above | offboarding Server Action |

Data-subject rights:
- **Art. 15/20 export:** RPC `export_customer(id)` / `export_employee(id)` → JSON download.
  Logged in `audit.access_log`.
- **Art. 17 erasure:** `anonymize_customer()`. Applicants: hard delete. Employees: deletion
  respects the statutory periods above. The admin sees which data must still be kept and why.
- **Art. 16 rectification:** normal admin edit (audited).

**D7 applies to this whole table:**
- Every period is a configurable row in `retention_policies` (§11.7), not a constant.
- **No irreversible automatic deletion runs until the rules are approved** (legal + accounting
  review). Until then the nightly job only reports what *would* be deleted.

Hosting and contracts:
- Supabase in Ireland (EU, D9).
- Sign the DPA/AVV for each provider:
  - Supabase;
  - Vercel (functions in `fra1`);
  - Resend (EU region).
- Update /datenschutz before go-live (already in HANDOVER_CHECKLIST D).

Minimisation:
- No IP addresses stored, only salted hashes.
- No medical data.
- No CV attachments in e-mails.
- Notification e-mails carry no form contents.
- Phone numbers normalised to E.164 for duplicate detection.

---

## 7. Data access in the app (no UI change)

- `src/lib/supabase/database.types.ts` is generated by `supabase gen types typescript`. The
  three client factories become typed.
- `src/features/dashboard/repository.ts`: same exported functions, bodies query Supabase.
  `DEMO_STAFF_ID` is replaced by the session's `employee_id`. The Zod parse stays as a runtime
  guard.
- `src/content/repository.ts`: same, with `unstable_cache` / `revalidateTag('content:<entity>')`
  per DATABASE.md §6. The site stays statically fast.
- New `src/features/auth/` contains:
  - `getSession()`;
  - `requireRole()`;
  - `requirePermission()`, which uses the existing `can()`;
  - a `requireMfa()` guard.
- Server Actions per board (appointments, callbacks, attendance, leave, payroll, settings,
  services, website). Each one follows the same steps: Zod parse → permission → RPC or table
  write → revalidate.
- **Demo data** (`mock/data.ts`) stays for the protected client demo and local preview. It is
  never seeded into production.

---

## 8. Seeding

The seed comes from the existing content files only (real salon data):

- business data, opening hours, walk-in rule;
- services + prices (official list Dec 2026);
- booking settings (REQUEST_ONLY);
- role_permissions;
- attendance break rules.

**No fictional employees, customers or pay** are seeded into production. The first super_admin
is created by invitation of the owner's e-mail (still needed from the owner, HANDOVER A).

---

## 9. Migration & implementation plan

Tooling:
- Supabase CLI, migrations in `supabase/migrations/<timestamp>_<name>.sql`.
- Reviewed in git, applied with `supabase db push`.
- RLS tests with pgTAP in `supabase/tests/` (`supabase test db`).
- Each step ends with `npm run check` + RLS tests and is committed separately.

| Step | Migration / work | Visible effect |
| --- | --- | --- |
| 1 | `0001_foundation`: extensions (`btree_gist`, `pg_cron`), schemas `private`/`audit`, enums, grant baseline, helper functions, `updated_at` + audit trigger functions | none |
| 2 | `0002_settings`: settings singletons, opening hours/exceptions, walk-in rules + seed | none |
| 3 | `0003_catalogue`: services, service_prices + seed from `catalogue.ts` | none |
| 4 | `0004_identity`: profiles, role_permissions, employees, public profiles, employee_services, employee_notes. **Auth wiring:** proxy session refresh, `/anmelden`, `/auth/confirm`, invite flow, MFA for admins | login works; dashboards still on demo data |
| 5 | `0005_schedules_leave` | Dienstplan + Urlaub real |
| 6 | `0006_customers_appointments`: customers, notes, appointments, events, exclusion constraint, RPCs | Termine + Kunden real |
| 7 | `0007_forms`: callbacks, applications, rate limits, storage bucket, submit RPCs + Server Actions (Turnstile, honeypot) | public forms really send |
| 8 | `0008_attendance`: clock events, corrections, requests, view | Zeiterfassung real |
| 9 | `0009_payroll`: profiles, periods, adjustments, snapshots, commission | Lohnvorbereitung real |
| 10 | `0010_notifications_messaging`: notifications + triggers, preferences, outbox, **messages + announcements (§11.5)**, Realtime publication, cron routes | bell, inbox, announcements, e-mails (after Resend) |
| 11 | `0011_cms`: DATABASE.md §6 tables + seed from `src/content/data` | `/admin/website` editable |
| 12 | `0012_retention`: GDPR functions + `pg_cron` schedules; remove preview gate; grant allow-list test; security advisor clean | production-ready |

Rollback: every migration has a tested `down` script kept in `supabase/rollback/` (not applied
automatically). Production is backed up before each push (daily backups + PITR, if the plan
allows).

**Before any SQL runs:** each step is shown as a diff for your approval, as with all previous
phases.

---

## 10. Approved decisions (2026-12-04)

| # | Decision | Consequence in this architecture |
| --- | --- | --- |
| D1 | No customer accounts. Requests without registration | Roles stay `super_admin/admin/staff`. Customers are CRM records. The callback form remains the anonymous entry point |
| D2 | Existing project = **production**. Development on a **local** Supabase stack; hosted staging later. **No test data in production, ever** | §12. Test fixtures exist only inside rolled-back test transactions and local `seed.sql`. `.env.local` switches to the local stack |
| D3 | Server-side validated endpoints, rate limit, CAPTCHA | Server Action → Turnstile → rate limit → Zod → `service_role`-only RPC (§1.3 b) |
| D4 | Configurable approval workflows; two-person approval when possible; audited single-admin alternative; deductions compliant with German law | §11.3 |
| D5 | Internal messaging **required**: admin → staff, staff → admin, announcements | §11.5 |
| D6 | MFA mandatory for administrators + secure account recovery | Admin rights are **inactive without `aal2`** (database level, tested). Recovery in §11.4 |
| D7 | Retention configurable, subject to legal/accounting review. **No irreversible automatic deletion before approval.** Legal holds | §11.7 |
| D8 | Cloudflare Turnstile | Form Server Actions (Step 7) |
| D9 | Project stays in **Ireland (EU)** | DPA with Supabase; Vercel functions `dub1` (Dublin) to sit next to the database; /datenschutz names Ireland |

---

## 11. Additional requirements

### 11.1 Multi-location without extra complexity
- Table `locations` (Step 1) with one default row ("hauptsalon"). Each location has its own
  `timezone`.
- **Location-scoped** tables get `location_id not null default private.default_location_id()`:
  opening hours, exceptions, holidays, walk-in rules, booking settings, schedules, appointments,
  callback requests, clock events.
  - Today the app never passes a location; the default fills it.
  - A second salon later is a data change, not a migration of every table.
- **Organisation-wide** tables (no location): permissions, payroll, customers (shared CRM),
  messages.
- Employees have `home_location_id`. Working at several locations later means one join table
  `employee_locations`.
- The UI shows no location selector until a second location exists.

### 11.2 Absences, holidays, opening exceptions, overtime
- **Absences:** `leave_requests.type` = `urlaub | krank | sonstiges` plus later additions such as
  `fortbildung`, `elternzeit`, `unbezahlt` (enum values can be added).
  - Sick leave stores dates and the `certificate_received` flag only. **No diagnosis, no
    upload.** Since 2023 the eAU is retrieved electronically by the payroll office.
  - Sick days are visible only to `leave.manage`. Colleagues see "abwesend", never the reason.
- **Vacation balance:** `leave_entitlements` per year (entitlement, carry-over, expiry date of
  carry-over). Booked days come from approved requests.
- **Public holidays:** `public_holidays(location_id, date, name, source)`. Seeded per year for
  **Hessen** (Wiesbaden), editable. They count as closed days for bookings and are excluded when
  vacation days are calculated.
- **Exceptional opening hours:** `opening_exceptions(location_id, date, opens, closes, label)`.
  Null means closed.
- **Overtime:** ledger `overtime_entries(employee_id, month, minutes, kind, reason, approved_by)`.
  - `kind`: `aufbau` (accrued at month close: actual − target, from `attendance_days` and the
    versioned schedule), `auszahlung` (paid out via payroll), `freizeitausgleich` (time off),
    `korrektur`.
  - The balance is the sum of entries. Payout and corrections go through the approval workflow
    (§11.3).
  - The contractual rules (cap, expiry, Freizeitausgleich vs. payout) are per-employee settings,
    because they depend on the employment contract.

### 11.3 Approval workflows (D4) and payroll deductions
- `approval_policies(action pk, mode, updated_by)`.
  - Actions: `payroll_adjustment`, `payroll_period_close`, `payroll_period_reopen`,
    `overtime_payout`, `attendance_correction`, `leave_decision`.
  - Modes:
    - `single`: one authorised person;
    - `two_person`: approver ≠ proposer, always;
    - `two_person_when_possible`: the default for payroll actions.
- **Two-person rule:** enforced in the RPC (`reviewed_by <> proposed_by`) when at least one
  *other* active user exists with the permission **and** MFA enrolled.
- **Single-administrator alternative** (explicit, audited):
  1. The super admin records a `single_admin_authorization` (action, written statement, validity
     ≤ 12 months, MFA session). It is visible in Einstellungen and expires automatically.
  2. While it is valid and no second approver exists, a self-approval requires a reason and a
     confirmation. It is stored with `self_approved = true`.
  3. It appears in the audit log and in a monthly "Selbstfreigaben" report for the tax advisor.
  4. As soon as a second admin exists, the authorization no longer applies.
- **Deductions and German employment law.** The system **prepares**; it does not decide legality
  or compute net pay.
  - Every `abzug` requires a `legal_basis`:
    - `vorschuss` (advance);
    - `arbeitgeberdarlehen` (written loan agreement);
    - `schadensersatz_vereinbarung` (written acknowledgement or agreement);
    - `sachbezug` (benefit in kind);
    - `sonstige_vereinbarung`.
    It also requires an `agreement_reference`.
  - Not representable, by design:
    - deductions for cash shortfalls without a Mankoabrede;
    - deductions as a penalty;
    - any reduction below the minimum wage (MiLoG §§ 1, 3).
  - Offsetting against net pay is limited to the attachable part (§ 394 BGB, §§ 850 ff. ZPO).
    The system cannot compute net pay, so each deduction is flagged "Prüfung durch
    Lohnbuchhaltung erforderlich". The export carries it as information, not as a final
    amount.
  - Garnishments (Pfändungen) are out of scope: payroll software only.
  - Wage statement (§ 108 GewO): issued by the payroll software. Our export is the input for it.

### 11.4 MFA and account recovery (D6)
- Admin and super_admin must enrol TOTP. Enrolment of a **second factor** (backup device) is
  prompted at setup.
- **Database enforcement:** `private.is_admin()` and `private.has_permission()` return false for
  admins without `aal2`. A stolen password alone yields no admin data.
- Staff: password plus optional TOTP. Reset by e-mail link (`/anmelden/passwort`).
- **Lost MFA device (admin):**
  1. Another super_admin verifies the person's identity in person or by phone.
  2. In their own MFA session, they trigger "MFA zurücksetzen". The Server Action checks
     permission first, then deletes the factor via the Auth Admin API (use (a)).
  3. The action is audited, the affected user is notified, and the next sign-in forces
     re-enrolment. All sessions of that user are revoked.
- **Sole super_admin locked out (break-glass):**
  1. The Supabase organisation owner (with its own MFA) removes the factor in the Supabase
     dashboard.
  2. They record the event in `audit.log` with a manual SQL statement (template in the runbook).
  3. Recommendation: two Supabase organisation owners (salon owner + developer).
- Password policy: minimum 10 characters. Leaked-password protection on (if the plan allows).
  Sessions time-boxed (inactivity 12 h for admins).

### 11.5 Internal messaging (D5)
| Table | Columns | Rules |
| --- | --- | --- |
| `message_threads` | `id`, `kind` (`direct` / `to_management`), `subject`, `entity_table`, `entity_id` (optional link, e.g. a leave request), `created_by`, `created_at`, `closed_at` | Staff can start only `to_management` threads, visible to everyone with the `messages.management` permission (admins). Admins can start `direct` threads to one employee. **No staff-to-staff threads.** |
| `message_thread_members` | PK (`thread_id`, `profile_id`), `last_read_at` | Membership drives RLS and unread counts |
| `messages` | `id`, `thread_id`, `sender_id`, `body` (≤ 4000), `created_at`, `edited_at`, `deleted_at` (soft) | Insert by members only. Edit or delete own within 15 min. Append history in audit |
| `announcements` | `id`, `location_id` (null = all), `title`, `body`, `audience_role` (all / staff / admin), `publish_at`, `expires_at`, `pinned`, `created_by` | Created by `messages.announce` (admins) |
| `announcement_reads` | PK (`announcement_id`, `profile_id`), `read_at` | Read confirmation, visible to admins |

- **Reused UI:**
  - The existing `NotificationCenter` bell gets the new kind `nachricht`.
  - Messages open in the existing `Dialog`/`Card` components.
  - Announcements appear as a card on the existing `/staff` and `/admin` overviews.
  - Routes are unchanged: the inbox is a dialog or panel inside the existing Shell.
- **Realtime:** `messages` and `announcements` join the publication. RLS is applied to Realtime.
- New permissions (added in that step and mirrored in `permissions.ts`): `messages.management`,
  `messages.announce`.
- Retention: configurable (§11.7). Proposal: 2 years.

### 11.6 Reports (PDF and Excel)
- Data comes from SQL views with `security_invoker = true`, so RLS applies to exports exactly as
  on screen. Metric definitions stay those of DATABASE.md §8.
- **Excel (.xlsx):** generated server-side in a Route Handler with `exceljs` (new dependency,
  added in that step). CSV stays available.
- **PDF:** server-generated with `@react-pdf/renderer` (new dependency) for payroll preparation,
  attendance and reports. The existing print layout stays as a fallback.
- Files are streamed to the browser and **not stored**. Every export is written to
  `audit.access_log` (who, what, filter).

### 11.7 Retention, legal holds, deletion exceptions (D7)
- `retention_policies(category pk, retain_months, anchor, action, is_enforced default false,
  approved_by, approved_at, legal_reference, note)`.
  - `anchor` examples: `closed_at`, `last_visit_at`, `year_end`.
  - `action`: `delete`, `anonymize` or `report_only`.
- `legal_holds(id, table_name, record_id, reason, placed_by, placed_at, released_at)`. Rows under
  an active hold are never deleted or anonymised. Use it for disputes, tax audits and
  labour-court cases.
- The nightly job runs in **report-only mode** until a policy has `is_enforced = true`. Setting
  it to true requires super_admin + MFA + the reference to the legal or accounting approval. It
  is audited.
- Statutory minimums are **floors**: a policy cannot be set below them.
  - attendance ≥ 24 months (§ 16 ArbZG);
  - payroll records 8/10 years (AO § 147, HGB § 257);
  - applies to every category with a legal minimum.
- Deletion runs in batches inside transactions. Each run writes a summary (category, count) to
  `audit.log`, never the deleted personal data itself.

### 11.8 Booking rules (preserved and configurable)
- `booking_settings.mode` per location: `REQUEST_ONLY` (current) / `ONLINE_ONLY` / `BOTH` /
  `DISABLED`.
  - "Booking activation / deactivation" means switching to or from `DISABLED`.
  - Online modes stay blocked by the RPC until online booking is released.
- `walk_in_rules(location_id, audience, weekday)` + `walk_in_enabled`. **Seed preserves today's
  rule: Herren Friday (5) and Saturday (6) walk-in only.** The rule is editable in Einstellungen
  and enforced server-side in `create_appointment` and `submit_callback_request`.
- Appointment rules (lead time, horizon, cancellation cutoff, staff may decide or cancel own) are
  configurable in `booking_settings`.
- **The current workflow is unchanged:**
  1. The customer sends a request.
  2. It appears in admin "Terminanfragen".
  3. The admin converts it after the availability check.
  4. The appointment is `pending` → `confirmed` by an admin, or by the assigned staff member if
     the policy allows.

### 11.9 Time zone & integrity
- **Instants** (appointments, clock events, logs) are `timestamptz`. **Wall-clock rules** (opening
  hours, shifts) are `time` + the location's `timezone`.
- Conversion uses `private.local_to_utc()` / `private.local_date()`, based on the IANA database,
  so daylight saving is correct (tested for 2027-03-28 and 2027-10-31 in §14).
- Bookable slots lie inside opening hours (≥ 09:00), so the DST gap and overlap (02:00–03:00)
  never fall into a bookable range.
- Worked time is computed from real elapsed time, so a DST night counts correctly.
- **Integrity:**
  - foreign keys everywhere;
  - check constraints for every business rule that fits in one row;
  - exclusion constraints for overlaps (appointments, schedule versions, payroll profile
    versions);
  - state changes only in RPCs, which run as one transaction each;
  - advisory locks where a rule spans rows (last super admin, singleton settings, month close).

### 11.10 Private storage for sensitive documents
| Bucket | Content | Access |
| --- | --- | --- |
| `applications` | applicant CVs (PDF) | admins with `applications.manage` + MFA, 60 s signed URLs, every access in `audit.access_log` |
| `hr-documents` | employment contracts, written agreements behind deductions (§11.3), certificates if ever needed | path `{employee_id}/…`. Read: `employees.manage` + MFA, or the employee for files marked `shared_with_employee`. Write: admins. Signed URLs only |
| `media` | public website images | public read, admin write |

The private buckets have no public URLs and no anon policies. MIME types and sizes are
restricted per bucket. Uploads are checked server-side (magic bytes).

---

## 12. Environments (D2)

| | local | staging (prepared, later) | production |
| --- | --- | --- | --- |
| Supabase | CLI + Docker (`npx supabase start`) | separate hosted project, EU | existing project, Ireland |
| Data | fictional, rolled-back test fixtures + local `seed.sql` | synthetic only | real only, **never test data** |
| Migrations | `db reset` any time | `db push` after local tests | `db push` **only after written approval of the step** |
| Keys | local keys in `.env.local` | Vercel Preview env | Vercel Production env + salon password manager |

- Details and commands: `supabase/README.md`.
- **Action after approval:** `.env.local` currently holds the production keys. Once the local
  stack runs, it is switched to the local keys, so `npm run dev` can never write into
  production. The production values stay in the password manager and go into Vercel at go-live.

---

## 13. Backup & disaster recovery

| Topic | Plan |
| --- | --- |
| Plan level | **Supabase Pro** before go-live: daily backups, 7 days retained. **PITR add-on recommended** (restore to any second within the window). The free plan has no usable backups |
| Second copy | Weekly logical dump (`supabase db dump`, schema + data), encrypted (age/GPG), stored in an EU storage account owned by the salon, kept 8 weeks. Keys in the password manager |
| Storage objects | **Not part of database backups.** The `applications`, `hr-documents` and `media` buckets are synced weekly to the same encrypted storage |
| Targets | RPO ≤ 24 h (≤ minutes with PITR). RTO ≤ 4 h |
| Restore drill | Quarterly: restore the latest dump into the local or staging stack, run the test suite, record the result in the runbook. **Never restore over production without a decision by the owner** |
| Migration safety | Fresh backup confirmed before every production push. Additive, forward-only migrations preferred. Rollback scripts in `supabase/rollback/`. Destructive changes in a separate, explicitly approved step |
| Secrets | Secret keys rotatable in Supabase (new `sb_secret_` key, then revoke the old one). Rotation after any suspected leak and when staff with access leave |
| Incident | Runbook: revoke keys → assess `audit.log` → inform the owner → DSGVO Art. 33 notification within 72 h if personal data is affected |

---

## 14. Step 1 — Foundation & identity core (APPLIED 2026-12-04, 66/66 tests green)

> **Strategy change 2026-12-04 (owner decision):** during the initial phase the existing hosted
> project is used directly for development while it contains no real data. No Docker, no second
> project. The local-stack instructions below and in §12 apply again **before real data
> exists** (§15). Execution record: §15.

Files:

| File | Purpose |
| --- | --- |
| `supabase/migrations/20261204120000_foundation.sql` | the migration |
| `supabase/tests/0001_foundation.test.sql` | 66 pgTAP security tests (local only, rolled back) |
| `supabase/rollback/20261204120000_foundation.down.sql` | manual rollback |
| `supabase/README.md` | environments, commands, Auth config |

What it creates:

1. **Schemas** `private` and `audit`, unreachable for every API role.
2. **Explicit-grant baseline:**
   - revokes Supabase's automatic grants in `public` for anon, authenticated and service_role;
   - revokes PUBLIC `EXECUTE` on every function.
3. **Types** `app_role`, `audience`.
4. **Tables:**
   - `locations` (seed: Hauptsalon, Europe/Berlin);
   - `permissions` (the 24 keys from `permissions.ts`);
   - `role_permissions` (same matrix as the code);
   - `employees`;
   - `profiles`;
   - `profile_permission_overrides`;
   - `account_invitations`.
5. **Helpers:**
   - `has_permission`, `is_admin` and `is_super_admin` are MFA-aware;
   - `current_employee_id`;
   - Berlin time conversion.
6. **Guards (triggers):**
   - only super_admin changes roles, never their own;
   - admins cannot touch admin accounts;
   - the last super_admin cannot be removed, including from the SQL console (advisory lock
     against races);
   - super-admin-only rights cannot be handed out;
   - nobody edits their own rights;
   - invitation rules.
7. **Invitation-only account linking** via trigger on `auth.users`. It never blocks Supabase
   Auth; failures are logged.
8. **Audit trail:**
   - generic trigger on all 7 tables;
   - personal values (e-mail, phone) are redacted;
   - append-only, even for the owner;
   - `admin_audit_feed()` for admins with MFA.
9. **RLS** on every table, with policies per operation.
10. **Grants allow-list:** column-level where needed. **anon: nothing. service_role: nothing.**

What the tests prove (66 assertions):

- **Structure:**
  - RLS is on everywhere;
  - anon and service_role have zero table, column and function privileges;
  - authenticated has exactly the allow-listed privileges;
  - every SECURITY DEFINER function pins `search_path`.
- **Access:**
  - anon and the secret key cannot read employees or profiles;
  - staff see only their own row;
  - an admin without MFA sees only their own row;
  - an admin with MFA sees all rows;
  - a deactivated user sees nothing.
- **Escalation attempts fail:**
  - self-promotion;
  - an admin changing roles or deactivating the owner;
  - an admin inviting an admin;
  - granting super-admin rights;
  - editing one's own rights;
  - removing the last super admin.
- **Audit:**
  - changes are recorded with actor and fields;
  - personal values are redacted;
  - log entries cannot be updated or deleted.
- **Time:** Berlin conversion is correct on both DST switch days.

What it deliberately does **not** do yet:
- no salon data beyond the location name;
- no customers, appointments, attendance or payroll tables (Steps 2–9);
- no app code changes (auth wiring is Step 4);
- no change to the website or dashboards.

Execution order after approval:
1. Install Docker Desktop.
2. `npx supabase init` + Auth config.
3. `npx supabase start`.
4. `db reset`.
5. `test db` (all 66 green).
6. `db lint`.
7. Report to the owner.
8. **Production push only after a separate approval.**

---

## 15. Step 1 execution record (2026-12-04)

| # | Action | Result |
| --- | --- | --- |
| 1 | Identity + emptiness checked immediately before execution | ref `qtxbuafmsmiipcpftdrp`, eu-west-1, Postgres 17.12. 0 auth users, 0 tables, 0 buckets, 0 objects, no migration history |
| 2 | Schema snapshot | `supabase/snapshots/2026-12-04_before-foundation.catalog.json` (catalog-based, read-only). `db dump` needs Docker, so it was not used |
| 3 | `db push` | `20261204120000_foundation` applied and present in `supabase_migrations.schema_migrations` |
| 4 | Object verification | 2 schemas, 2 enums, 9 tables (7 public + 2 audit, all RLS), 22 policies, 21 functions (all `search_path` pinned), 20 triggers, grants exactly as allow-listed. **anon / service_role: zero grants** |
| 5 | pgTAP suite | **66/66 passed** (single rolled-back statement, see `supabase/README.md`) |
| 6 | Residue check | 0 auth users, 0 profiles, 0 employees, 0 invitations, 0 audit rows; pgTAP extension not installed; seeds unchanged (1 location, 24 permissions, 40 role rows) |
| 7 | Live REST API check | anon: 401 on every table/RPC. Secret key: **403** on every table/RPC. OpenAPI schema visible only with the secret key |
| 8 | `lint`, `typecheck`, `build` | all green; website and dashboards unchanged |

Fixes during execution (tests only; the migration was not changed):
- Test A6 sorted with `order by 1 collate "C"`. In Postgres that sorts by the constant 1, not
  column 1. Now it sorts by the expression.
- Test A6 compared `information_schema` values (collation "C") with plain text. Now it uses an
  explicit `collate "default"`.
- New runner `supabase/scripts/build-remote-test.mjs` (no dependencies): tests run without
  Docker, with guaranteed rollback and per-statement error reporting.

### 15.1 Remaining security limitations (documented, accepted for this phase)

| # | Limitation | Why | Mitigation |
| --- | --- | --- | --- |
| R1 | **Database owner `postgres` bypasses RLS** (`BYPASSRLS`) and can alter or drop any of our objects, including disabling the audit triggers | Supabase's admin role by design | The DB password and dashboard access are the real perimeter. Keep the password only in the password manager and `.env.local`. MFA on the Supabase account. Two org owners. Rotate the DB password after this phase. Supabase platform logs record dashboard SQL |
| R2 | **Audit log is append-only against API users and normal SQL, not against a determined owner** (owner can `alter table … disable trigger`) | Same as R1 | For legal-grade immutability later: periodic export of `audit.log` to external write-once storage (Step 12) |
| R3 | `service_role` has `BYPASSRLS` | Supabase design | Compensated: zero table and function grants (verified via SQL and live API: 403). Future grants only for the RPCs named in §1.3 |
| R4 | **Hosted DB used for development** (decision 2026-12-04) | owner decision | Tests refuse to run once any user exists. Fixtures are always rolled back. **Before real data:** separate dev/test database (§15.3) |
| R5 | `.env.local` holds the production DB URL (full admin) and secret key on the dev machine | current phase | git-ignored, never printed (masking wrapper). Remove the DB URL after the development phase and rotate the password |
| R6 | TLS certificate of the pooler is not pinned by the CLI connection | CLI default | Connection is encrypted. Optional: download the Supabase CA cert and use `sslmode=verify-full` |
| R7 | The tests simulate API roles by `set role` + JWT claims inside Postgres. MFA (`aal2`) is simulated in the claims | standard pgTAP approach | Real MFA sign-in is verified end-to-end in Step 4 (auth wiring) with a dedicated test account that is deleted afterwards |
| R8 | The `auth.users` trigger is verified with inserts as `postgres`, not through a real Supabase invite e-mail | no permanent accounts allowed yet | End-to-end invitation test in Step 4 |
| R9 | `rls_auto_enable()` (Supabase-managed event-trigger function in `public`) had its PUBLIC execute revoked by our baseline | explicit-grant model | No functional effect: event triggers do not need EXECUTE. Documented here as the only touch on a Supabase-provided object |
| R10 | Supabase plan level and backups not yet confirmed | §13 | Upgrade to Pro + PITR before real data |
| R11 | Auth settings (password length, leaked-password check, MFA TOTP, session timeouts) are set in the dashboard, not in code | hosted project | Checklist in Step 4. Sign-up disabled ✅ (verified via API) |

### 15.2 Proposed Step 2 — Salon settings, opening hours, holidays, walk-in rules

Migration `0002_settings` (no personal data):
- `business_settings`, `booking_settings` (mode REQUEST_ONLY, staff policy toggles),
  `site_settings`, `attendance_settings`. Location-scoped where relevant.
- `opening_hours` (seed Di–Fr 09–19, Sa 09–18, So/Mo closed), `opening_exceptions`,
  `public_holidays` (Hessen 2027 seed), `walk_in_rules` (**seed: Herren Fr + Sa, preserving
  today's rule**).
- Public read for the website-relevant columns (anon `SELECT` via column grants). Writes need
  `settings.manage` + MFA. Audit on every table.
- RPC helpers `private.is_walk_in_only(location, audience, date)` and
  `private.is_open(location, timestamptz)`, DST-correct.
- Tests: anon reads only public columns (not `notification_email`); staff cannot write; admin
  without MFA cannot write; walk-in and opening checks around DST and holidays; seed equals
  `src/content/data/business.ts`.
- No app code change yet: the website keeps reading `src/content/data` until the CMS step. The
  seed is checked for equality with it.

> Step 2 was implemented as proposed, with the extensions listed in §16.

### 15.3 Before real data: separate development & test strategy (required)
1. Create a separate dev/test database (second hosted project in the EU, or a local stack with
   Docker). Same migrations, synthetic data only.
2. Switch `.env.local` to it. Remove the production DB URL from the dev machine. Rotate the
   production DB password and secret key.
3. Production receives migrations only via approved `db push` after the suite passed on dev.
4. Upgrade production to Pro + PITR. First backup and restore drill (§13).

---

## 16. Step 2 — Salon settings, hours, holidays, booking & walk-in rules (APPLIED 2026-12-04)

Files:
- `supabase/migrations/20261204130000_settings.sql`
- `supabase/tests/0002_settings.test.sql` (87 tests)
- `supabase/rollback/20261204130000_settings.down.sql`

### 16.1 Data model
| Object | Purpose | Seed (source) |
| --- | --- | --- |
| `holiday_regions` | ISO 3166-2 regions; each location points to one | `DE-HE` Hessen |
| `public_holidays` | statutory (computed) + manual regional days per region | 12 Hessen holidays × 2026–2030 (HFeiertagsG), computed via `private.easter_sunday` / `private.hessen_holidays` |
| `locations` (+9 columns) | address, phone, e-mail, `holiday_region`, `closed_on_public_holidays` | business.ts address/phone; region DE-HE; holiday closing **NULL = unconfirmed → treated as closed** |
| `business_settings` (singleton) | name, short name, tagline, description, social, legal fields, **`bookings_enabled` (global switch)** | business.ts; legal fields NULL (owner data pending) |
| `opening_hours` | **several intervals per weekday**. Breaks are the gaps between them | business.ts: Di–Fr 09–19, Sa 09–18, Mo/So closed |
| `opening_exceptions` + `opening_exception_hours` | temporary closures (date range) and special hours (single day, own intervals) | none (`business.holidays = []`) |
| `booking_settings` (per location) | mode, approval mode, cancellation policy, request rules, online-booking rules, walk-in announcement | REQUEST_ONLY, engine off. Request window 0–90 days and start ≥ 30 min before closing (forms/schemas.ts). Online rules NULL. Walk-in texts from business.ts |
| `audience_booking_rules` | per location × Herren/Damen/Kinder: requests on/off, online on/off, notice/horizon overrides | all enabled, no overrides |
| `walk_in_rules` | per location × audience × weekday | **Herren Freitag + Samstag** (business.ts) |

### 16.2 Integrity
- Exclusion constraints (btree_gist):
  - no overlapping opening intervals per location and weekday;
  - no overlapping exceptions per location;
  - no overlapping special-hour intervals.
- Checks:
  - `closes > opens`;
  - weekday 1–7;
  - special hours only on a single day;
  - exception length ≤ 366 days;
  - number ranges for every rule;
  - walk-in announcement needs its texts.
- Triggers: a closure cannot carry opening times, and changing special hours into a closure is
  rejected while times exist.
- **REQUEST_ONLY protection:**
  - `online_booking_active` is not updatable through the API (column grant);
  - online modes require the engine (check constraint);
  - so the website cannot switch into online booking by mistake.
- Timezone: wall-clock values are `time` + the location's `timezone`. Conversion uses the IANA
  database, so it is DST-correct (tested on both switch days).

### 16.3 Business-rule functions (no API grants yet; used by the form RPC in Step 7)
| Function | Rule |
| --- | --- |
| `private.opening_intervals(location, date)` | exception > public holiday (if the location closes or is unconfirmed) > weekly hours |
| `private.is_open(location, timestamptz)` | open at an instant (Berlin wall clock) |
| `private.is_walk_in_only(location, audience, date)` | walk-in rule active and matching weekday |
| `private.check_request(location, audience, date, time, now)` | server version of `callbackDateIssues()`: same order and rules, server time. Returns a reason code or NULL:<br>`BOOKINGS_DISABLED`, `AUDIENCE_DISABLED`, `DATE_IN_PAST`, `DATE_TOO_SOON`, `DATE_TOO_FAR`, `CLOSED`, `WALK_IN_ONLY`, `TIME_IN_PAST`, `OUTSIDE_HOURS`.<br>`TIME_IN_PAST` (earlier time on the same day) is a server-side addition the browser form does not check |

### 16.4 Access
- **Public (anon):** column-level `SELECT` on approved business information only:
  - hours, exceptions (without the internal note), holidays, booking mode and walk-in texts;
  - business info, location address.
  No `updated_by`, `created_*` or notes. No writes.
- **Signed-in:** read everything in these tables.
- **Write:** `settings.manage` **and** MFA. A delegated `settings.manage` for a staff member
  also needs MFA. Statutory holidays cannot be deleted; manual ones can.
- `service_role`: still no privileges.
- Step-1 change: `locations_update` now also requires MFA. anon may read active locations
  (public columns).

### 16.5 Execution record
| # | Action | Result |
| --- | --- | --- |
| 1 | Conflict review | no name clashes with Step 1. Additive only (9 columns on `locations`, policy replaced by a stricter one) |
| 2 | No real data | 0 auth users, 0 profiles, 0 employees, 0 audit rows |
| 3 | Dry run | 1 migration pending |
| 4 | **Trial run with forced rollback** (whole migration executed, then rolled back) | 121 statements OK, nothing left behind |
| 5 | `db push` | applied; history `20261204120000`, `20261204130000` |
| 6 | Step-2 suite | **87/87 passed** |
| 7 | Step-1 regression | **66/66 passed** |
| 8 | Residue | 0 users, profiles, employees, invitations, overrides, exceptions or manual holidays; pgTAP removed. 1 audit row = the migration's own address update (actor NULL, system) |
| 9 | Live REST API | anon reads hours, business info, booking mode, walk-in rules, holidays and address (200). Internal columns: 401. Writes: 401. Secret key: 403 everywhere |
| 10 | lint, typecheck, build | green; website and dashboards unchanged |

Test-suite change in Step 1 (not a weakening): A3 and A6 previously checked grants for the
*whole* schema. They are now scoped to the Step-1 identity/HR tables. The cumulative
allow-list for all tables is checked in 0002 (S2–S9) and must be extended in each new suite.

### 16.6 Open owner decisions (added to HANDOVER_CHECKLIST)
- Is the salon closed on public holidays? (until confirmed: treated as closed)
- Cancellation policy, approval mode, online-booking notice, horizon and slot interval (needed
  only for online booking)
- Legal data (Impressum), public e-mail

### 16.7 Proposed Step 3 — Service catalogue & per-audience prices
- `services` (ids = current kebab ids), `service_prices` (service × Herren/Damen/Kinder:
  available, price or "auf Anfrage", "ab" flag, duration, optional Kurz/Mittel/Lang prices),
  `employee_services` (who performs what, optional duration/price override).
- Seed **only** from `src/content/data/catalogue.ts` (official price list Dec 2026). The test
  compares every price with that file.
- Integrity:
  - exactly 3 price rows per service;
  - if length prices exist, the main price = the lowest of them;
  - price 0–1000 €, duration 5–480 min.
- Public read of visible services and prices. Writes need `website.manage` + MFA. Every price
  change is audited (who, old → new).
- No app change yet (the website keeps reading `catalogue.ts` until the content repository
  switches over).

> Implemented in §17. Difference from this proposal: **no "exactly 3 price rows"**. A missing row
> means "not offered for this audience", and length prices are optional.

---

## 17. Step 3 — Services, pricing catalogue, employee assignments (APPLIED 2026-12-04)

Files:
- `supabase/migrations/20261204140000_catalogue.sql`
- `supabase/tests/0003_catalogue.test.sql` (80 tests)
- `supabase/rollback/20261204140000_catalogue.down.sql`
- `supabase/scripts/verify-catalogue.mjs` + `.sql` (live comparison with `catalogue.ts`)

### 17.1 Data model
| Table | Purpose | Seed (catalogue.ts) |
| --- | --- | --- |
| `service_categories` | the Herren / Damen / Kinder pages: label, numeral, order, visibility, all texts, image ids, principles | 3, texts verbatim |
| `services` | id (kebab, = current ids), name, description, source, `sort_order`, **`status` active / inactive / archived**, `is_visible` (website), `is_bookable` (may be requested or booked) | 19, all active, visible, bookable |
| `service_prices` | one row per service × audience (× optional location). **No row = not offered.**<br>- `price_cents` NULL = "auf Anfrage".<br>- `price_is_from` = "ab".<br>- optional `price_kurz/mittel/lang_cents`.<br>- `duration_min`.<br>- `currency` (EUR) | 22 rows. 9 Damen services by hair length. Durations NULL (unknown) |
| `service_price_history` | **immutable** price versions, written by trigger on every insert, update or delete | 22 open versions |
| `employee_services` | employee ↔ service, optional duration override | none (no employees in catalogue.ts) |

### 17.2 Rules and integrity
- **Money:** integer cents, 0–100 000 (≤ 1 000 €). No floating-point or money columns anywhere
  (test S10).
- **Length pricing:** optional. When used, the main price must equal the lowest length price
  (same rule as `catalogue.ts`). A single length can be "not offered" (NULL).
- **Duration:** 5–480 min or NULL.
- **Uniqueness:**
  - one price per service, audience and location (`unique nulls not distinct`);
  - one active service per name;
  - one assignment per employee and service.
- **Archive instead of delete:** no DELETE grant on `services`. Archiving stamps `archived_at`
  and forces the service invisible and not bookable (constraint + trigger). Restoring is
  possible. Archived services cannot be assigned and return no price.
- **History:**
  - every price-relevant change closes the open version (`valid_to`) and opens a new one with
    `changed_by`;
  - versions can only be closed once and never changed or deleted, not even by the owner (guard
    trigger, TRUNCATE blocked);
  - the services table has `ON DELETE RESTRICT` towards the history.
- **Future bookings:** `private.current_service_price(service, audience, location, length)`
  returns price, "ab" flag, duration, currency and the **history version id**. Appointments
  (Step 6) store that id as an immutable snapshot.
- **Future location prices:** a row with `location_id` overrides the all-locations row. Already
  supported and tested.
- **Promotions (prepared, not built):** planned as `service_promotions(service_price_id, price_cents,
  starts_at, ends_at)` read by the same lookup function. No schema change to existing tables
  needed.

### 17.3 Access
- **Public:**
  - visible categories;
  - services that are **active and visible**;
  - their prices.
  Inactive, hidden and archived services and their prices are filtered out (tested via SQL and
  the live API).
- **Hidden from the public:** history, assignments, `source`, `updated_by`, `archived_at`.
- **Catalogue writes:** `website.manage` + MFA.
- **Assignments:** `employees.manage` + MFA. Staff see only their own assignments.
  - The table holds ids only. **No employee data is exposed through it.**
  - Later the public team page will read assignments only through public team profiles.
- **Price history:** readable with `website.manage` or `reports.view`.
- **`service_role`:** still no privileges (403 on every catalogue table).
- **Audit:** every change to categories, services, prices and assignments, with old → new
  values.

### 17.4 Execution record
| # | Action | Result |
| --- | --- | --- |
| 1 | Compatibility with Steps 1–2 | no name clashes. Dependencies present. Additive only |
| 2 | No real data | 0 users, profiles, employees. 1 audit row = the Step-2 migration entry |
| 3 | Dry run | 1 pending |
| 4 | Trial run with forced rollback | 74 statements OK, nothing left behind |
| 5 | `db push` | applied; history 120000 / 130000 / 140000 |
| 6 | Step-3 suite | **80/80** (after correcting test S5, see below) |
| 7 | Regression | **0002: 87/87, 0001: 66/66** |
| 8 | Live comparison with `catalogue.ts` | **identical**: 3 categories, 19 services, 22 prices (every field) |
| 9 | Residue | no test data. Catalogue unchanged. 22 open versions, 0 closed. pgTAP removed |
| 10 | Live REST API | anon reads services, prices and categories (200). `source`, `updated_by`, history and assignments: 401. Writes: 401. Secret key: 403 |
| 11 | lint, typecheck, build | green |

Fixes during Step 3:
- **Migration (before applying):** the price lookup returned NULL for services without length
  pricing when a length was passed. Fixed: the main price is returned (test F8).
- **Test S5 (after the first run):** it listed `source` as internal for *all* tables and flagged
  `public_holidays.source` (statutory/manual). That column was approved as public in Step 2 and
  contains no personal data. The test now checks `source` specifically on `services`, where it is
  internal (and correctly not readable). No grant was changed.
- **Suite 0002:** S3/S9 are scoped to the Step-1+2 tables. The cumulative allow-list lives in
  0003.

### 17.5 Proposed Step 4 — Authentication wiring & account lifecycle (first app code)
- `src/proxy.ts`: `@supabase/ssr` session refresh **in addition to** the unchanged demo gate.
  `/admin` and `/staff` redirect to `/anmelden` when signed out (convenience; RLS stays the
  boundary).
- New routes in dashboard style (existing routes unchanged): `/anmelden`,
  `/anmelden/passwort`, `/auth/confirm`, and the MFA enrolment and challenge screen.
- `src/features/auth/`: `getSession`, `requireRole`, `requirePermission` (reads `role_permissions`
  and overrides via `has_permission`), `requireMfa` for admin routes.
- Invitation flow (admin "Mitarbeiter hinzufügen"): the invitation row is written with the
  admin's session, then the e-mail goes out via the Auth Admin API (the only secret-key use).
- Deactivation: profile flag + Auth ban + session revocation.
- Supabase Auth config checklist: minimum password length, leaked-password check, TOTP on,
  session timeouts.
- **End-to-end test with one temporary test account** (invite → password → MFA → access →
  deactivation), deleted afterwards and verified. This needs your explicit approval because it
  creates a real (temporary) auth user.
- Dashboards keep showing demo data until their data steps; the preview gate is removed only
  after all routes are protected.

> Implemented in §18.

---

## 18. Step 4 — Authentication, authorization, account lifecycle (APPLIED 2026-12-04)

### 18.1 Files
| Area | Files |
| --- | --- |
| Database | `supabase/migrations/20261204150000_auth.sql`, `supabase/tests/0004_auth.test.sql` (46), `supabase/rollback/20261204150000_auth.down.sql` |
| Session plumbing | `src/lib/supabase/{cookies,proxy,route}.ts`, `src/lib/supabase/server.ts` (cookie options), `src/proxy.ts` (calls the session refresh outside demo mode; demo gate unchanged) |
| Auth core | `src/features/auth/{config,session,guards,redirect,http,rate-limit,password}.ts` |
| Routes | `/anmelden` (login), `/anmelden/login` (POST), `/anmelden/vergessen` (+ `/senden`), `/anmelden/passwort` (+ `/speichern`), `/anmelden/mfa` (+ `/einrichten`, `/pruefen`), `/auth/confirm`, `/abmelden`, `/api/konten/[aktion]` |
| UI | `src/app/anmelden/layout.tsx`, `src/components/auth/{ui,MfaPanel}.tsx`, `src/components/dashboard/DashboardLoading.tsx`. The Shell shows the real account + "Abmelden" when signed in. Admin/staff layouts guard inside `<Suspense>` |
| Tests/tools | `supabase/scripts/e2e-auth.mjs` (103 checks), `supabase/scripts/test-clock.mjs` (test-only clock), `supabase/bootstrap/first-super-admin.md` |

### 18.2 Authentication
- **Session:** `@supabase/ssr` cookies. HttpOnly (page scripts cannot read tokens), SameSite=Lax,
  Secure in production.
  - `src/proxy.ts` refreshes the session **only** on auth and dashboard paths. Public pages are
    untouched.
  - Auth responses send `Cache-Control: private, no-store` and `X-Robots-Tag: noindex`.
- **Pages:** sign-in, logout, password reset and password setup are plain HTML forms posting to
  Route Handlers. They work without JavaScript, which is robust on mobile. Only the MFA
  enrolment (QR code) uses JavaScript.
- **Invitation acceptance:** `/auth/confirm?token_hash=…&type=invite|recovery` verifies the
  one-time token server-side. Single use. Expired, used or manipulated links get a generic
  message.
- **MFA:** TOTP via Supabase Auth.
  - Enrolment shows QR code, a manual key and an `otpauth://` link for phones.
  - A backup factor can only be added from an aal2 session.
  - Verification upgrades the session to aal2.
- **Passwords:** never stored or logged by the app.
  - Minimum 10, maximum 72 characters.
  - Must not contain the e-mail name; at least 5 distinct characters.
  - Hashing happens in Supabase Auth.
- **Generic errors:** unknown e-mail, wrong password, banned or deactivated account all produce
  "E-Mail-Adresse oder Passwort ist nicht korrekt." The password reset always answers neutrally.
- **Rate limits** (Postgres, HMAC keys, fail closed):

  | Action | Limit |
  | --- | --- |
  | Login | 30 per 15 min per IP, 10 per 15 min per e-mail |
  | Password reset | 10 per hour per IP, 3 per hour per e-mail |
  | Invitation link | 20 per 15 min per IP |
  | MFA verification | 8 per 15 min per user |
  | MFA enrolment | 10 per hour per user |
  | Password setting | 10 per hour per user |
  | Account actions | 60 per hour per admin |

- **Open redirects:** `safeNext()` accepts only same-site paths under `/admin`, `/staff`,
  `/anmelden/passwort` or `/anmelden/mfa`, and only if the account may open them. This
  prevents loops such as staff → /admin.
- **CSRF:** SameSite=Lax cookies + Origin check on every POST handler.
- **Redirect loops:** `/anmelden` redirects only accounts **with** access. Signed-in accounts
  without access see "kein Zugang" + Abmelden.

### 18.3 Authorization
- **Data access layer:**
  - `getAuthContext()` (pages/layouts) and `loadAuthContext()` (route handlers) verify the JWT
    with `getClaims()` and load `public.my_access()` from Postgres **on every request**.
  - `connection()` keeps auth decisions out of prerendering and runtime prefetch.
- **Pages:** `requireArea("admin" | "staff")` covers no session, no or deactivated profile, MFA
  missing and wrong area.
- **Route handlers:** `requireApi` / `requirePermission` / `requireMfa`. Permissions come from
  the database (role defaults + overrides, MFA-aware). The UI and proxy are never the boundary.
- **MFA is mandatory** for admin and super_admin, and for anyone holding a sensitive per-user
  grant (`my_access.mfa_required`). This is enforced in Postgres (Step 1) and in the app.
- **Escalation:** role changes are possible only through the Step-1 guards (super admin, never
  your own role). The API cannot touch admin accounts without super-admin rights.

### 18.4 Account lifecycle (`/api/konten/[aktion]`, JSON POST)
| Action | Checks | Database part (acting user's session) | Auth Admin API (secret key, afterwards) | Failure handling |
| --- | --- | --- | --- | --- |
| `einladen` | `employees.manage` + MFA. Admin roles also need `roles.manage` | employee (optional) + invitation row (unique open invitation per e-mail; expired ones auto-revoked) | `inviteUserByEmail` (in the E2E test: `generateLink`, test-only) | invitation revoked + `invite_failed` audited. Profile not linked → auth user deleted again |
| `sperren` / `entsperren` | `employees.manage` + MFA, not yourself | `profiles.is_active` (guards: admins cannot touch admins, last super admin protected) → **trigger deletes all sessions/refresh tokens** | ban (`876000h`) / unban | DB block is already effective. A ban error → warning + `ban_failed` audited |
| `mfa-zuruecksetzen` | `roles.manage` + MFA, not yourself | `admin_revoke_sessions()` re-checks `roles.manage` + MFA in Postgres | delete all factors | audited `mfa_reset` |
| `einladung-zurueckziehen` | `employees.manage` + MFA (admin targets: `roles.manage`) | profile lookup | delete the auth user, only if never signed in or confirmed | accepted invitation → 409 (suspend instead) |

- Every action is audited: table triggers + `audit_account_event`.
- **Access tokens issued before a suspension** stay cryptographically valid until they expire
  (Supabase default 1 h). They **return no data**: every app request and every RLS policy
  re-checks `profiles.is_active`. Refresh tokens are deleted immediately, so no renewal is
  possible. Optional hardening: reduce the JWT expiry in the dashboard.
- Logout (scope "local") revokes that session's refresh token. The access token of that browser
  stays valid until expiry (standard JWT behaviour), but the cookie is deleted.
- **Not yet wired into the dashboard UI.** The existing "Mitarbeiter hinzufügen" / "Zugang"
  cards still operate on demo employees. They are connected to these endpoints in the
  employee-data step, when real employees replace the demo data.

### 18.5 Database (migration 20261204150000_auth)
- `public.my_access()` (authenticated): role, employee, aal, `mfa_required`, effective
  permissions.
- `public.auth_rate_limit_hit()` (**service_role only**: the one database function the secret
  key may execute; no table grants anywhere). Table `private.auth_rate_limits` stores HMAC hashes
  only.
- Trigger `profiles_revoke_sessions`: deactivation deletes `auth.sessions` (refresh tokens
  cascade).
- `public.admin_revoke_sessions()` (roles.manage + MFA, not self, audited).
- `public.audit_account_event()`:
  - action allow-list;
  - self events only about yourself;
  - admin events need permission + MFA.
- `private.guard_profiles` gains an **owner-only maintenance switch**: transaction-local GUC
  `app.maintenance_allow_last_super_admin`, ignored for API roles, audited. It is needed so
  bootstrap/test accounts can be removed from the SQL console. API users can never remove the
  last super admin.

### 18.6 Supabase dashboard settings needed before real invitations (owner/developer)
1. Sign-up disabled. ✅ Done.
2. **Custom SMTP (Resend).** The built-in mailer only delivers to organisation members and is
   heavily rate limited.
3. **E-mail templates:**
   - Invite: `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite`
   - Reset: `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery`
   - German texts, for example:
     - Subject: "Ihr Zugang zu Perfectly Hair" / "Passwort zurücksetzen";
     - Body: "Sie wurden eingeladen … Link ist 24 Stunden gültig".
4. **URL configuration:** Site URL = production domain. Redirect URLs = domain +
   `http://localhost:3000`.
5. **Auth security:**
   - MFA TOTP on;
   - minimum password length 10;
   - leaked-password protection (if the plan allows);
   - "Secure password change" on;
   - optional: JWT expiry 15–30 min.
6. Environment variables: none new. `AUTH_TEST_LINK_DELIVERY` and `E2E_TEST_CLOCK` must
   **never** be set outside the local test.

### 18.7 Testing and the test clock
**Why a test clock:** the development PC's Windows clock is controlled by a VPN.
- Measured: once +2 h 59 min, later +7 s.
- Because of this, local processes treated freshly issued 1-hour tokens as expired.
- The Windows clock must not be changed.

**`supabase/scripts/test-clock.mjs`** (loaded only with `node --import`, only in the test
processes):
- server time from Supabase over HTTPS (TLS verified);
- latency-bounded interval intersection (RTT > 1.5 s rejected, uncertainty must be ≤ 1.5 s;
  measured ±121–227 ms);
- anchored to the **monotonic** `process.hrtime`, so Windows clock jumps do not affect it;
- `Date` replaced only in those processes;
- re-verification every 30 s and before every test section; drift > 2 s → abort + clean-up;
- inherited by child processes (`NODE_OPTIONS`) and worker threads (`execArgv` + Worker hook);
  marker files prove coverage;
- refuses to load without `E2E_TEST_CLOCK=1`, on Vercel, or for a non-localhost site URL;
- not part of any build (verified by scanning `.next`: 0 hits).

| Test set | Clock used | Result |
| --- | --- | --- |
| pgTAP 0001–0004 (279 tests), before the accounts **and** again after their removal | Postgres server clock (local clock not involved) | 66 + 87 + 80 + 46 = **279/279** both times |
| REST checks inside the E2E (tokens validated by Supabase) | Supabase server clock | part of the 103 |
| E2E app + script (103 checks) | **corrected test clock** in the local test processes | **103/103** |
| `safeNext` unit checks (part of the 103) | no clock involved | 9/9 |

**E2E coverage:**
- bootstrap of a super admin (test account);
- invitation acceptance, single-use links, password rules, MFA enrolment;
- wrong codes rejected, aal2 upgrade;
- staff/admin/super-admin access per area;
- real REST requests with each user's own JWT (own row only, no escalation, no history, no
  forged audit events);
- CSRF (no Origin / foreign Origin);
- duplicate invitations;
- an admin cannot invite admins, suspend the super admin, suspend themselves or reset MFA;
- generic errors (no enumeration), open-redirect attempts, rate limit;
- logout revokes the refresh token;
- suspension:
  - old access token reads nothing;
  - refresh fails;
  - dashboard closed;
  - no redirect loop;
  - sign-in refused;
  - reactivation works;
- MFA reset revokes sessions and forces re-enrolment;
- invitation withdrawal;
- **expired token rejected** (probe server with the test clock +2 h, unusable refresh token);
- forged `aal2` and `service_role` claims rejected by PostgREST;
- tampered cookie rejected by the app;
- unauthenticated API → 401;
- no render errors in the server log;
- clean-up verified (0 users, identities, sessions, refresh tokens, factors, profiles,
  employees, invitations, overrides, rate-limit rows).

**Expected test-related records that remain (immutable / Supabase-managed):**
- `audit.log` entries of the two E2E runs. Actors and targets are deleted test UUIDs; e-mail
  and phone values are redacted. Totals over both runs:

  | Action | Count |
  | --- | --- |
  | insert | 27 |
  | update | 26 |
  | delete | 16 |
  | invite_sent | 6 |
  | password_set | 6 |
  | mfa_enrolled | 4 |
  | account_suspended | 2 |
  | account_reactivated | 2 |
  | mfa_reset | 2 |
  | sessions_revoked | 2 |
  | invite_withdrawn | 2 |

- 5 audit rows from the first, aborted run (clock problem).
- Supabase's own `auth.audit_log_entries` for the `e2e-…@example.com` test addresses
  (Supabase-managed log, left untouched).

**Fix found by the E2E run:** without `connection()`, Next.js logged "unstable value
`Date.now()` while prerendering" for signed-in requests (supabase-js checks the token expiry
during render; Cache Components + partialPrefetching). This had nothing to do with the test
clock. Fixed in `getAuthContext`. The E2E now fails on any such server error.

### 18.8 Remaining limitations
| # | Limitation | Mitigation |
| --- | --- | --- |
| L1 | Mobile and desktop **visual** checks were not automated: no browser automation available, and installing Playwright was blocked | server-side checks with a mobile user agent passed (viewport meta, forms, redirects, cookies). **Manual check on a real phone needed** (checklist in the report) |
| L2 | Access tokens stay valid until expiry after logout or suspension | no data access after suspension (tested). Optional shorter JWT expiry |
| L3 | Real e-mail delivery not tested (no SMTP yet). The E2E uses the test-only link delivery | before go-live: Resend + templates (§18.6), then one manual invitation to a controlled address |
| L4 | The account UI in the dashboards still uses demo data | wired in the employee-data step |
| L5 | Rate-limit keys use the forwarded client IP. Behind Vercel this is the visitor IP; locally all requests count as one IP | per-e-mail and per-user limits apply in addition |
| L6 | The dev machine holds the production DB URL and secret key | before real data: separate dev/test DB, rotate both (§15.3) |
| L7 | Earlier risks R1–R11 (§15.1) remain, especially owner/BYPASSRLS | unchanged |

### 18.9 Proposed Step 5 — Employees, schedules, absences
- Tables: `employee_public_profiles`, `employee_notes`, `work_schedules` +
  `work_schedule_days` (versioned), `schedule_overrides`, `leave_requests` (urlaub / krank /
  sonstiges …, no diagnosis), `leave_entitlements`.
- RLS: staff see their own; admins with permission + MFA see all; sick-leave details only with
  `leave.manage`.
- Server-side working-day calculation (holidays and closures from Step 2).
- Wire the existing admin cards "Mitarbeiter hinzufügen" / "Zugang & Status" to
  `/api/konten/*`.
- Replace the employee, schedule and leave demo data in `repository.ts` (signatures unchanged).

> Implemented in §19. Difference from this proposal: connected pages read through a new
> `src/features/staff/repository.ts`; the demo repository stays for preview/demo mode and the
> not-yet-connected boards.

---

## 19. Step 5 — Employees, work schedules, leave & absences (APPLIED 2026-12-04)

### 19.1 Files
| Area | Files |
| --- | --- |
| Database | `supabase/migrations/20261204160000_staff.sql`, `…161000_staff_maintenance.sql`, `supabase/tests/0005_staff.test.sql` (82), rollbacks for both |
| Data access | `src/features/staff/{types,repository,time}.ts` (user session only, RLS decides visibility) |
| API | `src/app/api/personal/[aktion]/route.ts` (16 actions: employee create/edit/status/termination/archive, services, schedule versions and exceptions, entitlement, adjustment, note, record absence, decide, cancel, request) |
| UI | `src/components/dashboard/personal/{useApi,CreateEmployee,EmployeeRecord,LeaveAdmin,MyLeaveLive}.tsx` |
| Pages | `/admin/employees`, `/admin/employees/[id]`, `/admin/leave`, `/staff/schedule`, `/staff/leave`. With Supabase Auth active: real data. Otherwise (local preview, client demo): the previous demo views, unchanged |

### 19.2 Data model (extends `employees` from Step 1, no second employee table)
| Table | Purpose |
| --- | --- |
| `employees` (+ columns) | `employment_status` (active / suspended = ruhend / terminated), `termination_reason`, `archived_at/by`. `employment_type` now a FK to `employment_types` (configurable; seed = the Step-1 values). `is_active` is derived (not terminated, not archived) |
| `employment_types` | Vollzeit, Teilzeit, Minijob, Ausbildung, Aushilfe + own types |
| `employment_history` | **immutable** log of changes to type, status, dates, contract hours, vacation days, position, home location (written by trigger) |
| `employee_locations` | multiple locations per employee. The home location is always included and cannot be removed |
| `employee_notes` | internal admin notes (never visible to the employee) |
| `employee_public_profiles` | website team profile, separate from HR data. **Hidden by default, publishing requires documented consent.** anon sees no employee id |
| `employee_compensation` | prepared for payroll: versioned hourly or monthly model, no overlaps. Nothing calculated |
| `employee_documents` + buckets `hr-documents`, `employee-photos` | **private** storage. Managers (+MFA) read/write. The employee reads only documents explicitly shared with them |
| `work_schedules` + `work_schedule_shifts` | versioned weekly plans (`valid_from/to`, no overlapping versions), several shifts per day, break per shift, location per shift |
| `schedule_exceptions` + `…_shifts` | day off or deviating shifts on one date |
| `absence_types` | Urlaub (deducts), Krankheit (no approval, **no notes/diagnosis**), Sonstige + configurable types |
| `leave_entitlements` | per employee **and year**: base days, carry-over, carry-over expiry. **No hardcoded statutory value** |
| `leave_adjustments` | manual +/- with mandatory reason (audited) |
| `leave_requests` | type, period, full / morning / afternoon, server-calculated days, status beantragt / genehmigt / abgelehnt / storniert, decision note. No overlaps (exclusion constraint) |

### 19.3 Rules (database)
- **Working days** = days with planned shifts (exception > valid version) that are not a salon
  closure or public holiday of the home location (unconfirmed holiday closing counts as closed,
  as in Step 2).
  - Half day = 0.5.
  - No schedule → no calculation (refused, no guessing).
  - 0 working days → refused.
- **Vacation checks:**
  - needs an entitlement for that year;
  - must not exceed the remaining balance (approved + pending counted);
  - one calendar year per request;
  - not in the past.
  The balance is re-checked at approval.
- **Sick leave:**
  - reported or recorded without any free text;
  - `certificate_received` flag only;
  - approved immediately (no approval workflow);
  - visible only to the person and `leave.manage`.
- **Workflow:**
  - employees request and cancel their own **pending** requests;
  - admins (`leave.manage` + MFA) approve, reject (reason required), cancel or record;
  - nobody decides their own request.
- **Schedules:**
  - written only through `set_work_schedule` (new version closes the previous one the day before;
    same start date = audited correction; a version before a later one is refused);
  - no overlapping shifts; break shorter than the shift.
- **Termination:**
  - requires an end date;
  - automatically deactivates the login (→ sessions revoked, Step 4); the API also bans sign-in;
  - archive only after termination; no deletion through the API.
- **Owner maintenance:** `app.maintenance_cleanup` (SQL console only, transaction-local) allows
  deleting history rows, needed for test clean-up and a future approved GDPR erasure. API users
  never.

### 19.4 Access
| Data | Employee (own) | Admin (+MFA) | Public |
| --- | --- | --- | --- |
| Employee record, history, locations, schedules | read | read/write (`employees.view` / `.manage`) | – |
| Internal notes | – | read/write | – |
| Leave, balance | read, request, cancel pending | everything (`leave.manage`) | – |
| Compensation | read own (`payroll.view_own`) | `payroll.view` / `.manage` | – |
| Documents | only shared ones | everything | – |
| Team profile | read own | write | published only, without employee id |

`service_role`: still nothing. All changes audited; free-text fields (notes, reasons, document
titles, pay amounts) are redacted in `audit.log`.

### 19.5 Legal assumptions — require employer / legal confirmation ⚖
1. **Annual leave:** set per employee and year from the contract.
   - The statutory minimum (BUrlG: 24 working days on a 6-day week, pro rata) is **not** stored
     as a default.
   - Collective agreements (Friseurhandwerk) may apply. ⚖
2. **Carry-over expiry** (BUrlG § 7 (3), BAG/ECJ: expiry only after the employer has informed and
   asked the employee): a configurable date per year, no automatic forfeiture. ⚖
3. **Fractions of days** (BUrlG § 5 (2) rounding): half days are supported; rounding rules are
   not applied automatically. ⚖
4. **Sick leave:** no diagnosis stored. The eAU is retrieved by the payroll office; only "AU
   received" is recorded (EFZG). ⚖
5. **Self-recorded absences:** an admin can record their own absence (`record_absence`). This is
   needed for a single-admin salon but not two-person controlled (see D4). ⚖
6. **Retention of personnel files** after termination: data is archived, not deleted. Periods are
   set in the retention step. ⚖

### 19.6 Execution record
| # | Action | Result |
| --- | --- | --- |
| 1 | No real data | 0 users, 0 employees, 0 profiles, 0 buckets |
| 2 | Dry run + trial with forced rollback | 162 statements OK (incl. storage buckets and policies), nothing left behind |
| 3 | **Rollback rehearsal** (both down scripts executed, then rolled back) | first run found a bug: Supabase forbids SQL deletion of buckets → script fixed (buckets removed manually). Second run: 44 statements OK |
| 4 | `db push` | `20261204160000_staff`, `20261204161000_staff_maintenance` |
| 5 | pgTAP | **0005: 82/82**, regression **0001–0004: 279/279** (before and after the E2E run) → 361/361 |
| 6 | E2E (test clock) | **144/144** (103 previous + 41 new Step-5 checks); clean-up verified |
| 7 | lint, typecheck, normal build | green; test clock not in the build (0 files) |

**New E2E checks:**
- staff cannot create employees;
- unknown employment type gets a German message;
- schedule set; overlapping shifts refused;
- vacation without entitlement refused; entitlement set;
- request through the app; days calculated on the server (4);
- overlap and over-balance refused;
- staff cannot approve; super admin approves; staff cannot cancel an approved request;
- sick leave with diagnosis refused, without details OK;
- internal notes invisible to staff;
- own history, employee row and schedules only;
- no team profile published automatically;
- all five pages render with real data (staff pages with a mobile user agent); staff are kept
  out of the admin directory;
- private storage:
  - staff cannot upload;
  - unshared document unreadable;
  - the public cannot read;
  - readable once shared;
  - removed again;
- termination:
  - old token reads nothing;
  - refresh fails;
  - sign-in refused;
  - API deletion impossible;
  - archive works.

**Fixes during Step 5:**
- **Rollback script:** bucket deletion via SQL is not allowed (found by the rehearsal).
- **Entitlement save:** PostgREST upsert also updates the key columns, which intentionally have
  no UPDATE grant → explicit update-or-insert. **No grant was loosened.**
- **E2E clean-up:** cascading deletes of the immutable history → owner maintenance switch (new
  migration, tested).
- **Test clock:**
  - after a network outage it exited the main process without clean-up (3 test accounts
    remained; removed immediately and verified);
  - now: flag + clean-up in the main process, three failed rounds before "not verifiable", one
    retry per check and at server start;
  - real drift still aborts immediately.
- **Old suites 0003/0004:** cumulative grant lists scoped to their own steps (a broken `$$`
  quote from my edit was found by the stricter runner and fixed). The runner now deletes old
  results before each run.

### 19.7 Open / not yet built in this step
| # | Item | State |
| --- | --- | --- |
| O1 | **Per-user permission UI** ("Berechtigungen verwalten") | DB + RLS ready since Step 1. The Settings page "Benutzer & Rollen" is still demo. **Next step candidate** |
| O2 | Upload UI for documents and profile photos | buckets, policies, metadata table ready; tested via the Storage API |
| O3 | Editing UI for team profiles, multi-location assignment, location per shift | tables ready. UI uses the home location |
| O4 | Configuration UI for employment and absence types | tables + RLS ready |
| O5 | Warnings when shifts fall outside opening hours | closures and holidays are shown in the staff schedule; no warning in the editor yet |
| O6 | Still demo data: overview tiles, appointments, attendance, payroll, reports, staff overview, compensation page | their own steps (6–9) |
| O7 | Step-4 production checks still open: real e-mail delivery, browser test on real phones, auth test with an unmodified clock (e.g. CI), first super admin | unchanged |

### 19.8 Proposed Step 6 — Customers & appointments
- `customers` (+ notes, consent, anonymisation), `appointments` with price snapshot
  (`service_price_history` id), employee assignment against schedule, leave and overlap
  (exclusion constraint), request → confirm workflow, walk-in rule, events/history.
- Callback form → `callback_requests` server-side (Turnstile, rate limit, `check_request`) is
  Step 7.
- Optional before that (small step): per-user permission UI (O1) and the document upload UI (O2).

> Implemented in §20. O1/O2 and the other open interfaces moved to `docs/BACKLOG.md` (owner
> decision 2026-12-04: final dashboard integration phase).

---

## 20. Step 6 — Customers & appointment booking (APPLIED 2026-12-04)

### 20.1 Files
| Area | Files |
| --- | --- |
| Database | migrations `20261204170000_appointments`, `…171000_appointments_fix`, `…172000_appointments_fix2`, `…173000_appointments_fix3`, `…174000_employee_services_guard_fix`; test `0006_appointments.test.sql` (68); rollback for each |
| Data access | `src/features/appointments/{repository,dates}.ts` |
| API | `/api/anfrage` (public, Turnstile), `/api/termine/[aktion]` (admin/staff: create, confirm, reject, cancel, complete, no-show, reschedule, assign, note, conflicts; customers: search, create, edit, note, marketing withdrawal, merge, anonymise) |
| UI | `src/components/dashboard/appointments/{shared,AppointmentsLive,CustomersLive,StaffAppointmentsLive}.tsx`; public form `src/components/forms/CallbackForm.tsx` (first + last name, optional marketing opt-in, honeypot, Turnstile, real submission) |
| Pages | `/admin/appointments`, `/admin/customers`, `/staff/appointments` (real data with Supabase Auth; previous demo views otherwise); public request form on `/termin` |

### 20.2 Data model
| Table | Purpose |
| --- | --- |
| `customers` | first and last name, phone (display + normalised E.164), optional e-mail, area, source, **legal basis + privacy-notice version + timestamp**, **optional** marketing consent (timestamp + source; withdrawal timestamp), `merged_into`, `anonymized_at`. No account, no date of birth, no health data |
| `customer_notes` | internal notes (`customers.notes`) |
| `appointments` | location, customer + **name/phone snapshot** (what staff may see), area, employee, status (requested / confirmed / rejected / cancelled / completed / no_show), source, wish date/time/alternative, planned or confirmed `starts_at/ends_at`, generated `slot`, customer message, internal note, decision reason, reference code |
| `appointment_services` | several services per appointment with **immutable snapshots**: name, price, "ab" flag, duration, currency and the **price-history version id** (Step 3). Durations NULL when unknown |
| `appointment_events` | immutable history (who, when, action, old/new employee and time, note) |
| `notification_events` | prepared events: request, confirmation, rejection, rescheduling, cancellation, assignment. Recipients: admins, employee or customer. **No contact data, nothing is sent** (Step 10 consumes them) |
| `booking_settings` (+2) | `staff_may_decide_own` (on, matches `appointments.decide_own` and the existing settings toggle), `staff_may_cancel_own` (off) |

### 20.3 Availability and rules (database)
- **Overlaps:** confirmed appointments of one employee can never overlap. An exclusion
  constraint on `(employee_id, slot) where status = 'confirmed'` holds under concurrency (tested
  with two parallel requests: exactly one wins). **Requests never block.**
- **`private.appointment_issues`** checks:
  - walk-in rule (no override; walk-ins only today);
  - past;
  - salon opening intervals including closures and holidays;
  - employee active, assigned to the location, qualified for every service, inside a shift of
    that location, not on approved leave;
  - no overlap.
  Everything is local salon time, DST-correct.
- **Breaks:** shift breaks are stored as minutes without a position, so appointments are not
  checked against break times. Split shifts (two intervals) are respected.
- **Confirmation** needs an employee, a time and a valid duration (5–480 min): from the
  admin, or from the catalogue once durations are maintained there. **No duration is ever
  invented.**
- **Transitions** are enforced in `appointment_action`:
  - requested → confirmed / rejected (reason) / cancelled (reason);
  - confirmed → cancelled (reason) / completed / no_show (both only after the start);
  - rescheduling keeps the id and writes the history;
  - terminal states are immutable (trigger).
- **Staff** may act only on their own appointments:
  - confirm or reject requests only if `staff_may_decide_own` and the permission allow it;
  - cancel only if `staff_may_cancel_own`;
  - never reschedule, reassign or create.

### 20.4 Public requests
- Form: area, service, wish date and time (+ alternative), first and last name, phone, optional
  e-mail and message, privacy notice (required), marketing opt-in (**optional, unchecked**).
- Server (`/api/anfrage`), in this order:
  1. same origin;
  2. honeypot;
  3. rate limit (5 per hour per IP, 3 per hour per phone);
  4. **Cloudflare Turnstile**;
  5. the RPC `submit_appointment_request` (secret key only, no table rights). It re-checks every
     booking rule with server time (Step 2 `check_request`: booking switch, mode, area, 90-day
     window, closed days, walk-in rule, 30-min closing buffer) plus whether the service is
     offered, handles duplicate submissions (same phone, day and area within 24 h → same
     reference) and finds or creates the customer. Nothing is merged automatically.
- Answer: "Anfrage eingegangen … **Das ist noch keine Terminbestätigung.**"
- **Disabled until Turnstile is configured:** without `NEXT_PUBLIC_TURNSTILE_SITE_KEY` the form
  stays in its previous "not sent" state. Without `TURNSTILE_SECRET_KEY` the endpoint answers
  503. Online booking (choosing a free slot) stays off (`online_booking_active = false`, Step 2).
- **Setup (owner, free):**
  1. Cloudflare dashboard → Turnstile → add the site (production domain + `localhost`), mode
     "Managed".
  2. Vercel env: `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (public) and `TURNSTILE_SECRET_KEY` (secret,
     Production only).
  3. Redeploy.
  4. Update /datenschutz: Turnstile, request data, legal basis Art. 6 (1) b.
- **Server-side hostname validation (SR1, Step 12):** `verifyTurnstile` →
  `src/features/forms/turnstile-check.ts` accepts a token only if `siteverify` returns
  `success: true` **and** its `hostname` equals the host of `NEXT_PUBLIC_SITE_URL` or one of the
  exact hosts in the optional server-only `TURNSTILE_ALLOWED_HOSTNAMES` (comma-separated, e.g.
  `www.perfectly-hair.de`; malformed entries and wildcards are ignored). The expected hosts come
  only from configuration, never from the request. Fail closed: missing/invalid response, missing
  hostname, no configured host, network error or timeout (8 s) → refused. Cloudflare **test
  secrets** (`1x…`, `2x…`, `3x…`, which pass every token) are refused on every Vercel deployment
  (`VERCEL`/`VERCEL_ENV` set: production, preview, development) and whenever a configured host is
  public; they are accepted only locally with a localhost site URL. A Vercel preview using the real
  secret is refused as well, because its hostname is not the production host. Unit tests:
  `node --test src/features/forms/turnstile-check.test.mjs` (15).

### 20.5 Customers & GDPR
- Search over name, phone (also normalised) or e-mail, with pagination (`search_customers`,
  caller's RLS).
- Duplicate hints (same phone, e-mail or name). **Controlled merge** with a mandatory reason:
  appointments and notes move, the other profile is anonymised and keeps `merged_into`. Consent is
  never created by merging.
- **Anonymisation** (Art. 17):
  - refused while open or future appointments exist;
  - removes names, phone, e-mail and notes, and the snapshots on past appointments;
  - keeps service and price records for accounting;
  - audited with reason.
- Marketing withdrawal: one click, with timestamp.
- Retention: `customer_retention_candidates(months)` **reports** candidates only. Nothing is
  deleted automatically (D7).
- **Staff never read customer profiles.** They see name, phone and message of their own
  appointments only.

### 20.6 Review: owner-only deletion exceptions (requested)
| Switch | Where | Effect | Who can use it |
| --- | --- | --- | --- |
| `app.maintenance_allow_last_super_admin` | `guard_profiles` (Step 4) | allows removing/deactivating the last super admin | only a session that is **not** an API role (Supabase SQL console / migration owner), transaction-local |
| `app.maintenance_cleanup` | `employment_history` (Step 5a), `appointment_events` (Step 6) | allows **DELETE** (never UPDATE) of immutable history rows, e.g. through cascades | same |
| `app.audit_purge` | `audit.log`, `audit.access_log` (Step 1) | allows DELETE of audit rows | same; intended for the approved retention job only |

**Security assessment:**
- **API users can never use the switches.** `private.is_end_user()` is true for anon,
  authenticated and service_role, and PostgREST offers no way to set GUCs. The secret key cannot
  use them either.
- **The switches add no power the owner does not already have.** The `postgres` owner can drop
  triggers or tables anyway (R1). The switches turn that into an explicit, audited, minimal path
  instead of disabling triggers.
- **Every use stays traceable:**
  - deletions of profiles and employees are written to `audit.log` (`db_role = none`);
  - deleting history rows through the switch leaves the audit entries untouched.
- **Retention implications:**
  - Employment history and appointment events are personnel and accounting-relevant records
    (HGB/AO, ArbZG for attendance later).
  - The switches must only be used:
    - **(a)** for test or bootstrap data;
    - **(b)** by the approved retention job (Step 12) after the statutory period;
    - **(c)** for a documented GDPR erasure that has no conflicting retention duty.
  - The runbook requires a written reason and four-eyes confirmation for (b) and (c).
- **Mitigation already planned:** periodic export of `audit.log` to write-once storage (R2), and
  the separate dev database (§15.3), so the switches are never needed on production for tests.

### 20.7 Execution record
| # | Action | Result |
| --- | --- | --- |
| 1 | No real data | 0 users, employees, customers, appointments |
| 2 | Dry run + **trial incl. rollback rehearsal** (migration + down script in one forced-rollback run) | 99 statements OK |
| 3 | `db push` 170000 | applied |
| 4 | Suite 0006 found 3 bugs **before any real use** → follow-up migrations (applied migrations are never edited): `text[] ‖ 'CODE'` parsed as an array (171000); CASE text into an enum column (172000); unbounded `slot` for requests without time (173000) | fixed |
| 5 | E2E clean-up found a Step-3 bug: `guard_employee_services` blocked user deletion via FK `SET NULL` for inactive employees (174000 + regression test) | fixed |
| 6 | pgTAP | **0006: 68/68**; regression 0001–0005 **361/361** → 429/429 |
| 7 | E2E (test clock) | see §20.8 |
| 8 | lint, typecheck, build | green |

### 20.8 Open / limitations (also in BACKLOG)
| # | Item |
| --- | --- |
| L1 | Turnstile keys + Datenschutz text needed before the public form goes live (§20.4) |
| L2 | Breaks without a fixed position are not checked against appointment times |
| L3 | Service durations are unknown in the catalogue. Confirmations need the duration entered by the admin until durations are maintained (A10) |
| L4 | `/admin/callbacks` ("Terminanfragen" board) and the staff overview widgets are still demo. Requests appear in Termine → Anfragen. To be merged in the final dashboard phase |
| L5 | Admin overview tiles and reports still demo (statistics shown on the appointments page) |
| L6 | Notification events are prepared only; delivery (in-app/e-mail) is Step 10 |
| L7 | Single location in the UI (location filter not shown; data model supports several) |
| L8 | Previous production-readiness items (C1–C8) unchanged |

### 20.9 Proposed Step 7 — Job applications + public form hardening
- Careers application form → `job_applications` + private bucket `applications` (PDF only,
  magic-byte check, size limit), Turnstile + rate limit, retention date (report-only until
  approved), admin "Bewerbungen" board with real data, confidential notes, signed-URL access logged
  in `audit.access_log`.
- Merge the demo "Terminanfragen" board into the real request inbox (L4).

> L4 and L5 were resolved in Step 7 (§21.7). L2, L3 and L6–L8 remain open (BACKLOG).

---

## 21. Step 7 — Recruitment & job applications (APPLIED 2026-12-04)

### 21.1 Files
| Area | Files |
| --- | --- |
| Database | migrations `20261204180000_recruitment` + `20261204181000_recruitment_fix`, rollbacks, test `0007_recruitment.test.sql` (103) |
| Public | `/api/bewerbung` (multipart), `src/features/recruitment/{pdf,public,types}.ts`, `src/components/forms/ApplicationForm.tsx` (live mode), `src/components/sections/LiveForms.tsx`, shared `useTurnstile.ts` + `features/forms/turnstile.ts` |
| Admin | `/api/bewerbungen/[aktion]`, `/api/bewerbungen/lebenslauf` (download), `src/features/recruitment/repository.ts`, `src/components/dashboard/recruitment/ApplicationsLive.tsx`, page `/admin/applications` |
| Cleanup Step 6 | `/admin/callbacks` = real request inbox (`LiveAppointmentsPage`), `BookingSettingsCard`, live admin/staff overviews (`components/dashboard/overview/*`), real navigation badges + notification centre (`features/dashboard/live-overview.ts`); demo callback board and its mock data removed |
| Tooling | `build-remote-test.mjs`: `%` in labels escaped |

### 21.2 Data model
| Object | Purpose |
| --- | --- |
| `recruitment_settings` (1 row) | `unsolicited_enabled` (default on: the existing Karriere text invites unsolicited applications), `privacy_notice_version` (NULL = public form off), `retention_months` + approved at/by (NULL = not approved), `keep_on_file_months` (NULL = optional consent not offered) |
| `job_vacancies` | title, description, requirements, employment type (Step-5 types), location, status entwurf/veroeffentlicht/geschlossen/archiviert, public flag, publication date (set on publishing), optional deadline, order. **Nothing seeded.** Public = published + public + date reached + deadline not passed (salon time) |
| `job_applications` | snapshot of the vacancy title, name, e-mail, phone, employment preference, experience, message, status (neu, in_pruefung, gespraech, angenommen, abgelehnt, zurueckgezogen, archiviert), intake state, legal basis + privacy version + timestamp, optional consent + withdrawal, CV path/size/SHA-256/scan state, interview, decision time, link to the created employee, erasure request |
| `job_application_notes` / `job_application_events` | restricted notes; immutable history (removable only together with the application through the authorised erasure) |
| `private.cv_upload_slots` / `private.cv_access_grants` | single-use upload paths (15 min); personal 2-minute read/delete grants |
| `notification_events` (+`application_id`) | `application_received`, `application_status_changed` (recipients: admins with `applications.manage`; payload = reference/title/status only) |
| `booking_settings.privacy_notice_version` | privacy version for appointment requests (replaces the Step-6 constant) |

**Not collected:** date of birth, photo, nationality, marital status, health data, salary expectations.

### 21.3 Access
- **Staff:** no access at all — no applications, history, notes or notifications.
- **Admins and super admins:** need `applications.manage` (role default, can be revoked per user)
  **and** MFA. Converting to an employee additionally needs `employees.manage`.
- **Writes:**
  - applications only through RPCs: `application_action` (status, interview, consent withdrawal,
    CV release), `convert_application_to_employee`, `request_application_erasure`,
    `erase_application`, `application_intake_cleanup`;
  - vacancies, settings and notes column-wise under RLS;
  - status transitions enforced by trigger.
- **Secret key:** may execute exactly four functions (`auth_rate_limit_hit`,
  `submit_appointment_request`, `submit_job_application`, `finalize_job_application`) and has no
  table or storage use.
- **anon:** reads published vacancies, the form state and employment-type labels; executes only
  `private.cv_upload_allowed`. That function is evaluated by the storage policy; the private
  schema is not exposed by the API, and anon reads no private table.

### 21.4 CV handling (bucket `applications`)
1. **Server checks, the file is treated as untrusted:**
   - size ≤ 5 MB (body limit + file);
   - declared type `application/pdf`;
   - real signature `%PDF-` at offset 0 and `%%EOF`;
   - the extension is never used.
2. **Active content:** a heuristic looks for `/JavaScript`, `/JS`, `/Launch`, embedded files,
   RichMedia, XFA, `/Encrypt`, `/AA`, `/SubmitForm` and `/ImportData`. A file with any of these is
   stored in **quarantine**: it cannot be downloaded until an admin reviews it and releases it with
   a reason (audited).
3. **Upload path:**
   - `submit_job_application` (secret key, after Turnstile) reserves a random path
     `<application>/<random>.pdf`;
   - the server uploads with the **anonymous** key: the storage policy allows exactly this unused,
     unexpired path, insert only, no overwrite;
   - `finalize_job_application` verifies that the stored object exists with the expected size and
     type.
4. **No orphans:**
   - upload failed and no file stored → the record is deleted at once;
   - file stored but not finalised (server crash) → after 1 h the record counts as aborted, and
     "Abgebrochene Eingänge aufräumen" (admin) deletes the file through the Storage API with the
     admin's session and then the record. Orphan files without a record are found the same way.
5. **Download:** only through `/api/bewerbungen/lebenslauf`:
   - `application_cv_access` writes `audit.access_log` and issues a personal 2-minute grant;
   - the server fetches the file with the admin's session;
   - it is served as an attachment with `Content-Security-Policy: sandbox`, `nosniff` and
     `no-store`.
   A direct Storage API call without that logged grant returns nothing. There is no public URL.
6. **Remaining limitations:**
   - **no virus scan** (no free service configured). The heuristic does not see content hidden
     in compressed object streams. Prepared: a `cv_scan_status` field and the quarantine flow; a
     real scanner (e.g. ClamAV in a worker, or a paid API after approval) can set the status later;
   - admins should open CVs only in a PDF viewer, not in the browser.

### 21.5 Workflow
- **Transitions:**
  - neu → in_pruefung / gespraech / abgelehnt / zurueckgezogen;
  - in_pruefung ↔ gespraech;
  - in_pruefung / gespraech → angenommen / abgelehnt / zurueckgezogen;
  - angenommen → archiviert / zurueckgezogen (not after conversion);
  - abgelehnt / zurueckgezogen → archiviert.
- **Interview:** planning one moves the status to "Gespräch"; past dates are refused.
- **No automatic messages** to applicants: notification events are prepared only (Step 10).
- **Conversion to an employee:**
  - only accepted applicants, with an explicit confirmation checkbox, and only once (also blocked
    when an employee with the same e-mail exists);
  - transfers name, e-mail, phone, position, employment type and start date;
  - **no** notes, CV or history are transferred, and no login is created;
  - the invitation stays the existing workflow in the employee profile;
  - audited (`application_converted`).

### 21.6 Privacy & retention (assumptions to be confirmed ⚖)
- **Legal basis:** Art. 6 (1) b GDPR / § 26 BDSG (application procedure). After ECJ C-34/21 the
  employer should cite Art. 6 (1) b GDPR in the privacy notice.
- **Retention after rejection or withdrawal:** proposal 6 months. Reasoning: the AGG § 15 (4)
  claim period of 2 months plus the § 61b ArbGG filing period of 3 months, plus a buffer.
  - The period counts only as approved when the owner enters it (`retention_approved_at/by`).
  - Until then the report uses the proposal and labels it "nicht freigegeben".
- **Longer retention (talent pool):** only with a separate, optional, revocable consent
  (Art. 6 (1) a, Art. 7), offered only when `keep_on_file_months` is set. A withdrawal is recorded
  with a timestamp.
- **No automatic deletion:** `application_retention_candidates` is a report.
- **Erasure:** per application, with a reason. Order: the request (grant) → delete the file via the
  Storage API → delete the record (notes, history, notifications cascade). If the file still exists
  the record is kept. The audit trail keeps only the action and the reason; personal values are
  redacted in all audit rows of applications and notes.
- **Owner decisions** (HANDOVER):
  - privacy-notice version and text;
  - whether unsolicited applications are accepted;
  - the retention period;
  - whether the optional talent pool is offered, and for how long;
  - who besides the owner gets `applications.manage`.

### 21.7 Appointment cleanup (Step 6 open items)
| Item | Result |
| --- | --- |
| Old "Terminanfragen" board (L4) | `/admin/callbacks` now shows the real request inbox (same component and data as Termine, view "Anfragen"). The demo `CallbacksBoard`, its mock data and type were removed; in preview mode the page shows the demo appointments filtered to "Angefragt". Navigation unchanged |
| Overview tiles (L5) | Live admin overview: today's appointments, open requests, confirmed upcoming, new applications, absences. Live staff overview: own requests, today, next appointment, next shifts. Navigation badges and notification centre use real data. Attendance and revenue cards show "follows in Steps 8–9" instead of estimates |
| A15 | Settings card on Termine/Terminanfragen: privacy version + "staff may accept/decline own requests" + "staff may cancel own appointments" (`settings.manage` + MFA) |
| Privacy notice configuration | Appointment requests now need `booking_settings.privacy_notice_version` as well (the Step-6 constant was removed); the form stays inactive without it |
| Turnstile configuration | Unchanged: both keys required (C9) |
| Unknown service durations (L3) | Unchanged by design — no invented durations. Owner decision: durations per service and area (A17) |
| Breaks without position (L2) | Unchanged — needs an owner decision (fixed break times or "flexible"); A16 |
| GDPR erasure with open appointments | Kept as is: anonymisation is refused while open or future appointments exist; the admin cancels them first (with a reason), then anonymises. Alternative (automatic cancellation on erasure) needs an owner decision — documented, not built |

### 21.8 Execution record
| # | Action | Result |
| --- | --- | --- |
| 1 | No real data | 0 users, employees, customers, appointments, applications, vacancies, CV files |
| 2 | Dry run + rollback rehearsal in one forced-rollback transaction | all statements OK, rolled back |
| 3 | **New: tests before the push** — migration + every suite 0001–0007 in forced-rollback trials | 530/530 before anything was applied (cumulative grant lists of 0001–0006 scoped to Step 7) |
| 4 | `db push` 180000 | applied |
| 5 | pgTAP on the applied database | 530/530 |
| 6 | First E2E run found one bug: an admin could not **publish** a vacancy (BEFORE trigger `vacancy_defaults` ran with the caller's rights and called `private.salon_today()` → 42501). The pgTAP fixtures had published only as owner | fix migration 181000 (SECURITY DEFINER, pinned search_path) + regression tests V0b/V0c; proven: without the fix V0b fails. Trial of all suites with the fix before the push |
| 7 | `db push` 181000; pgTAP on the applied database | **532/532** (0007: 103) |
| 8 | E2E: test-side clean-up of CV files | First version marked complete applications as "aborted" and called the intake clean-up → refused (42501) by the immutable-history guard, one test PDF stayed in storage. Fixed in the test: remaining applications are removed through the regular erasure (file → record), orphans through the intake clean-up, both with the admin session. The preflight now tolerates orphaned CV files of interrupted runs and the run removes them through the authorised path (no SQL deletes in storage, no secret key). Expired access grants are removed in the clean-up |
| 9 | E2E (test clock) | **223/223** (51 new: Step 7 + privacy gating of appointment requests; previously 172); clean-up verified: 0 users, employees, customers, appointments, applications, vacancies, CV files, grants, upload slots; privacy versions and booking mode restored |
| 10 | lint, typecheck, build (normal, without preview) | green; no test-clock code in the build |

### 21.9 Open / limitations
| # | Item |
| --- | --- |
| M1 | No virus scanning of CVs (quarantine heuristic only); a scanner needs a decision (free self-hosted or paid service) |
| M2 | Turnstile keys + final Datenschutz text (applications and requests) needed before the forms go live (C9, C10) |
| M3 | No e-mails to applicants or the salon yet (Step 10). Status changes are internal only |
| M4 | Interview: one appointment per application (date, time, note); no calendar invitation |
| M5 | Retention periods and talent-pool duration are owner/legal decisions (not set) |
| M6 | Previous items L2, L3, L6–L8 and C1–C10 unchanged |

### 21.10 Proposed Step 8 — Attendance, working time and overtime
- `time_entries` with **server time only** (clock in/out, breaks), no offline clocking, one open
  entry per employee (DB constraint), device/IP hints for plausibility.
- Correction requests by staff, approval by admins with mandatory reason, immutable history,
  audit.
- Daily and weekly evaluation against the Step-5 schedules: target vs actual, breaks per ArbZG § 4
  (warnings, no automatic deduction without an owner decision), rest periods (§ 5) and max 10 h
  (§ 3) as warnings.
- Overtime/undertime accounts per month (no payout logic yet, Step 9), absences from Step 5
  counted as planned time according to the documented rule.
- Live time clock on the staff overview and `/staff/attendance`; admin attendance board with real
  data; exports prepared for payroll (Step 9).
- Retention of time records (MiLoG § 17: 2 years, ArbZG § 16 (2): 2 years) report-only.

---

## 22. Step 8 — Attendance, working time, overtime accounts (APPLIED 2026-12-04/05)

### 22.1 Files
| Area | Files |
| --- | --- |
| Database | migrations `20261204190000_attendance`, `20261204191000_actor_reference_fix`; rollbacks; test `0008_attendance.test.sql` (100); regression tests F1/F2 in 0007 |
| API | `/api/zeiterfassung/[aktion]` (stempeln, korrektur, zurueckziehen, entscheiden, monat-abschliessen, monat-oeffnen, buchung, einstellungen, profil), `/api/zeiterfassung/export` (CSV) |
| UI | `src/features/attendance/{types,repository}.ts`; `src/components/dashboard/attendance/{TimeClockLive,AttendanceAdminLive}.tsx`; pages `/staff/attendance`, `/admin/attendance`; live time clock on the staff overview; attendance card + badge on the admin overview/navigation |

### 22.2 Data model
| Table | Purpose |
| --- | --- |
| `attendance_sessions` | work sessions: employee, location, `started_at`/`ended_at` (server time, **never overwritten**), `corrected_started_at/ended_at`, `voided_at`, source (stempel/korrektur), generated effective range. Exclusion constraint: no overlapping effective sessions per employee; unique index: one open session per employee |
| `attendance_breaks` | several breaks per session, same model; must lie inside their session; no overlaps; one open break |
| `attendance_corrections` | kinds: change, add or remove a session or break. Proposed times, mandatory reason, status offen/genehmigt/abgelehnt/zurueckgezogen, decider, decision note (mandatory on rejection), previous values (`before_values`). Decided requests are immutable |
| `working_time_accounts` | monthly snapshot at closing: plan, actual, breaks, credits, adjustments, balance, carried-in, cumulative, approved overtime, warnings, closed at/by |
| `working_time_account_events` | immutable close/reopen history (with reason) |
| `working_time_adjustments` | immutable bookings with reason: `korrektur` (±), `freizeitausgleich` (negative, prepared), `ueberstunden_freigabe` (approval record only; compensation in Step 9) |
| `attendance_settings` | all compliance limits and credit rules (§22.6) |
| `employee_time_profiles` | special rule per employee: standard / jugendarbeitsschutz / individuell. Only the rule is stored, never a reason |
| `absence_types.credits_working_time` | which approved absences credit planned time (Urlaub, Krankheit: yes; Sonstige: not decided → no credit) |

**Not collected:** GPS, biometrics, device fingerprints, IP addresses per stamp.

### 22.3 Stamping
- Only through `attendance_clock` (kommen / pause_start / pause_ende / gehen). The timestamp is `clock_timestamp()` of the database; the request body cannot carry a time (E2E-verified).
- **Protection against double stamps:**
  - a per-employee advisory lock;
  - the database constraints (one open session or break, no overlap).
  Two parallel clock-ins or two parallel break starts → exactly one succeeds (E2E-verified).
- **Transitions:** clocking out during a break is refused. The break must be ended first; no automatic break changes.
- **Who may stamp:** only an active employment and an active account. Suspended, terminated or deactivated users are refused, also with an old token.
- **Location:** a location the employee is assigned to; else the location of today's first shift; else the home location.
- **No offline recording:** the buttons are disabled offline, and nothing is queued.
- **Display only:** the browser timer is aligned to the server time of the last response. Every figure comes from the server.

### 22.4 Corrections
- **Staff:** may request corrections for their own records only. They cannot approve them, cannot file for colleagues, and cannot correct into the future or into closed months.
- **Admins (`attendance.correct` + MFA):**
  - approve or reject requests (rejection needs a reason);
  - book a documented direct correction for others (`apply`).
- **No self-approval:** nobody decides or books their own record. A second authorised person must do it.
- **Originals stay:** an approval fills the `corrected_*` / `voided_*` columns or adds a row marked `korrektur`, and stores the previous values in the request.
- **Notifications:** `attendance_correction_requested` (to admins) and `attendance_correction_decided` (to the employee) are prepared. Nothing is sent.

### 22.5 Calculations (integer seconds)
- **Day assignment:** a session counts to the local Europe/Berlin day on which it **starts** (also across midnight). DST is handled because durations are differences of instants: the night of 25 Oct 2026, 01:30 CEST to 03:30 CET, = 3 h.
- **Per day:**
  - plan = planned shifts minus planned break (Step-5 schedule incl. exceptions);
  - gross = sum of the sessions;
  - break = breaks actually taken (all of them);
  - net = gross − break;
  - credit;
  - late arrival = first start after the shift start + tolerance;
  - early departure;
  - open session;
  - warnings.
- **Credits (configurable):**
  - public holiday on a planned day while the salon is closed (EFZG § 2): on;
  - salon closure: off until decided;
  - approved absences of a crediting type: full day = planned time, half day = half.
- **Month:**
  - balance = actual + credits + adjustments − plan;
  - cumulative = carried-in (last closed month) + balance;
  - "vergütungsrelevante Basis" = actual + credits (preparation for Step 9).
- **Kept separate:** plan, actual, credited and payable basis are always shown separately.
- **No deductions:** a negative balance is a time balance only. It is never a debt or a wage deduction.
- **Rounding:** stored and summed in seconds; the display rounds **down** to whole minutes. Rounding never works in favour of or against the employee in the stored values.

### 22.6 Working-time compliance (warnings only) ⚖
| Rule | Default | Source / note |
| --- | --- | --- |
| Daily limit | 480 min → warning "averaging required" | § 3 S. 1 ArbZG. 10 h are **not** treated as permitted per se |
| Maximum with averaging | 600 min → violation | § 3 S. 2 ArbZG |
| Averaging | 24 weeks; warning if net time / working days (Mon–Sat) > 8 h | § 3 S. 2 ArbZG. Days counted Mon–Sat incl. days off — assumption, to be confirmed |
| Breaks | > 6 h: 30 min, > 9 h: 45 min; only segments ≥ 15 min count | § 4 ArbZG. Shorter breaks are deducted as taken but do not count as statutory breaks |
| Without break | > 6 h continuous | § 4 S. 3 ArbZG (gaps between sessions ≥ 15 min count as rest) |
| Rest period | 11 h between the last end and the next start | § 5 ArbZG (sector reductions of § 5 (2) do not apply to hairdressers — to be confirmed) |
| Sunday / public holiday work | flagged | §§ 9–10 ArbZG (exceptions to be checked by the employer) |
| Youth protection (profile) | 8 h, 30 min after 4.5 h, 60 min after 6 h, rest 12 h, 4.5 h continuous | JArbSchG §§ 8, 11, 13. Weekly 40 h and 5-day week: manual review (not automated) |
| Individual rule (profile) | no automatic checks, flagged for manual review | e.g. agreements by collective agreement |
| Maternity protection | **not stored** (special category data) | MuSchG: to be handled outside the system |
| Late / early tolerance | 0 min | owner decision |
| "Clock-out missing" | after 720 min open | technical threshold |

The warnings never change recorded times, and breaks that were not taken are never deducted.

### 22.7 Monthly review
- **Closing:** `close_working_time_month` (`attendance.correct`, never one's own month).
  - Only after the month has ended, with no open session and no open correction.
  - Stores the snapshot and locks the month for stamps, corrections and adjustments (trigger: even owner-level direct changes are refused).
- **Reopening:** `reopen_working_time_month` needs a reason, later closed months must be reopened first, and it is audited with the reason.
- **Overtime approval and time off in lieu:** recorded as bookings. No money and no payroll (Step 9).

### 22.8 Exports
- **CSV (Excel-compatible):** UTF-8 BOM, semicolons; per employee and month, with sums, status and a note "kein Lohnbeleg". Staff export only their own month.
- **XLSX / PDF:** prepared, not installed: `exceljs` (MIT) and `pdf-lib` (MIT) are free and permit commercial use. They are added when the layout is approved (installing packages needs approval).

### 22.9 Retention (report only) ⚖
| Record | Duty (assumption, to be confirmed by the tax advisor / lawyer) |
| --- | --- |
| Working time beyond 8 h/day | ArbZG § 16 (2): keep ≥ 2 years |
| Working time of mini-jobbers | MiLoG § 17 (1): record within 7 days, keep 2 years (hairdressing is not a § 2a SchwarzArbG sector; applies to marginal employment) |
| Records that become payroll documents (Step 9) | § 41 EStG (Lohnkonto, until the end of the 6th year), § 147 AO / § 257 HGB (6 / 10 years) |
| General | GDPR Art. 5 (1) e: delete once no duty applies. No universal period is assumed |

`attendance_retention_candidates(years)` lists closed months older than the given number of years. **Nothing is deleted.** The deletion job follows in Step 12 after approval.

### 22.10 Security
- **Read access:**
  - staff: only their own sessions, breaks, corrections and accounts;
  - admins: `attendance.view_all` + MFA;
  - decisions: `attendance.correct`; special rules: `employees.manage`.
- **Admins and own time:** admins have no `attendance.track_own` by default. A working manager gets it per user (owner decision).
- **Writes:** no direct table writes; only the RPCs.
- **Immutability:** sessions are guarded (originals immutable, no deletes), as are decided corrections, adjustments and account history.
- **Fix 191000:** deleting a user only empties the person references in the history (corrections, adjustments, account events, stamps — also in closed months — and Step-7 application history). Every other change stays forbidden.

### 22.11 Execution record
| # | Action | Result |
| --- | --- | --- |
| 1 | No real data | 0 users, employees, customers, applications, attendance |
| 2 | Dry run + rollback rehearsal (190000) | OK after three findings in the trial: IF condition containing CASE…THEN (PL/pgSQL syntax), deferred triggers (never checked in rolled-back tests → immediate), month totals multiplied by warnings |
| 3 | Trial: migration + all suites 0001–0008 before the push | 627/627 (cumulative lists of older suites scoped; 0007 C9 scoped to its own audit row because the audit log keeps E2E entries) |
| 4 | `db push` 190000; suites on the applied DB | 627/627 |
| 5 | Review before the E2E: FK `ON DELETE SET NULL` vs. immutability guards (would have blocked user deletion) | fix migration 191000 + regression tests R1–R5 (0008), F1–F2 (0007); proven: without the fix exactly these fail |
| 6 | `db push` 191000; suites on the applied DB | **634/634** (0007: 105, 0008: 100) |
| 7 | E2E (test clock) | **247/247** (24 new Step-8 checks incl. CONCURRENT clock-ins and break starts; two test-side fixes of the CSV check: quoted cells, BOM stripped by fetch). Clean-up verified: 0 users, employees, attendance, accounts, applications, files |
| 8 | lint, typecheck, normal build | green; no test-clock code in the build |

### 22.12 Open / limitations
| # | Item |
| --- | --- |
| N1 | Shifts crossing midnight in the **schedule** (Step 5) are not supported (salon hours end before midnight); stamped sessions may cross midnight |
| N2 | Weekly limits of the JArbSchG and the 5-day week: manual review |
| N3 | Averaging counts Mon–Sat (incl. days off) — legal confirmation |
| N4 | Late/early tolerance, salon-closure credit, credit for "Sonstige" absences: owner decisions |
| N5 | XLSX/PDF export prepared (CSV available) |
| N6 | Live board refreshes on reload (no Realtime subscription; Step 10) |
| N7 | Notifications prepared only (Step 10) |

### 22.13 Free-tier review (zero-cost requirement) ⚠
| Service | Free plan | Commercial use | Assessment |
| --- | --- | --- | --- |
| **Vercel** | Hobby would forbid commercial use | — | **Resolved (owner, 2026-12-05): the owner already has a paid Vercel plan**, which permits commercial use. No additional cost as long as usage stays within the plan's included limits; the plan is not upgraded. (Fallback if ever needed: Cloudflare Workers/Pages free plan via OpenNext/vinext.) |
| Supabase Free | 500 MB DB, 1 GB storage, 5 GB egress, 2 projects; **pauses after 7 days without activity**; no automatic backups | not prohibited in the terms found (community confirmations, no explicit clause) | Fits the salon's volume (estimated attendance ≈ 5 employees × 4 stamps/day ≈ well under 10 MB/year; CVs ≤ 5 MB each). Risks: pause during quiet periods (a weekly keep-alive request or regular use avoids it), no PITR/backups (manual exports needed, C6) |
| Cloudflare Turnstile | free | yes | OK |
| Resend (later, Step 10) | 3,000 e-mails/month, 100/day | yes | OK for notifications |
| GitHub | free private repos | yes | OK (Actions minutes limited) |
| ClamAV | open source (GPL-2.0) | yes (use as a separate service; no linking into our code needed) | **Does not fit the current hosting:** needs ≈ 3–4 GB RAM and a running daemon. Not possible in serverless functions (Vercel/Cloudflare/Supabase Edge) |

**Free options for CV malware scanning** (none activated; the quarantine heuristic stays and is **not equivalent to antivirus scanning**):
1. **Scan on download (recommended interim):** CVs are only served as downloads (attachment, sandbox CSP). The admin's operating-system antivirus scans them, e.g. Microsoft Defender on Windows (free, built in). Organisational rule: open CVs only on a device with up-to-date antivirus.
2. **ClamAV on a device of the salon** (PC/NAS, free): a small script with the admin's session fetches new CVs, scans them and reports the result back to the existing `cv_scan_status`. Operational effort; no cloud costs.
3. **Free cloud VMs** (e.g. Oracle Cloud "Always Free" with enough RAM) could run `clamd` as a service. Account terms, data location (GDPR) and reliability must be checked first. Not recommended without approval.
4. Paid APIs (VirusTotal premium etc.) are excluded by the zero-cost rule; the free VirusTotal API forbids commercial use and shares files — **not suitable** for CVs.

### 22.14 Proposed Step 9 — Payroll preparation, compensation, deductions
- Versioned pay models per employee (Step 5 `employee_compensation`: hourly or monthly), effective dates, minimum-wage check against the current MiLoG rate (configurable, not hard-coded).
- Monthly payroll **preparation** from closed working-time accounts: payable hours, credited absences (Entgeltfortzahlung rules configurable), approved overtime (pay out or carry, per decision), surcharges only if contractually defined.
- Adjustments (bonus, advance, deduction) with reason, four-eyes approval, period close and reopening as in Step 8.
- **No tax/social-security calculation** (Lohnsteuer, SV): export for the tax advisor (DATEV-compatible CSV prepared; free), report-only retention per § 41 EStG / § 147 AO.
- Staff view of their own figures (`payroll.view_own`), strict isolation, MFA for all payroll actions.

---

## 23. Step 9 — Payroll preparation (Lohnvorbereitung) (APPLIED 2026-12-05)

> **Not payroll accounting.** No income tax, no social insurance, no net pay, no submissions
> (ELStAM, DEÜV), no official payslips. Output = **vorläufiges Bruttoentgelt** for review by the
> payroll office / tax advisor ("Zur Prüfung durch die Lohnbuchhaltung").

### 23.1 Files
| Area | Files |
| --- | --- |
| Database | migration `20261204200000_payroll`, rollback, test `0009_payroll.test.sql` (75) |
| API | `/api/lohn/[aktion]` (vorbereiten, monat-vorbereiten, ueberstunden, einreichen, freigeben, zurueck, abschliessen, mitarbeiter-freigeben, neu-eroeffnen, posten, posten-freigeben, posten-stornieren, verguetung, provision-anlegen, provision-freigeben, einstellungen, mindestlohn), `/api/lohn/export` |
| UI | `src/features/payroll/{types,repository,export}.ts`, `src/components/dashboard/payroll/{PayrollAdminLive,MyCompensationLive}.tsx`, pages `/admin/payroll`, `/staff/compensation` |
| Libraries | `exceljs@4.4.0` (MIT), `pdf-lib@1.17.1` (MIT) — free, commercial use allowed. `npm audit`: 2 moderate findings in `uuid@8` (dependency of exceljs, GHSA-w5hq-g745-h8pq: buffer bounds in v3/v5/v6 with `buf`). exceljs only calls `uuid.v4()` → not reachable; accepted, re-check on upgrade |

### 23.2 Data model
| Object | Purpose |
| --- | --- |
| `employee_compensation` (Step 5, extended) | versioned: hourly or fixed, `valid_from/to`, + `contract_seconds_month`, `overtime_rate_cents` (NULL = no overtime pay agreed), `agreement_reference`. A version used by an approved/finalized payroll can never be deleted, and its end can never move before that month |
| `minimum_wage_rates` | MiLoG rates with effective dates; seeded 12,82 € (2025), 13,90 € (2026), 14,60 € (2027) with note "vor Nutzung prüfen" ⚖ |
| `commission_agreements` | prepared: rate (basis points) on catalogue-price snapshots of completed appointments; approval by `commission.manage` (owner); **never booked automatically** (`commission_preview` only) |
| `payroll_settings` | dual approval (default on), single-admin mode (off; needs reason, owner only), pro-rata method (calendar days), hourly: credited absences payable (on), CSV column mapping |
| `payroll_records` | one current version per employee and month (unique index; versions keep history); snapshot of rates, hours (seconds), amounts (cents), calculation detail, warnings, approvals, finalization, export, release |
| `payroll_items` | gross: Leistungsbonus, Provision, Sonderzahlung, Sonstige Zulage, Korrektur Vorperiode (±). Net side: Vorschuss (already paid), Abzug (requires a legal or contractual basis, always flagged for professional review), Sonstige Nettoposition. Reason mandatory, approval by a second person, voiding with reason, never deleted |
| `payroll_events` | immutable history (calculated, submitted, approvals, single-admin approval, finalized, exported, released, reopened, item events) |
| `working_time_adjustments.kind = 'ueberstunden_ausgezahlt'` | paid overtime booked out of the time account on finalization (next month) |

### 23.3 Calculation rules (integer cents / seconds)
- **Input:** only a **closed** working-time account (Step 8). Generation is locked per employee and month (advisory lock + unique index): parallel requests produce one record (E2E-verified).
- **Rounding:** `div_round` = half a cent rounds up (symmetric for negatives), applied once per line: per rate group, per pro-rata share, per overtime line.
- **Hourly:**
  - payable seconds per rate period = actual (net) + credited absences (setting, default on: paid leave/sickness/holiday per the Step-8 credit rules);
  - amount = seconds × rate / 3600.
  - Rate changes in the month: split by the validity of the compensation versions.
- **Fixed salary:**
  - full month = full salary;
  - partial month (start/end of employment or compensation change) = salary × covered calendar days / days of the month ⚖;
  - **a negative time balance never reduces the salary**; credited absences are informational (already included in the salary).
- **Overtime:**
  - paid only if an overtime rate is agreed, and at most the overtime **approved** in Step 8 for the month;
  - for hourly employees the overtime hours are already in the payable hours, so the agreed rate is a **supplement only**;
  - on finalization the paid seconds are booked out of the time account (`ueberstunden_ausgezahlt`, next month) → no double counting.
- **Totals:**
  - preliminary gross = base + overtime pay + gross items;
  - advances, deductions and other net items are listed **separately**, never subtracted from gross.
- **Checks:**
  - minimum wage per period (hourly rate, or fixed salary ÷ payable hours);
  - apprentices are flagged for review instead of exempted automatically.

**Warnings:**
- **Blocking:** `ZEITKONTO_NICHT_ABGESCHLOSSEN`, `KEINE_VERGUETUNG`, `VERGUETUNG_UNVOLLSTAENDIG`, `POSTEN_UNGENEHMIGT`, `ABWEICHUNG_ZEITKONTO` (hourly: paid seconds ≠ closed account).
- **Need a justification on approval:** `MINDESTLOHN_UNTERSCHRITTEN`, `MINDESTLOHN_AUSNAHME_PRUEFEN`, `FACHLICHE_PRUEFUNG`.
- **Informational:** `ANTEILIG`, `NEGATIVER_SALDO_KEINE_KUERZUNG`, `UEBERSTUNDEN_OHNE_VEREINBARUNG`, `VERGUETUNGSART_GEWECHSELT`.

**No automatic deductions** for lateness, negative balances, missed stamps, complaints or unapproved absences: nothing in the system creates a deduction. A deduction is only a manual item with a documented basis and a second person's approval.

### 23.4 Calculation examples (from test 0009)
| Case | Input | Result |
| --- | --- | --- |
| Hourly, rate change | 15,00 € until 15.11.; 16,00 € from 16.11.; 7,5 h (1.–15.), 8 h worked + 8 h vacation (16.–30.) | 7,5 h × 15 € = **112,50 €**; 16 h × 16 € = **256,00 €**; base **368,50 €** |
| + bonus, advance, deduction | bonus 50 €, advance 200 € (paid 10.11.), deduction 10 € (Rückzahlungsvereinbarung) | preliminary gross **418,50 €**; net side: advances 200 €, deductions 10 € (flagged) |
| Fixed, negative balance | 3.000 €/month, 4 h worked (plan much higher) | base **3.000,00 €** (no reduction), warning only |
| Fixed + overtime | 2 h approved overtime, rate 25 €/h, 2 h paid | +**50,00 €** → **3.050,00 €**; −2 h booked out of the time account in the next month |
| Minimum wage | 12,00 €/h in 2026 (min. 13,90 €) | flagged `MINDESTLOHN_UNTERSCHRITTEN`, approval only with justification |
| Partial month | 3.100 €, employment from 16.11. | 3.100 € × 15/30 = **1.550,00 €** (`ANTEILIG`) |
| Rounding | 27.000 s × 1.500 ct / 3.600 | exactly 11.250 ct; 0,5 ct → up; −0,5 ct → −1 ct |

### 23.5 Workflow, separation of duties
- **Status flow:** entwurf → in_pruefung (submit always recalculates; blocked by blocking warnings) → approval → freigegeben → abgeschlossen (**immutable**, trigger) → exportiert (accountant handover).
- **Approval:**
  - never by the preparer or submitter, never one's own payroll;
  - dual approval (default) requires two different approvers.
- **Single-admin mode:**
  - only the owner (super admin) can enable it, with a mandatory reason;
  - an approval in this mode needs MFA + a justification of at least 10 characters, and is recorded as `freigabe_einzeln`.
- **Items:** may change only while the month is in draft; their approval needs a second person (or single-admin mode with justification).
- **Corrections:**
  - "Zurück in Entwurf" before finalization (approvals reset);
  - after finalization only "Neue Version" (reason ≥ 10 characters): the finalized version stays unchanged, and the new version starts as a draft.
- **Dependency:** a reopened working-time account sets `review_required` on the payroll (also on finalized records) and blocks approval/finalization until it is recalculated or a new version is created.
- **Release to the employee:** only finalized records, explicit action.

### 23.6 Access
- **Database:** `payroll.view` / `payroll.manage` (admins need MFA via `has_permission`). Commission approval: `commission.manage` (owner). Approval rules: super admin.
- **API:** additionally permission + MFA checks.
- **Staff:** `my_payroll_summaries()` returns only **own, finalized, released** records with approved items marked visible; no internal notes, no drafts, no colleagues. Payroll tables return nothing (E2E-verified).
- **Audit and logging:** amounts and notes are redacted in `audit.log`; every export is written to `audit.access_log`.

### 23.7 Exports (on demand, never stored)
- **Types:** monthly report, individual summary, working-time breakdown, items report, accountant handover.
- **Formats:** CSV (UTF-8 BOM, `;`), XLSX (exceljs), PDF (pdf-lib, standard fonts).
- **Formula injection:** text cells starting with `= + - @ TAB CR` get a leading apostrophe; numbers stay numbers; XLSX never contains formula cells (E2E: CSV and XLSX checked with an injected `=HYPERLINK`).
- **Accountant handover:** CSV/XLSX with the **configurable column mapping** (`payroll_settings.csv_mapping`); contained finalized records are marked `exportiert`. **Not an official DATEV format**: compatibility only after the accountant has verified the exact import layout. No DATEV API, no costs.
- **PDFs:** every PDF says "ABRECHNUNGSVORBEREITUNG – KEINE LOHNABRECHNUNG".

### 23.8 Legal assumptions (to be confirmed by tax advisor / labour lawyer) ⚖
| Topic | Assumption in the system |
| --- | --- |
| Minimum wage (MiLoG § 1) | rates seeded from the published adjustment ordinances, effective dates; exceptions (§ 22: apprentices, minors without vocational training, certain internships) are **not** applied automatically, only flagged |
| Paid leave (BUrlG § 11) | holiday pay = credited planned hours × hourly rate (Entgeltausfallprinzip simplified; the 13-week reference average of § 11 for variable pay is NOT computed) |
| Sickness (EFZG §§ 3, 4) | credited planned hours paid (hourly); 6-week limit, 4-week waiting period for new employees and sick-pay hand-over to the health insurer are **not** automated → review |
| Public holidays (EFZG § 2) | credited planned hours (Step 8 rule) |
| Overtime | paid only with an agreed rate (contract/collective agreement); otherwise stays in the time account |
| Pro-rata | calendar-day method for partial months (alternative: working-day method per contract) |
| Deductions | only with documented legal/contractual basis; garnishment limits (§§ 850 ff. ZPO), set-off limits (§ 394 BGB) and damages rules must be checked by the payroll office |
| Mini-/midi-jobs, apprentices, students | no special logic (thresholds, social-security rules) — payroll office |
| Retention | payroll preparation documents: § 41 EStG (Lohnkonto) until the end of the 6th year, § 147 AO / § 257 HGB 6/10 years — report-only (Step 12) |

### 23.9 Free-tier considerations
- **Costs:** no new service and no paid API. Exports are generated in the existing Vercel functions (paid plan, within its limits).
- **Database size:** payroll tables grow ≈ a few KB per employee and month. Even 10 employees × 10 years ≈ < 5 MB of the 500 MB Supabase Free database.
- **No file storage:** exports are not stored (0 bytes of Storage, egress only on download).
- **Bundle:** exceljs/pdf-lib run only in server routes (no client bundle impact).

### 23.10 Execution record
| # | Action | Result |
| --- | --- | --- |
| 1 | No real data | 0 users, employees, customers, applications, attendance, payroll |
| 2 | Dry run + rollback rehearsal | OK on the first attempt |
| 3 | Trial: migration + all suites 0001–0009 before the push | 709/709 (one fixture fix in 0009: employee F needed a schedule; cumulative lists scoped; 0009 holds the complete RPC allow-list) |
| 4 | `db push` 200000; suites on the applied DB | **709/709** |
| 5 | E2E (test clock) | **281/281** on the first run (34 new Step-9 checks: concurrent preparation, four-eyes, owner-only rules, single-admin mode, finalization, formula injection in CSV/XLSX, PDF, staff release/isolation, accountant handover, export logging, dependency flag). Clean-up verified: 0 users, employees, payroll, compensation, attendance; approval rules restored |
| 6 | lint, typecheck, normal build | green; no test-clock code in the build |

### 23.11 Open / limitations
| # | Item |
| --- | --- |
| P1 | Legal assumptions §23.8 (BUrlG reference period, EFZG 6 weeks/waiting period, minimum-wage exceptions, garnishment) — professional review |
| P2 | DATEV/accountant import layout to be verified with the accountant (mapping is configurable) |
| P3 | Commissions: preview only (catalogue prices, no POS revenue); a real basis needs a POS/payment integration (not free → decision) |
| P4 | Staff see the current version only; after a new version they see it once it is finalized and released again |
| P5 | `uuid@8` audit finding via exceljs (not reachable) — re-check when upgrading exceljs |

### 23.12 Proposed Step 10 — Internal messaging & notifications (free)
- In-app notification centre on the prepared `notification_events` (appointments, applications, attendance corrections, payroll release), read/unread per user, RLS per recipient; Supabase Realtime (free tier: 200 concurrent connections, 2 M messages/month) for live updates, with polling fallback.
- Internal messages / announcements (admin → all or to selected employees), read receipts, no attachments in v1 (Storage budget), retention report.
- E-mail delivery prepared through an outbox table; **sending only after SMTP approval** (Resend free plan: 3,000/month, 100/day, commercial use allowed) — until then in-app only.
- Optional browser push (Web Push, VAPID, free) as opt-in; quiet hours; no customer messaging without consent.

---

## 24. Step 10 — Notifications, internal messaging, announcements, e-mail outbox (APPLIED 2026-12-05)

### 24.1 Files
| Area | Files |
| --- | --- |
| Database | migration `20261205100000_communication` (+ `pg_cron`, one daily job), rollback, test `0010_communication.test.sql` (78) |
| API | `/api/kommunikation/[aktion]` (liste, gelesen, einstellung, starten, senden, verlauf, gespraech-gelesen, archivieren, suche, ankuendigung-speichern/-veroeffentlichen/-archivieren/-empfaenger/-gelesen, kommunikation-einstellungen), `/api/kommunikation/status` (sync), `/api/cron/email` (prepared worker, inactive) |
| UI | `src/features/communication/{types,repository,email-templates}.ts`; `src/components/dashboard/communication/{useNotificationSync,LiveNotificationBell,CommunicationLive,CommunicationPage,MyAnnouncements}.tsx`; pages `/admin/nachrichten`, `/staff/nachrichten`, `/staff/ankuendigungen`; real bell in the header (live mode), navigation entries; attendance board refreshes every 60 s while visible |
| Dependencies | `uuid` advisory **resolved** (npm override `exceljs → uuid@11.1.1`, CJS build, exceljs `v4()` path verified, `npm audit --omit=dev`: 0). Dev-only `cross-spawn` advisory (eslint): fix 7.1.2 is 6 days old → pinned to 7.0.6 via override after verifying the vulnerable code path (`--inspect-config`/`--env-info` spawning) is not used by our scripts; **re-check on 2026-12-13** |

### 24.2 Data model
| Table | Purpose |
| --- | --- |
| `notifications` | per user: idempotency key (unique user + event), category, priority, short title/body (no amounts, message text, CV/health data), internal link (validated `^/(admin|staff)…`), `required_permission` (re-checked on read), read state |
| `notification_preferences` | per user and category: in-app / e-mail (high priority always arrives in-app) |
| `communication_settings` | staff-to-staff messages (off), retention months for messages/notifications (NULL = not decided) |
| `conversations` / `conversation_members` / `messages` | direct conversations of exactly two users (unique pair), membership + last read + archive, plain-text messages ≤ 4,000 characters |
| `announcements` / `announcement_recipients` | draft/published/archived, audience all/selected/location, publication and expiry, acknowledgement required; recipients fixed at publication; read and acknowledged stored separately |
| `email_settings` / `email_outbox` | disabled; enabling needs owner + approval + sender address; outbox with idempotency key, status, attempts, backoff, quotas |

### 24.3 Notification rules
- **Delivery (`private.notify`):**
  - idempotent (`ON CONFLICT DO NOTHING`);
  - only to active accounts that hold the required permission **at delivery**;
  - never to the actor of the action;
  - muted categories are skipped (except high priority);
  - e-mail is queued only while e-mail is enabled **and** the user opted in.
- **Reading:** RLS re-checks the active account and the permission, so a notification disappears once the right is revoked. Admins need MFA to see admin notifications.
- **Sources:**
  | Module | Event → recipients |
  | --- | --- |
  | Appointments (Step 6 events) | new request → `appointments.manage` (location-filtered); assignment → the employee; confirmed/rejected/rescheduled/cancelled → the assigned employee + managers (covers staff accepting/declining) |
  | Staff | invitation accepted / account activated → `employees.manage`; role change → the user; schedule change → the employee |
  | Leave | new request → `leave.manage`; approved/rejected/cancelled → the employee |
  | Attendance | correction requested → `attendance.correct`; decision → the employee; overtime approved → the employee; month closed → the employee; **missing check-out** (daily job) → the employee (high) + `attendance.view_all` |
  | Recruitment | new application / status change → `applications.manage`; interview planned → `applications.manage` |
  | Payroll | submitted / approved → `payroll.manage`; released → the employee (link to `/staff/compensation`, **no amounts**); reopened time account with payroll → `payroll.manage` (high) |
  | Messages / announcements | new message → the other member (title only, no content); published announcement → recipients (high if acknowledgement required) |
- **Daily job:** one `pg_cron` job (22:30 UTC) for missing check-outs and stale e-mails. No polling, no heartbeat.

### 24.4 Real-time updates — decision and fallback ⚖
- **Blocker:** the browser cannot use Supabase Realtime without the user's access token in page JavaScript. The session cookies are deliberately `httpOnly` (Step 4) so XSS cannot steal them, and exposing the token would weaken that protection (forbidden: "Do not weaken security"). Realtime is therefore **prepared as an option, not enabled**.
- **Implemented instead (efficient fallback, the database stays authoritative):**
  - **one** sync per browser (`useNotificationSync`), shared by all tabs via `BroadcastChannel`;
  - one lightweight call (`/api/kommunikation/status` → `notification_status()`: unread notifications, unread messages, open acknowledgements, latest id) every **60 s**, only while a tab is **visible and online**;
  - immediate resync on focus, visibility and reconnect (throttled to 10 s);
  - exponential backoff on errors (up to 5 min);
  - an open conversation refreshes every 20 s while visible;
  - the attendance board refreshes every 60 s while visible;
  - lists load on demand (bell opened, page visited);
  - one global sync, no subscription per component.
- **Option to enable Realtime later** (owner/security decision):
  - add `notifications` (and optionally `attendance_sessions`) to the `supabase_realtime` publication, with private channels under RLS;
  - hand a short-lived token to the client with a strict CSP;
  - keep the polling fallback.
- **Estimated usage, fallback** (assumption: each person has the dashboard visible ~6 h/day, 26 working days):
  | Salon | Status calls/day | Per month | DB queries/month (≈3 per call incl. session check) |
  | --- | --- | --- | --- |
  | 5 employees + 1 admin | 6 × 360 = 2,160 | ≈ 56,000 | ≈ 170,000 |
  | 10 + 2 | 12 × 360 = 4,320 | ≈ 112,000 | ≈ 340,000 |
  | 25 + 3 | 28 × 360 = 10,080 | ≈ 262,000 | ≈ 790,000 |

  Vercel function invocations stay within the included amount of the existing paid plan (check the plan's dashboard), with responses of a few hundred bytes. Supabase Free has no query-count quota, only compute (shared) and 5 GB egress: ≈ 0.3 KB × 262,000 ≈ 80 MB/month at 25 employees.
- **Estimated usage if Realtime were enabled:**
  - connections: 6 / 12 / 28 concurrent (Free: 200);
  - messages: only for real events, ≈ 20–200/day → < 10,000/month (Free: 2 million).
  Within the free quotas, but this needs the token decision.

### 24.5 Messaging
- **Rules:**
  - admin ↔ anyone; staff → admins;
  - staff ↔ staff only if `staff_to_staff_messages` is on;
  - the rule is re-checked on every send, so switching it off also stops existing staff conversations.
- **Sender and membership:** only from the database session (`send_message`, `start_conversation`). No direct writes; a forged sender or membership is impossible (tests M7, M10, M11; E2E).
- **Content and limits:**
  - plain text up to 4,000 characters, rendered by React as escaped text with preserved line breaks, never as HTML (E2E: `<script>`/`onerror` not rendered);
  - rate limit 20 messages/minute;
  - no attachments, voice or video.
- **Features:** read receipts (other side's last read), unread counters, search (own conversations only), archive.
- **Deactivated accounts:** see nothing (old token) and receive nothing new.

### 24.6 Announcements
- Created and published by `settings.manage` (+MFA). Recipients are fixed at publication (all active / selected / location), and nothing can be changed after publishing.
- Optional acknowledgement: reading ≠ acknowledging. The admin overview shows read/acknowledged per person; staff see only their own row.

### 24.7 E-mail (prepared, disabled)
- **While disabled nothing is queued** (no stale backlog). Stale pending e-mails (> 48 h) are cancelled by the daily job, and stuck "processing" rows are re-queued after 15 min.
- **Enabling** needs the owner (super admin): approval timestamp + sender address (DB constraint), then `RESEND_API_KEY`/`EMAIL_FROM` and a cron trigger for `/api/cron/email` (not configured).
- **Worker** (secret key only for `claim_email_batch` / `complete_email`):
  - `FOR UPDATE SKIP LOCKED`;
  - daily/monthly quota from the settings (Resend free plan: 100/day, 3,000/month);
  - retries with backoff 2/4/8/16 min, at most 5 attempts, then `failed`;
  - provider idempotency key = outbox id.
- **Templates (German):** only the title + a secure link into the app.
- **Separation:** Supabase Auth e-mails (invitation, password) stay separate. No marketing e-mails.

### 24.8 Web Push — feasibility (deferred)
- **Technically possible for free:** Web Push with VAPID keys and the `web-push` library (MIT), a service worker, subscriptions stored per user, payload = generic text ("Neue Benachrichtigung") and no content on the lock screen.
- **Limitations:**
  - iOS/iPadOS only for web apps added to the home screen (16.4+);
  - Android Chrome works;
  - subscriptions expire and must be cleaned up;
  - every push = one serverless execution;
  - VAPID keys must be kept secret.
- **Decision:** deferred to the PWA step together with offline/installation topics, so it can be maintained properly. Nothing implemented.

### 24.9 Retention (report-only) ⚖
Message and notification retention periods are configurable (`communication_settings`, NULL = not decided). **Nothing is deleted automatically**; the deletion job is Step 12. Announcements and acknowledgements can be evidence of instructions given to employees (e.g. hygiene/occupational safety), so their retention is an owner/legal decision.

### 24.10 Execution record
| # | Action | Result |
| --- | --- | --- |
| 1 | No real data | 0 users, employees, notifications, conversations |
| 2 | Dry run + rollback rehearsal (incl. enabling/removing `pg_cron`) | OK after one finding (`profiles.display_name` does not exist → employee names) |
| 3 | Own review before the trial | RLS recursion in the membership policies avoided (SECURITY DEFINER membership check) |
| 4 | Trial: migration + all suites 0001–0010 | 787/787 (test fixes only: service_role cannot read tables → ids via the owner; a volatile call in a WHERE clause; silent RLS refusal; claims of a deleted user; cumulative lists scoped; `$$` replacement pitfall repaired) |
| 5 | `db push`; suites on the applied DB | **787/787** |
| 6 | E2E | 304/304 incl. Step-10 flows; clean-up verified independently (0 notifications, conversations, messages, announcements, outbox rows) |

### 24.11 Proposed Step 11 — Complete dashboard integration & administrative configuration
See the consolidated inventory in `docs/REMAINING_WORK.md`. Proposal for Step 11 (all free):
- Settings page on real data: salon data, opening hours/exceptions/holidays, booking and walk-in rules, booking mode, privacy versions, staff decision toggles (A9, A15).
- Services & prices editor saving to the database incl. **service durations per audience** (A10, A17) and the website reading business data/services from the database (A11).
- Per-user permission management UI (A1); employee documents/photos upload (A2, A3); team profiles with consent (A4); employment/absence type configuration (A6); multi-location assignment (A5, A14).
- Positioned breaks in schedules (A16); schedule warnings outside opening hours (A7).
- Reports page on real data (appointments, attendance, payroll preparation, recruitment) with CSV/XLSX/PDF exports.
- Removal of the remaining demo data paths from the live mode (demo stays only for the protected client demo).

## 25. Step 11 — Dashboard integration, administrative configuration, reports, website CMS (APPLIED 2026-12-05)

### 25.1 Files
| Area | Files |
| --- | --- |
| Database | migration `20261206100000_administration`, rollback, test `0011_administration.test.sql` (119); older suites scoped to their own step (cumulative allow-list in 0011) |
| API | `/api/verwaltung/[aktion]` (salon, standort, oeffnungszeiten, ausnahme(-loeschen), feiertag(-loeschen), buchung, bereiche, beschaeftigungsart, abwesenheitsart, aufbewahrung, datenschutz-neu/-geprueft/-aktivieren, rolle, recht, verlauf); `/api/katalog/[aktion]` (speichern, reihenfolge, kategorie, qualifikationen, historie); `/api/personal/dokument` (upload, download), `/api/personal/foto`, new `/api/personal/[aktion]` actions (dokument-*, profil-speichern, standorte; dienstplan/ausnahme with planned breaks and conflict resolution); `/api/berichte` (JSON, CSV, XLSX, PDF); `/api/website/[aktion]` (entwurf, verwerfen, veroeffentlichen, wiederherstellen, versionen, medium, medium-loeschen), `/api/website/medien` (upload/replace) |
| Shared server code | `src/features/admin/{action-route,repository,catalogue,cms,files,report-shape,report-export,types}.ts`, `src/features/staff/{extras,extras-types}.ts`, `src/content/{remote,store}.ts` (database overlay), `src/content/repository.ts` (async store) |
| UI | `components/dashboard/settings/{SettingsLive,SettingsPeople,UsersRoles}.tsx`, `catalogue/ServicesLive.tsx`, `reports/ReportsLive.tsx`, `website/WebsiteCms.tsx`, `personal/EmployeeExtras.tsx` (documents, photo & team profile, locations), schedule tab with exact breaks + conflict dialog; pages `/admin/settings`, `/admin/services`, `/admin/reports`, `/admin/website` (live branches), `/staff/dokumente`, `/staff/compensation` (history), `/staff/schedule` (breaks), protected preview `/vorschau/[[...slug]]` |
| Dependencies | `sharp@0.35.5` added as explicit dependency (already installed by Next.js; Apache-2.0; published 2026-09-27). No paid service, no new external API |

### 25.2 Data model (new / changed)
| Object | Purpose |
| --- | --- |
| `locations` insert (+ trigger `init_location`) | further locations with their own booking settings (REQUEST_ONLY) and audience rules; the default location stays default |
| `retention_settings` | owner decisions per data category (NULL = not decided), approval stamp; **report-only**, nothing deleted (Step 12) |
| `privacy_notice_versions` + `activate_privacy_notice` | version history; activation only for versions marked as legally reviewed; activation does not open any public form (Turnstile still required) |
| `admin_user_overview`, `set_user_role`, `set_permission_override`, `account_history` | user overview (MFA state, overrides for super admins), role changes and per-person overrides with mandatory reason (audit), history; guards from Step 1 unchanged (no super-admin-only grants, no own changes, last super admin protected) |
| `work_schedule_breaks`, `schedule_exception_breaks`, `employee_breaks`, `plan_issue`, `plan_conflicts`, `resolve_plan_conflicts`, `set_schedule_exception`, `delete_schedule_exception`, `employee_planned_breaks`; `set_work_schedule` + breaks/resolution | exact planned breaks (several per shift, weekly and date-specific); break inside the shift, no overlaps; appointments inside a break are blocked (`EMPLOYEE_BREAK`); a plan change that no longer covers a confirmed appointment is refused with the list of appointments unless the admin explicitly keeps them (`termine_beibehalten`, logged); planned breaks never touch attendance |
| `save_service` | service + all prices in one transaction (price history per change, no version for unchanged prices); new services start hidden |
| `employees.photo_path`, `employee_documents.retain_until`, `document_access`, `document_access_log`, `delete_employee_document` | internal photo; download only after a permission check + access log; deletion only when archived, never before `retain_until`, with reason |
| `employee_public_profiles` + consent fields + guard | consent recorded with who/when; publishing without consent remains an error; withdrawal unpublishes immediately |
| `admin_report`, `log_report_export` | aggregated on-demand reports (appointments, services, employees, locations, customers, working time, absences, applications, payroll); kind-specific permissions; exports logged |
| `my_payroll_history` | employee's released versions incl. superseded ones (no notes) |
| `site_content`, `site_content_versions` (immutable), `save_content_draft`, `discard_content_draft`, `publish_content`, `restore_content_version` | structured CMS documents: draft → publish (version) → rollback via draft; anon reads only `published`; legal pages need `legal_confirmed` |
| bucket `website-media` (public), `media_assets`, `media_usage`, `media_overview`, `replace_media_file`, `delete_media`, `storage_usage` | public website media separate from the private buckets; safe replacement (same id); referenced images cannot be deleted; storage overview against the free quota |
| `appointment_issues`, `issue_message` | + `EMPLOYEE_BREAK` (same blocking rule as all other issues) |

### 25.3 Website: database overlay and caching
- The content files stay the **approved baseline**. In live mode `src/content/remote.ts` reads the PUBLISHED database content with the **anonymous key only** (RLS: no drafts, no hidden services, no profiles without consent can ever enter the public cache) and `src/content/store.ts` merges it, validated by the same Zod schemas. Invalid parts fall back to the baseline instead of breaking the site.
- Cache: `'use cache'` + tag `content` (`cacheLife('hours')`, on errors `minutes`); every admin change calls `revalidateTag('content', { expire: 0 })` → the next visit renders fresh (admins expect a publication to be visible immediately; low traffic). Verified on the production build (§25.9 #7).
- Verified: database values equal the content files (address, phone, hours, booking/walk-in, categories, 19 services) → the public site is unchanged until an admin edits something.
- Images from the media library are uploaded as WebP (max. 2000 px, no metadata) and served `unoptimized` → no image-optimisation quota is used.
- Preview: `/vorschau/<slug>` renders the page with its draft for admins with `website.manage` + MFA only (everyone else: not found), noindex, never cached; known paths are prerendered as an empty shell, the draft is loaded per request.
- Gallery and site-settings drafts are previewed in the editor; the page preview shows page drafts.

### 25.4 CMS protections
- Structured fields only: texts, switches, numbers, image choice, SEO title/description/noindex, section visibility, gallery items. No HTML is interpreted; text is rendered escaped (E2E: `<script>` stays text).
- Server validation of every draft: Zod schema, **unchanged section ids/types/order** (layout protected), safe links only (`/…`, `tel:`, `mailto:`, `https://`), images must exist, legal pages stay visible.
- Legal pages (Impressum, Datenschutz): publication only with the explicit confirmation of the legal review (database + API). No legal text was written or changed.

### 25.5 Uploads
| Upload | Checks |
| --- | --- |
| HR documents (private) | type from content (PDF/JPG/PNG), ≤ 10 MB, **active PDFs refused** (`/JavaScript`, `/OpenAction`, `/Launch`, embedded files …), random file name, row + file or nothing; download via 60-s signed URL after DB check + log |
| Internal photo (private) | JPG/PNG/WebP by content, ≤ 8 MB, re-encoded 600 px square WebP without metadata, old file removed |
| Website media (public) | JPG/PNG/WebP by content (SVG impossible), ≤ 12 MB, re-encoded WebP ≤ 2000 px ≤ 3 MB, alt text mandatory |

### 25.6 Decisions and deferrals (documented, not silent)
- **Location-specific admin scoping** (an admin restricted to one location) is not implemented: it would require location filters in every RLS policy and is an owner decision; staff access follows their assigned locations (appointments, shifts). With one location there is no effect.
- **Overnight shifts in plans**: not supported on purpose — opening hours and appointments cannot cross midnight (DB constraints since Step 2/6); attendance stamps may still cross midnight (Step 8).
- **Navigation editing** stays in code (route structure protected, CMS §3).
- **Realtime / Web Push**: unchanged (60-s polling, deferred; §24.4, §24.8).
- **Online slot booking** stays off; durations can now be maintained but none were invented.
- **Dependency review (2026-12-05)**: new advisory GHSA-c6wh-w8c3-cv3g (`glob` ≤ 14.0.5, moderate) via `exceljs → archiver / unzipper → glob/rimraf`. Evidence: exceljs only uses `archiver.append()` (no `glob()`/`directory()`); rimraf/fstream belong to the XLSX *reading* path (unzipper), which the app never uses; no user-controlled glob patterns or working directories. The fix exists only in glob 14.0.6+ (breaking for the glob-7 consumers) → no forced override; re-check with C17. `sharp` adds no advisory.

### 25.7 Free-tier resource estimate (Step 11 additions)
| Resource | Estimate | Limit |
| --- | --- | --- |
| Database size | settings/catalogue/CMS documents: < 2 MB even after hundreds of versions (each page ≈ 5–20 KB JSON) | 500 MB (Free) |
| Storage | website media ≈ 150–400 KB per WebP image (50 images ≈ 20 MB); HR documents ≈ 0.2–2 MB each (5–25 employees ≈ 20–150 MB over years); photos ≈ 30 KB | 1 GB (Free) — overview in Website → Medien |
| Egress | public images are cached by browsers (1-year cache header); pages are served from the Vercel cache; DB reads for the website ≈ 11 small queries per cache refresh (≤ 1 per hour or per change) | 5 GB (Free) |
| Vercel functions | admin actions only on demand; reports/exports generated on demand; public pages from the cache | included in the existing plan |
| Image optimisation | not used for uploaded media (pre-optimised, `unoptimized`) | — |

### 25.8 Backup / restore and development environment
See `docs/BACKUP_RESTORE.md` (zero-cost strategy: schema, data, Auth, Storage; restore drill **not yet performed** → production readiness is **not** claimed).

### 25.9 Execution record
| # | Action | Result |
| --- | --- | --- |
| 1 | No real data | 0 users, customers, appointments, storage objects |
| 2 | Dry run (migration + rollback in one rolled-back transaction) | OK after two findings: `position` as output column name; storage buckets cannot be deleted by SQL (rollback documents the manual step) |
| 3 | Trial: migration + test 0011 | 119/119 after fixes (job applications use `received_at`; appointment status `requested`; direct table checks run as `authenticated`) |
| 4 | Trial: all suites 0001–0011 | 906/906 (older allow-lists scoped; consent behaviour kept: publishing without consent stays an error) |
| 5 | Rollback rehearsal with schema snapshot | identical to the Step-10 schema |
| 6 | `db push`; suites on the applied DB | **906/906** |
| 7 | Revalidation experiment (production build, consistent OS clock, temporary local route deleted afterwards) | service hidden in the DB → page unchanged until revalidation; after `revalidateTag('content', { expire: 0 })` (and also `revalidatePath`) the price list was updated on the **first** request. Under the E2E test clock the same check cannot be measured (Next mixes the corrected Date with OS timestamps; the dev PC's OS clock is VPN-skewed) → the E2E checks the data side strictly and reports page freshness as information only |
| 8 | E2E | **369/369** incl. Step-11 flows (settings, roles/overrides incl. "sensitive grant ineffective without MFA", breaks + conflict, documents/photo/team consent, reports + exports, catalogue publication, CMS drafts/preview/XSS/unsafe links/legal confirmation/publication/rollback, media upload/usage/deletion, live pages without demo data); clean-up verified independently (0 users, employees, appointments, notifications, CMS rows, media, storage objects; catalogue/hours/settings unchanged). One interrupted run (session end) left test rows that were removed with the documented clean-up SQL before the final run |

### 25.10 Proposed Step 12 — Production launch
See the Step-11 report and `docs/REMAINING_WORK.md` §8.

## 26. Step 12.1 — Environment identification and production protection (APPLIED 2026-12-05)

### 26.1 Files
| Area | Files |
| --- | --- |
| Database | migration `20261206110000_environment_guard`, rollback, test `0012_environment_guard.test.sql` (31) |
| Tooling | `supabase/scripts/lib/{target-guard,db}.mjs` (+ `target-guard.test.mjs`), `run-pgtap.mjs`, `trial-migration.mjs`, `environment-init.mjs`, `authorize-test-run.mjs`, `cleanup-test-data.mjs`, `seed-synthetic.mjs`, `sql/schema-snapshot.sql`; guard injected by `build-remote-test.mjs`; `e2e-auth.mjs` guarded at start and before clean-up |
| App | `src/lib/supabase/access.ts` (+ `access.test.ts`), wired into `isSupabaseConfigured` / `getSupabasePublicEnv` (`src/lib/env.ts`) |
| Docs | `docs/DEV_ENVIRONMENT.md`, `docs/LAUNCH_CHECKLIST.md`, `docs/BACKUP_RESTORE.md` §5–6, `docs/REMAINING_WORK.md` §8 |

### 26.2 Design
- Marker `private.environment` (one row: environment, project id, pre-launch) — API roles have no access; owner-console changes need an explicit confirmation flag; production is one-way (no downgrade, immutable project id, undeletable, pre-launch cannot be reopened); audited.
- Database verdict `private.test_run_status` / `private.assert_test_run_allowed` (see DEV_ENVIRONMENT.md §2); authorisations `private.test_run_authorizations` (≤ 4 h, revocable, audited, impossible after launch).
- Node guard: project id from the Supabase URL = from the DB URL = in the marker = `PH_CONFIRM_TARGET`, plus the database verdict, never on Vercel; fail closed on any doubt; project ids are masked in output.
- Defence in depth: every generated pgTAP/trial file and the clean-up SQL begin with the database assertion; the only unguarded mode is the bootstrap trial of the guard migration itself, which refuses as soon as the marker table exists.
- Deployment gate: Vercel previews only with an explicitly separate non-production project; client demo never; production yes.

### 26.3 Execution record
| # | Action | Result |
| --- | --- | --- |
| 1 | No real data | 0 users, customers, appointments, storage objects |
| 2 | Bootstrap trial: migration + rollback with schema snapshot | identical schema |
| 3 | Bootstrap trial: migration + marker + test 0012 | 31/31 |
| 4 | `db push` | applied |
| 5 | Guard without marker | refused (`unidentified`) — fail closed |
| 6 | Marker written (`production`, `pre_launch`); second initialisation | refused |
| 7 | Refusals without authorisation: no confirmation, wrong confirmation, pgTAP, trial, clean-up, seed (production), bootstrap mode after install, Vercel, E2E (clean-up skipped), generated SQL run directly via the CLI, raw clean-up assertion | all refused |
| 8 | Unit tests (guard decision 12, deployment gate 8) | 20/20 |
| 9 | Pre-checks before the owner-approved authorisation (project id identical in URL, DB URL and marker; marker production/pre-launch; 0 users, sessions, refresh tokens, MFA factors, profiles, customers, employees, applications, payroll records, appointments, files) | all OK |
| 10 | Owner-approved 60-minute authorisation (Step 12.1 verification only, **not** the final pre-production test); auto-revoke on every exit (trap) | granted, used ≈ 12 minutes, **revoked** right after the run |
| 11 | All 12 pgTAP suites through the guarded runner | **937/937** |
| 12 | E2E under the authorisation (guard at start and before clean-up: `allowed:preproduction-authorized`) | 369/370 — the failed check mixed the data check with page freshness under the test clock (data part passed: the old version was restored as a draft); the check was split like the other freshness checks (data strict, page freshness informational); a re-run needs a new owner approval |
| 13 | After revocation: pgTAP runner, clean-up script and the raw database assertion | all refused again |
| 14 | Leftovers | none (0 users/sessions/files/records; catalogue, locations and settings unchanged) |
| 15 | Unit tests; build, typecheck, lint | 20/20; all green (0 warnings), no test clock in the build |
| 16 | Second owner-approved authorisation (30 min, E2E repeat only; pre-checks repeated) | granted, used ≈ 12 minutes, **revoked** right after the run |
| 17 | E2E with the corrected rollback check | **370/370**; assertion inventory 344 → 345 (+ guard check; rollback check keeps all data conditions and additionally verifies the published version through the public API; only the page-freshness criterion under the test clock is informational and is a mandatory Step-12.6 gate with a correct clock) |
| 18 | After revocation: refusals, leftovers | refused again; 0 users/sessions/files/records |
