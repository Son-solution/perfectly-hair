-- Rollback for 20261204180000_recruitment.sql (Step 7).
-- Removes vacancies, applications (with notes/history), settings, policies and functions.
--
-- The storage bucket 'applications' CANNOT be removed with SQL (Supabase blocks direct deletes):
-- empty and delete it afterwards in the dashboard (Storage) or via the Storage API. Its policies
-- are dropped here, so nobody can upload or read files meanwhile.
-- Run only on a database without real applications (data is lost).

drop policy if exists applications_cv_insert on storage.objects;
drop policy if exists applications_cv_read on storage.objects;
drop policy if exists applications_cv_delete on storage.objects;

drop function if exists public.application_intake_cleanup();
drop function if exists public.application_retention_candidates(int);
drop function if exists public.erase_application(uuid);
drop function if exists public.request_application_erasure(uuid, text);
drop function if exists public.convert_application_to_employee(uuid, jsonb);
drop function if exists public.application_cv_access(uuid);
drop function if exists public.application_action(uuid, text, jsonb);
drop function if exists public.recruitment_stats();
drop function if exists public.search_applications(text, text, text, int, int);
drop function if exists public.finalize_job_application(uuid, uuid, boolean);
drop function if exists public.submit_job_application(jsonb);

-- notification events: back to the Step-6 definition (application events are removed)
drop policy if exists notification_events_read on public.notification_events;
delete from public.notification_events where application_id is not null;
alter table public.notification_events drop constraint notification_events_kind_check;
alter table public.notification_events drop column application_id;
alter table public.notification_events add constraint notification_events_kind_check check (kind in (
  'appointment_requested', 'appointment_confirmed', 'appointment_rejected', 'appointment_rescheduled',
  'appointment_cancelled', 'appointment_assigned'));
create policy notification_events_read on public.notification_events for select to authenticated
  using ((select private.has_permission('appointments.view_all'))
         or (recipient_employee_id = (select private.current_employee_id())));

drop policy if exists employment_types_public on public.employment_types;
revoke select (key, label, sort_order) on public.employment_types from anon;

select set_config('app.maintenance_cleanup', 'on', true);   -- history rows go with their applications
drop table if exists private.cv_access_grants;
drop table if exists private.cv_upload_slots;
drop table if exists public.job_application_events;
drop table if exists public.job_application_notes;
drop table if exists public.job_applications;
drop table if exists public.job_vacancies;
drop table if exists public.recruitment_settings;

revoke select (privacy_notice_version) on public.booking_settings from anon;
revoke update (privacy_notice_version) on public.booking_settings from authenticated;
alter table public.booking_settings drop column if exists privacy_notice_version;

drop function if exists private.application_notify(uuid, text, jsonb);
drop function if exists private.application_event(uuid, text, public.application_status, public.application_status, text);
drop function if exists private.require_recruiter();
drop function if exists private.cv_object_exists(text);
drop function if exists private.cv_delete_allowed(text);
drop function if exists private.cv_read_allowed(text);
drop function if exists private.cv_upload_allowed(text);
drop function if exists private.guard_application_status();
drop function if exists private.application_transition_ok(public.application_status, public.application_status);
drop function if exists private.guard_application_events();
drop function if exists private.vacancy_is_open(uuid);
drop function if exists private.vacancy_defaults();

revoke usage on schema private from anon;

drop type if exists public.application_status;
drop type if exists public.vacancy_status;
