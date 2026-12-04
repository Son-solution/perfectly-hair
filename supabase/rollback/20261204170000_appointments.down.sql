-- =====================================================================================
-- ROLLBACK for 20261204170000_appointments.sql
-- Manual only (rules: 20261204120000_foundation.down.sql). Deletes ALL customers,
-- appointments, snapshots, histories and notification events. Never run with real data
-- without a backup and written approval.
-- Afterwards: npx supabase migration repair --status reverted 20261204170000 --remote=<url>
-- =====================================================================================
begin;

drop function if exists public.appointment_action(uuid, text, jsonb);
drop function if exists public.create_appointment(jsonb);
drop function if exists public.submit_appointment_request(jsonb);
drop function if exists private.add_appointment_services(uuid, uuid, public.audience, jsonb);
drop function if exists public.customer_retention_candidates(int);
drop function if exists public.anonymize_customer(uuid, text);
drop function if exists public.merge_customers(uuid, uuid, text);
drop function if exists public.customer_duplicates(uuid);
drop function if exists public.search_customers(text, int, int);
drop function if exists public.appointment_conflicts(uuid, date, time, int, text[], public.audience, public.appointment_source, uuid);

drop table if exists public.notification_events, public.appointment_events, public.appointment_services, public.appointments,
  public.customer_notes, public.customers;

drop function if exists private.appointment_issues(uuid, public.audience, uuid, timestamptz, timestamptz, text[], public.appointment_source, uuid);
drop function if exists private.issue_message(text);
drop function if exists private.set_customer_phone();
drop function if exists private.normalize_phone(text);
drop function if exists private.appointment_history();
drop function if exists private.guard_appointment_status();
drop function if exists private.guard_appointment_events();
drop function if exists private.guard_appointment_services();

revoke select (staff_may_decide_own, staff_may_cancel_own) on public.booking_settings from anon;
alter table public.booking_settings drop column if exists staff_may_cancel_own, drop column if exists staff_may_decide_own;

drop type if exists public.customer_source;
drop type if exists public.legal_basis;
drop type if exists public.appointment_source;
drop type if exists public.appointment_status;

commit;
