-- =====================================================================================
-- Security + business-rule tests for migration 20261204160000_staff.sql
-- Same safety model: one transaction, ROLLBACK, refuses to run when any auth user exists.
-- Fixtures: super admin a…51, admin a…52, staff A a…53 (e…53), staff B a…54 (e…54).
-- Real "today" is 2026-12; leave dates are in 2027 (future). 2027-05-27 = Fronleichnam (Thu).
-- =====================================================================================
begin;

do $$
begin
  if exists (select 1 from auth.users) or exists (select 1 from public.profiles) then
    raise exception 'Abbruch: Die Datenbank enthält bereits Benutzer. Sicherheitstests laufen nur auf einer leeren Entwicklungs-/Testdatenbank.';
  end if;
end $$;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(82);

select set_config('request.jwt.claims', '', true);
insert into public.employees (id, first_name, last_name, email, employment_type, contract_hours_week, vacation_days_year, employment_start) values
  ('e0000000-0000-4000-8000-000000000051', 'Test', 'Inhaber', 'sa5@test.invalid', 'vollzeit', 40, 30, '2020-01-01'),
  ('e0000000-0000-4000-8000-000000000052', 'Test', 'Leitung', 'admin5@test.invalid', 'vollzeit', 40, 30, '2021-01-01'),
  ('e0000000-0000-4000-8000-000000000053', 'Test', 'StaffA', 'a5@test.invalid', 'teilzeit', 30, 25, '2024-01-01'),
  ('e0000000-0000-4000-8000-000000000054', 'Test', 'StaffB', 'b5@test.invalid', 'minijob', 10, 20, '2025-01-01');
insert into public.account_invitations (email, role, employee_id) values
  ('sa5@test.invalid', 'super_admin', 'e0000000-0000-4000-8000-000000000051'),
  ('admin5@test.invalid', 'admin', 'e0000000-0000-4000-8000-000000000052'),
  ('a5@test.invalid', 'staff', 'e0000000-0000-4000-8000-000000000053'),
  ('b5@test.invalid', 'staff', 'e0000000-0000-4000-8000-000000000054');
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000051', 'sa5@test.invalid'), ('a0000000-0000-4000-8000-000000000052', 'admin5@test.invalid'),
  ('a0000000-0000-4000-8000-000000000053', 'a5@test.invalid'), ('a0000000-0000-4000-8000-000000000054', 'b5@test.invalid');

-- -------------------------------------------------------------------------------------
-- S. Structure & cumulative grants (after Step 5)
-- -------------------------------------------------------------------------------------
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname in ('public', 'private', 'audit') and c.relkind = 'r' and not c.relrowsecurity),
  0::bigint, 'S1 RLS enabled on every table');
select set_eq(
  $$select distinct table_name::text collate "default" from information_schema.column_privileges where grantee = 'anon' and table_schema = 'public' and table_name <> 'employment_types' and table_name not in ('recruitment_settings', 'job_vacancies', 'job_applications', 'job_application_notes', 'job_application_events') and table_name not in ('site_content', 'media_assets')$$,
  $$values ('audience_booking_rules'), ('booking_settings'), ('business_settings'), ('holiday_regions'), ('locations'),
           ('opening_exception_hours'), ('opening_exceptions'), ('opening_hours'), ('public_holidays'), ('walk_in_rules'),
           ('service_categories'), ('services'), ('service_prices'), ('employee_public_profiles')$$,
  'S2 anon public tables (cumulative): only published team profiles added');
select is((select count(*) from information_schema.column_privileges where grantee = 'anon' and table_name = 'employee_public_profiles'
            and column_name in ('employee_id', 'consent_at', 'is_visible', 'updated_by', 'updated_at')),
  0::bigint, 'S3 anon cannot read employee ids or consent data of team profiles');
select ok((select count(*) from information_schema.role_table_grants where grantee = 'service_role' and table_schema in ('public', 'private', 'audit')) = 0
      and (select count(*) from information_schema.column_privileges where grantee = 'service_role' and table_schema in ('public', 'private', 'audit')) = 0
      and (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'audit') and has_function_privilege('service_role', p.oid, 'execute') and p.proname not in ('submit_appointment_request', 'submit_job_application', 'finalize_job_application', 'claim_email_batch', 'complete_email')) = 1,
  'S4 service_role: no table grants, only the rate-limit function');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'audit') and has_function_privilege('anon', p.oid, 'execute') and p.proname <> 'cv_upload_allowed'),
  0::bigint, 'S5 anon cannot execute any function');
select set_eq(
  $$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute') and p.proname not in ('appointment_conflicts', 'search_customers', 'customer_duplicates', 'merge_customers', 'anonymize_customer', 'customer_retention_candidates', 'create_appointment', 'appointment_action') and p.proname not in ('search_applications', 'recruitment_stats', 'application_action', 'application_cv_access', 'convert_application_to_employee', 'request_application_erasure', 'erase_application', 'application_retention_candidates', 'application_intake_cleanup') and p.proname not in ('attendance_clock', 'attendance_state', 'request_attendance_correction', 'decide_attendance_correction', 'withdraw_attendance_correction', 'attendance_days', 'working_time_month', 'close_working_time_month', 'reopen_working_time_month', 'add_working_time_adjustment', 'attendance_board', 'attendance_retention_candidates') and p.proname not in ('prepare_payroll', 'prepare_payroll_month', 'set_payroll_overtime', 'submit_payroll', 'approve_payroll', 'return_payroll_to_draft', 'finalize_payroll', 'mark_payroll_exported', 'release_payroll', 'reopen_payroll', 'add_payroll_item', 'approve_payroll_item', 'void_payroll_item', 'approve_commission_agreement', 'commission_preview', 'my_payroll_summaries', 'log_payroll_export') and p.proname not in ('notification_status', 'my_notifications', 'mark_notifications_read', 'set_notification_preference', 'messaging_contacts', 'start_conversation', 'send_message', 'my_conversations', 'mark_conversation_read', 'archive_conversation', 'search_messages', 'save_announcement', 'publish_announcement', 'archive_announcement', 'my_announcements', 'mark_announcement_read', 'email_overview') and p.proname not in ('activate_privacy_notice', 'admin_user_overview', 'set_user_role', 'set_permission_override', 'account_history', 'set_schedule_exception', 'delete_schedule_exception', 'employee_planned_breaks', 'save_service', 'document_access', 'document_access_log', 'delete_employee_document', 'admin_report', 'log_report_export', 'my_payroll_history', 'save_content_draft', 'discard_content_draft', 'publish_content', 'restore_content_version', 'media_overview', 'replace_media_file', 'delete_media', 'storage_usage')$$,
  $$values ('admin_audit_feed'), ('admin_revoke_sessions'), ('audit_account_event'), ('my_access'), ('leave_balance'),
           ('request_leave'), ('record_absence'), ('cancel_leave'), ('decide_leave'), ('set_work_schedule'),
           ('employee_schedule'), ('employee_accounts')$$,
  'S6 authenticated public RPCs (cumulative allow-list)');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'audit') and p.prosecdef
              and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')),
  0::bigint, 'S7 every SECURITY DEFINER function pins search_path');
select results_eq(
  $$select (table_name::text || ':' || privilege_type::text) collate "default" from information_schema.role_table_grants
     where grantee = 'authenticated' and table_schema = 'public' and table_name not in ('customers', 'customer_notes', 'appointments', 'appointment_services', 'appointment_events', 'notification_events') and table_name not in ('recruitment_settings', 'job_vacancies', 'job_applications', 'job_application_notes', 'job_application_events') and table_name not in ('attendance_settings', 'employee_time_profiles', 'attendance_sessions', 'attendance_breaks', 'attendance_corrections', 'working_time_accounts', 'working_time_account_events', 'working_time_adjustments') and table_name not in ('minimum_wage_rates', 'commission_agreements', 'payroll_settings', 'payroll_records', 'payroll_items', 'payroll_events') and table_name not in ('notifications', 'notification_preferences', 'communication_settings', 'conversations', 'conversation_members', 'messages', 'announcements', 'announcement_recipients', 'email_settings', 'email_outbox') and table_name not in ('retention_settings', 'privacy_notice_versions', 'work_schedule_breaks', 'schedule_exception_breaks', 'site_content', 'site_content_versions', 'media_assets')
     order by (table_name::text || ':' || privilege_type::text) collate "C"$$,
  $$values ('absence_types:SELECT'), ('account_invitations:SELECT'), ('audience_booking_rules:SELECT'), ('booking_settings:SELECT'),
           ('business_settings:SELECT'), ('employee_compensation:SELECT'), ('employee_documents:SELECT'),
           ('employee_locations:DELETE'), ('employee_locations:SELECT'), ('employee_notes:SELECT'), ('employee_public_profiles:SELECT'),
           ('employee_services:DELETE'), ('employee_services:SELECT'), ('employees:SELECT'), ('employment_history:SELECT'),
           ('employment_types:SELECT'), ('holiday_regions:SELECT'), ('leave_adjustments:SELECT'), ('leave_entitlements:SELECT'),
           ('leave_requests:SELECT'), ('locations:SELECT'), ('opening_exception_hours:DELETE'), ('opening_exception_hours:SELECT'),
           ('opening_exceptions:DELETE'), ('opening_exceptions:SELECT'), ('opening_hours:DELETE'), ('opening_hours:SELECT'),
           ('permissions:SELECT'), ('profile_permission_overrides:DELETE'), ('profile_permission_overrides:SELECT'), ('profiles:SELECT'),
           ('public_holidays:DELETE'), ('public_holidays:SELECT'), ('role_permissions:DELETE'), ('role_permissions:INSERT'),
           ('role_permissions:SELECT'), ('schedule_exception_shifts:DELETE'), ('schedule_exception_shifts:SELECT'),
           ('schedule_exceptions:DELETE'), ('schedule_exceptions:SELECT'), ('service_categories:SELECT'), ('service_price_history:SELECT'),
           ('service_prices:DELETE'), ('service_prices:SELECT'), ('services:SELECT'), ('walk_in_rules:DELETE'), ('walk_in_rules:SELECT'),
           ('work_schedule_shifts:SELECT'), ('work_schedules:SELECT')$$,
  'S8 authenticated table privileges match the cumulative allow-list exactly (no direct writes to leave requests or schedules)');
select ok(exists (select 1 from storage.buckets where id = 'hr-documents' and not public)
      and exists (select 1 from storage.buckets where id = 'employee-photos' and not public),
  'S9 HR documents and employee photos are PRIVATE buckets');
select is((select count(*) from public.absence_types), 3::bigint, 'S10 absence types seeded from domain.ts (urlaub, krank, sonstiges)');

-- -------------------------------------------------------------------------------------
-- E. Employees, history, termination, profiles, compensation
-- -------------------------------------------------------------------------------------
select ok(exists (select 1 from public.employment_history where employee_id = 'e0000000-0000-4000-8000-000000000053'
                   and changes ? 'contract_hours_week'), 'E1 creating an employee writes the employment history');
select is((select count(*) from public.employee_locations where employee_id = 'e0000000-0000-4000-8000-000000000053'), 1::bigint,
  'E2 the home location is assigned automatically');
select throws_ok($$update public.employees set employment_type = 'erfunden' where id = 'e0000000-0000-4000-8000-000000000053'$$,
  '23503', null, 'E3 only configured employment types are accepted');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000053","role":"authenticated","aal":"aal1"}', true);
select is((select count(*) from public.employees), 1::bigint, 'E4 staff sees only their own employee record');
select is((select count(*) from public.employment_history where employee_id <> 'e0000000-0000-4000-8000-000000000053'), 0::bigint,
  'E5 staff cannot read other employees'' history');
select throws_ok($$insert into public.employee_notes (employee_id, text) values ('e0000000-0000-4000-8000-000000000053', 'Test')$$,
  '42501', null, 'E6 staff cannot write admin notes');

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000052","role":"authenticated","aal":"aal2"}', true);
select lives_ok($$insert into public.employee_notes (employee_id, text) values ('e0000000-0000-4000-8000-000000000053', 'Interne Notiz (Test)')$$,
  'E7 admin with MFA writes an admin note');
select lives_ok($$update public.employees set contract_hours_week = 32 where id = 'e0000000-0000-4000-8000-000000000053'$$,
  'E8 admin changes contractual hours');
select throws_ok($$update public.employees set employment_status = 'terminated' where id = 'e0000000-0000-4000-8000-000000000054'$$,
  '23514', null, 'E9 termination requires an end date');
select lives_ok($$update public.employees set employment_status = 'terminated', employment_end = '2026-12-31', termination_reason = 'Test'
                  where id = 'e0000000-0000-4000-8000-000000000054'$$, 'E10 admin terminates an employment');
select throws_ok($$delete from public.employees where id = 'e0000000-0000-4000-8000-000000000054'$$, '42501', null,
  'E11 employees cannot be deleted (archive instead)');
select lives_ok($$update public.employees set archived_at = now() where id = 'e0000000-0000-4000-8000-000000000054'$$,
  'E12 a terminated employee can be archived');
select throws_ok($$delete from public.employee_locations where employee_id = 'e0000000-0000-4000-8000-000000000053'$$,
  '23514', null, 'E13 the home location cannot be removed');
select throws_ok($$insert into public.employee_public_profiles (employee_id, slug, display_name, is_visible)
                   values ('e0000000-0000-4000-8000-000000000053', 'staff-a', 'Staff A', true)$$,
  '23514', null, 'E14 a team profile cannot be published without documented consent');
select lives_ok($$insert into public.employee_public_profiles (employee_id, slug, display_name)
                  values ('e0000000-0000-4000-8000-000000000053', 'staff-a', 'Staff A')$$,
  'E15 team profile created (hidden by default)');
select lives_ok($$insert into public.employee_compensation (employee_id, valid_from, pay_type, hourly_rate_cents)
                  values ('e0000000-0000-4000-8000-000000000053', '2027-01-01', 'stundenlohn', 1500)$$,
  'E16 compensation version stored (test value only)');
select throws_ok($$insert into public.employee_compensation (employee_id, valid_from, pay_type, monthly_salary_cents)
                   values ('e0000000-0000-4000-8000-000000000053', '2027-06-01', 'festgehalt', 200000)$$,
  '23P01', null, 'E17 overlapping compensation versions are rejected');
reset role;

select ok((select not is_active from public.profiles where id = 'a0000000-0000-4000-8000-000000000054')
      and (select not is_active from public.employees where id = 'e0000000-0000-4000-8000-000000000054'),
  'E18 termination deactivated the employee and the linked login');
select ok(exists (select 1 from public.employment_history where employee_id = 'e0000000-0000-4000-8000-000000000053'
                   and changes -> 'contract_hours_week' ->> 'zu' = '32.0'), 'E19 the hours change is in the employment history');
select throws_ok($$update public.employment_history set reason = 'x'$$, '42501', null, 'E20 employment history is immutable (even for the owner)');

set local role anon;
select is((select count(*) from public.employee_public_profiles), 0::bigint, 'E21 unpublished team profiles are invisible to the public');
select throws_ok('select employee_id from public.employee_public_profiles', '42501', null, 'E22 the public cannot read employee ids');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000053","role":"authenticated","aal":"aal1"}', true);
select is((select count(*) from public.employee_notes), 0::bigint, 'E23 staff never see admin notes about themselves');
select is((select count(*) from public.employee_compensation), 1::bigint, 'E24 staff see their own compensation (payroll.view_own)');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000052","role":"authenticated","aal":"aal1"}', true);
select is((select count(*) from public.employee_compensation), 0::bigint, 'E25 admin without MFA sees no compensation');
reset role;

-- -------------------------------------------------------------------------------------
-- W. Work schedules (staff A: Tue–Fri 09–13 + 14–18, Sat 09–14 with 30 min break)
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000053","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select public.set_work_schedule('e0000000-0000-4000-8000-000000000053', '2027-01-04', '[]')$$,
  '42501', null, 'W1 staff cannot set schedules');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000052","role":"authenticated","aal":"aal2"}', true);
select lives_ok($$select public.set_work_schedule('e0000000-0000-4000-8000-000000000053', '2027-01-04',
  '[{"weekday":2,"starts":"09:00","ends":"13:00"},{"weekday":2,"starts":"14:00","ends":"18:00"},
    {"weekday":3,"starts":"09:00","ends":"13:00"},{"weekday":3,"starts":"14:00","ends":"18:00"},
    {"weekday":4,"starts":"09:00","ends":"13:00"},{"weekday":4,"starts":"14:00","ends":"18:00"},
    {"weekday":5,"starts":"09:00","ends":"13:00"},{"weekday":5,"starts":"14:00","ends":"18:00"},
    {"weekday":6,"starts":"09:00","ends":"14:00","break_minutes":30}]', 'Teilzeitplan')$$,
  'W2 admin sets a weekly schedule with two shifts per day');
select throws_ok($$select public.set_work_schedule('e0000000-0000-4000-8000-000000000054', '2027-01-04',
  '[{"weekday":2,"starts":"09:00","ends":"13:00"},{"weekday":2,"starts":"12:00","ends":"15:00"}]')$$,
  'P0001', null, 'W3 overlapping shifts are rejected');
select throws_ok($$select public.set_work_schedule('e0000000-0000-4000-8000-000000000052', '2027-01-04',
  '[{"weekday":2,"starts":"09:00","ends":"10:00","break_minutes":90}]')$$,
  '23514', null, 'W4 a break longer than the shift is rejected');
select lives_ok($$select public.set_work_schedule('e0000000-0000-4000-8000-000000000053', '2027-09-01',
  '[{"weekday":2,"starts":"10:00","ends":"18:00","break_minutes":30}]', 'Neuer Plan ab September')$$,
  'W5 a new version from a later date');
select throws_ok($$select public.set_work_schedule('e0000000-0000-4000-8000-000000000053', '2027-06-01', '[]')$$,
  'P0001', null, 'W6 inserting a version before an existing later one is refused');
select lives_ok($$insert into public.schedule_exceptions (employee_id, date, is_day_off, note) values ('e0000000-0000-4000-8000-000000000053', '2027-01-19', true, 'frei (Test)')$$,
  'W7 admin records a day off as schedule exception');
reset role;
select results_eq($$select valid_from, valid_to from public.work_schedules where employee_id = 'e0000000-0000-4000-8000-000000000053' order by valid_from$$,
  $$values ('2027-01-04'::date, '2027-08-31'::date), ('2027-09-01'::date, null::date)$$, 'W8 the previous version was closed the day before (history kept)');
select is((select count(*) from private.employee_shifts('e0000000-0000-4000-8000-000000000053', '2027-01-12')), 2::bigint, 'W9 Tuesday has two shifts');
select is((select count(*) from private.employee_shifts('e0000000-0000-4000-8000-000000000053', '2027-01-19')), 0::bigint, 'W10 the exception makes that Tuesday a day off');
select is((select count(*) from private.employee_shifts('e0000000-0000-4000-8000-000000000053', '2027-09-14')), 1::bigint, 'W11 the later version applies from its start date');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000053","role":"authenticated","aal":"aal1"}', true);
select is((select count(*) from public.employee_schedule('e0000000-0000-4000-8000-000000000053', '2027-01-11', '2027-01-17') where starts is not null), 9::bigint,
  'W12 staff read their own week (9 shifts)');
select throws_ok($$select * from public.employee_schedule('e0000000-0000-4000-8000-000000000052', '2027-01-11', '2027-01-17')$$,
  '42501', null, 'W13 staff cannot read another employee''s schedule');

-- -------------------------------------------------------------------------------------
-- L. Leave
-- -------------------------------------------------------------------------------------
select throws_ok($$select public.request_leave('urlaub', '2027-01-12', '2027-01-15')$$, 'P0001', 'KEIN_ANSPRUCH: Für dieses Jahr ist noch kein Urlaubsanspruch hinterlegt.',
  'L1 vacation without an entitlement for that year is refused (no hardcoded statutory value)');
select throws_ok($$insert into public.leave_entitlements (employee_id, year, base_days) values ('e0000000-0000-4000-8000-000000000053', 2027, 99)$$,
  '42501', null, 'L2 staff cannot set their own entitlement');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000052","role":"authenticated","aal":"aal2"}', true);
select lives_ok($$insert into public.leave_entitlements (employee_id, year, base_days, carried_over_days) values ('e0000000-0000-4000-8000-000000000053', 2027, 20, 0)$$,
  'L3 admin sets the 2027 entitlement (test value)');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000053","role":"authenticated","aal":"aal1"}', true);
select lives_ok($$select public.request_leave('urlaub', '2027-01-12', '2027-01-15', 'ganztags', 'Familienbesuch')$$, 'L4 staff requests Tue–Fri vacation');
reset role;
select is((select days from public.leave_requests where starts_on = '2027-01-12'), 4.0, 'L5 Tue–Fri = 4 working days per schedule');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000053","role":"authenticated","aal":"aal1"}', true);
select lives_ok($$select public.request_leave('urlaub', '2027-05-25', '2027-05-28')$$, 'L6 vacation week with a public holiday');
select throws_ok($$select public.request_leave('urlaub', '2027-01-25', '2027-01-25')$$, 'P0001', 'KEINE_ARBEITSTAGE: Im gewählten Zeitraum liegen keine Arbeitstage.',
  'L7 a day without planned shifts (Monday) deducts nothing and is refused');
select throws_ok($$select public.request_leave('urlaub', '2027-01-14', '2027-01-14')$$, 'P0001', 'UEBERSCHNEIDUNG: Für diesen Zeitraum besteht bereits eine Abwesenheit.',
  'L8 overlapping absences are refused');
select lives_ok($$select public.request_leave('urlaub', '2027-01-16', '2027-01-16', 'vormittags')$$, 'L9 half-day vacation');
select throws_ok($$select public.request_leave('urlaub', '2027-02-02', '2027-02-03', 'vormittags')$$, '23514', null,
  'L10 half days only for single days');
select throws_ok($$select public.request_leave('urlaub', '2027-03-02', '2027-04-30')$$, 'P0001', 'NICHT_GENUG_URLAUB: Der verbleibende Urlaubsanspruch reicht nicht aus.',
  'L11 requests above the remaining entitlement are refused');
select throws_ok($$select public.request_leave('urlaub', '2026-01-06', '2026-01-06')$$, 'P0001', 'VERGANGENHEIT: Der Zeitraum liegt in der Vergangenheit.',
  'L12 vacation in the past is refused');
select throws_ok($$select public.request_leave('krank', '2027-02-02', '2027-02-02', 'ganztags', 'Grippe')$$, '22023', null,
  'L13 no diagnosis/notes are stored for sick leave');
select lives_ok($$select public.request_leave('krank', '2027-02-09', '2027-02-10')$$, 'L14 sick report without details');
reset role;
select ok((select status = 'genehmigt' and certificate_received = false and note is null from public.leave_requests where absence_type = 'krank'),
  'L15 sick reports need no approval and carry no note');
select is((select days from public.leave_requests where starts_on = '2027-05-25'), 3.0, 'L16 the public holiday (Fronleichnam) is not deducted');
select is((select days from public.leave_requests where starts_on = '2027-01-16'), 0.5, 'L17 half day = 0.5');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000053","role":"authenticated","aal":"aal1"}', true);
select is((select (public.leave_balance('e0000000-0000-4000-8000-000000000053', 2027) ->> 'remaining_days')::numeric), 12.5,
  'L18 balance: 20 − pending 7.5 = 12.5');
select throws_ok($$select public.decide_leave((select id from public.leave_requests where starts_on = '2027-01-12'), true)$$,
  '42501', null, 'L19 staff cannot approve requests');
select throws_ok($$select public.leave_balance('e0000000-0000-4000-8000-000000000052', 2027)$$, '42501', null,
  'L20 staff cannot read another employee''s balance');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000052","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select public.decide_leave((select id from public.leave_requests where starts_on = '2027-01-12'), true)$$,
  '42501', null, 'L21 admin without MFA cannot approve');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000052","role":"authenticated","aal":"aal2"}', true);
select lives_ok($$select public.decide_leave((select id from public.leave_requests where starts_on = '2027-01-12'), true, 'Gute Erholung')$$,
  'L22 admin with MFA approves');
select throws_ok($$select public.decide_leave((select id from public.leave_requests where starts_on = '2027-05-25'), false)$$,
  '22023', null, 'L23 rejection needs a reason');
select lives_ok($$select public.decide_leave((select id from public.leave_requests where starts_on = '2027-05-25'), false, 'Engpass im Salon')$$,
  'L24 admin rejects with a reason');
select lives_ok($$insert into public.leave_adjustments (employee_id, year, days, reason) values ('e0000000-0000-4000-8000-000000000053', 2027, 2, 'Überstundenausgleich laut Vereinbarung (Test)')$$,
  'L25 audited manual adjustment');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000053","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select public.cancel_leave((select id from public.leave_requests where starts_on = '2027-01-12'))$$,
  'P0001', null, 'L26 staff cannot cancel an approved request themselves');
select lives_ok($$select public.cancel_leave((select id from public.leave_requests where starts_on = '2027-01-16'), 'doch nicht')$$,
  'L27 staff cancel their own pending request');
select is((select (public.leave_balance('e0000000-0000-4000-8000-000000000053', 2027) ->> 'remaining_days')::numeric), 18.0,
  'L28 balance: 20 + 2 adjustment − 4 approved = 18');
select throws_ok($$insert into public.leave_adjustments (employee_id, year, days, reason) values ('e0000000-0000-4000-8000-000000000053', 2027, 10, 'selbst gemacht')$$,
  '42501', null, 'L29 staff cannot adjust their own balance');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000054","role":"authenticated","aal":"aal1"}', true);
select is((select count(*) from public.leave_requests), 0::bigint, 'L30 a terminated (deactivated) account sees no leave data');
select throws_ok($$select public.request_leave('urlaub', '2027-03-02', '2027-03-02')$$, '42501', null,
  'L31 a terminated account cannot request leave');
reset role;
select ok(exists (select 1 from audit.log where table_name = 'public.leave_requests' and action = 'insert' and new_data ->> 'note' = '[redacted]'),
  'L32 leave changes are audited without storing the free-text note');

-- owner maintenance switch (migration 20261204161000)
select throws_ok($$delete from public.employment_history where employee_id = 'e0000000-0000-4000-8000-000000000053'$$,
  '42501', null, 'M1 without the maintenance switch the history cannot be deleted (even by the owner)');
select set_config('app.maintenance_cleanup', 'on', true);
select lives_ok($$delete from public.employment_history where employee_id = 'e0000000-0000-4000-8000-000000000053'$$,
  'M2 the SQL-console owner can delete history only with the transaction-local switch');
select set_config('app.maintenance_cleanup', '', true);

select * from finish();
rollback;
