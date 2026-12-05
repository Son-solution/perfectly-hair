-- =====================================================================================
-- Security + workflow tests for migration 20261204180000_recruitment.sql (Step 7)
-- Same safety model: one transaction, ROLLBACK, refuses to run when any auth user exists.
-- Fixtures: admin a…71, staff a…72, admin a…73 (applications.manage revoked),
--           admin a…74 (employees.manage revoked), admin a…75 (second recruiter).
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

select plan(105);

select set_config('request.jwt.claims', '', true);
insert into public.employees (id, first_name, last_name, email) values
  ('e0000000-0000-4000-8000-000000000071', 'Test', 'Leitung', 'admin7@test.invalid'),
  ('e0000000-0000-4000-8000-000000000072', 'Test', 'Staff', 'staff7@test.invalid'),
  ('e0000000-0000-4000-8000-000000000073', 'Test', 'OhneBewerbung', 'admin7b@test.invalid'),
  ('e0000000-0000-4000-8000-000000000074', 'Test', 'OhnePersonal', 'admin7c@test.invalid'),
  ('e0000000-0000-4000-8000-000000000075', 'Test', 'Zweite', 'admin7d@test.invalid');
insert into public.account_invitations (email, role, employee_id) values
  ('admin7@test.invalid', 'admin', 'e0000000-0000-4000-8000-000000000071'),
  ('staff7@test.invalid', 'staff', 'e0000000-0000-4000-8000-000000000072'),
  ('admin7b@test.invalid', 'admin', 'e0000000-0000-4000-8000-000000000073'),
  ('admin7c@test.invalid', 'admin', 'e0000000-0000-4000-8000-000000000074'),
  ('admin7d@test.invalid', 'admin', 'e0000000-0000-4000-8000-000000000075');
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000071', 'admin7@test.invalid'), ('a0000000-0000-4000-8000-000000000072', 'staff7@test.invalid'),
  ('a0000000-0000-4000-8000-000000000073', 'admin7b@test.invalid'), ('a0000000-0000-4000-8000-000000000074', 'admin7c@test.invalid'),
  ('a0000000-0000-4000-8000-000000000075', 'admin7d@test.invalid');
insert into public.profile_permission_overrides (profile_id, permission, effect, reason) values
  ('a0000000-0000-4000-8000-000000000073', 'applications.manage', 'revoke', 'Test: kein Zugriff auf Bewerbungen'),
  ('a0000000-0000-4000-8000-000000000074', 'employees.manage', 'revoke', 'Test: keine Personalverwaltung');

create temporary table t (k text primary key, v text) on commit drop;
grant all on t to anon, authenticated, service_role;

-- vacancies (fixtures as owner; creation by a recruiter is tested in V)
insert into public.job_vacancies (id, title, description, employment_type, status) values
  ('f0000000-0000-4000-8000-000000000001', 'Friseur/in (Test)', 'Testbeschreibung', 'vollzeit', 'veroeffentlicht'),
  ('f0000000-0000-4000-8000-000000000002', 'Entwurf (Test)', '', null, 'entwurf'),
  ('f0000000-0000-4000-8000-000000000003', 'Zukunft (Test)', '', null, 'veroeffentlicht');
update public.job_vacancies set published_at = current_date + 30 where id = 'f0000000-0000-4000-8000-000000000003';
insert into public.job_vacancies (id, title, status, published_at, deadline) values
  ('f0000000-0000-4000-8000-000000000004', 'Abgelaufen (Test)', 'veroeffentlicht', current_date - 20, current_date - 1);

-- -------------------------------------------------------------------------------------
-- S. Structure & cumulative grants (after Step 7)
-- -------------------------------------------------------------------------------------
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname in ('public', 'private', 'audit') and c.relkind = 'r' and not c.relrowsecurity), 0::bigint, 'S1 RLS on every table');
select set_eq($$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname in ('public', 'private', 'audit') and has_function_privilege('service_role', p.oid, 'execute') and p.proname not in ('claim_email_batch', 'complete_email')$$,
  $$values ('auth_rate_limit_hit'), ('submit_appointment_request'), ('submit_job_application'), ('finalize_job_application')$$,
  'S2 the secret key may execute exactly the rate limiter and the two public submission RPC pairs');
select set_eq($$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname in ('public', 'private', 'audit') and has_function_privilege('anon', p.oid, 'execute')$$,
  $$values ('cv_upload_allowed')$$, 'S3 anon executes only the upload-slot check (private schema, not exposed by the API)');
select set_eq($$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute') and p.proname not in ('attendance_clock', 'attendance_state', 'request_attendance_correction', 'decide_attendance_correction', 'withdraw_attendance_correction', 'attendance_days', 'working_time_month', 'close_working_time_month', 'reopen_working_time_month', 'add_working_time_adjustment', 'attendance_board', 'attendance_retention_candidates') and p.proname not in ('prepare_payroll', 'prepare_payroll_month', 'set_payroll_overtime', 'submit_payroll', 'approve_payroll', 'return_payroll_to_draft', 'finalize_payroll', 'mark_payroll_exported', 'release_payroll', 'reopen_payroll', 'add_payroll_item', 'approve_payroll_item', 'void_payroll_item', 'approve_commission_agreement', 'commission_preview', 'my_payroll_summaries', 'log_payroll_export') and p.proname not in ('notification_status', 'my_notifications', 'mark_notifications_read', 'set_notification_preference', 'messaging_contacts', 'start_conversation', 'send_message', 'my_conversations', 'mark_conversation_read', 'archive_conversation', 'search_messages', 'save_announcement', 'publish_announcement', 'archive_announcement', 'my_announcements', 'mark_announcement_read', 'email_overview') and p.proname not in ('activate_privacy_notice', 'admin_user_overview', 'set_user_role', 'set_permission_override', 'account_history', 'set_schedule_exception', 'delete_schedule_exception', 'employee_planned_breaks', 'save_service', 'document_access', 'document_access_log', 'delete_employee_document', 'admin_report', 'log_report_export', 'my_payroll_history', 'save_content_draft', 'discard_content_draft', 'publish_content', 'restore_content_version', 'media_overview', 'replace_media_file', 'delete_media', 'storage_usage')$$,
  $$values ('admin_audit_feed'), ('admin_revoke_sessions'), ('audit_account_event'), ('my_access'), ('leave_balance'), ('request_leave'),
           ('record_absence'), ('cancel_leave'), ('decide_leave'), ('set_work_schedule'), ('employee_schedule'), ('employee_accounts'),
           ('appointment_conflicts'), ('search_customers'), ('customer_duplicates'), ('merge_customers'), ('anonymize_customer'),
           ('customer_retention_candidates'), ('create_appointment'), ('appointment_action'),
           ('search_applications'), ('recruitment_stats'), ('application_action'), ('application_cv_access'),
           ('convert_application_to_employee'), ('request_application_erasure'), ('erase_application'),
           ('application_retention_candidates'), ('application_intake_cleanup')$$,
  'S4 authenticated public RPCs (cumulative allow-list)');
select set_eq($$select (table_name::text || ':' || privilege_type::text) collate "default" from information_schema.role_table_grants
                where grantee = 'authenticated' and table_schema = 'public'
                  and table_name in ('job_applications', 'job_application_events', 'job_application_notes')$$,
  $$values ('job_applications:SELECT'), ('job_application_events:SELECT'), ('job_application_notes:SELECT')$$,
  'S5 applications and history are written only through RPCs');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'audit') and p.prosecdef
              and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')), 0::bigint, 'S6 SECURITY DEFINER pins search_path');
select ok((select not public and file_size_limit = 5242880 and allowed_mime_types = array['application/pdf'] from storage.buckets where id = 'applications'),
  'S7 CV bucket is private, PDF only, 5 MB');
select is((select count(*) from information_schema.column_privileges where grantee = 'anon' and table_schema = 'private'), 0::bigint,
  'S8 anon has no column or table privilege in the private schema');
select set_eq($$select distinct table_name::text collate "default" from information_schema.column_privileges where grantee = 'anon' and table_schema = 'public' and table_name not in ('site_content', 'media_assets')$$,
  $$values ('audience_booking_rules'), ('booking_settings'), ('business_settings'), ('holiday_regions'), ('locations'),
           ('opening_exception_hours'), ('opening_exceptions'), ('opening_hours'), ('public_holidays'), ('walk_in_rules'),
           ('service_categories'), ('services'), ('service_prices'), ('employee_public_profiles'),
           ('employment_types'), ('recruitment_settings'), ('job_vacancies')$$,
  'S8b anon public tables (cumulative): vacancies, form state and employment-type labels added');
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok('select * from public.job_applications', '42501', null, 'S9 the public cannot read applications');
select results_eq('select title from public.job_vacancies order by title', $$values ('Friseur/in (Test)'::text)$$,
  'S10 the public sees only published, current vacancies (no draft, future or expired ones)');
select throws_ok('select created_by from public.job_vacancies', '42501', null, 'S11 the public cannot read internal vacancy columns');
select is((select privacy_notice_version from public.recruitment_settings), null, 'S12 public form state readable; privacy notice not configured yet');
select is((select count(*) from storage.objects where bucket_id = 'applications'), 0::bigint, 'S13 the public cannot list CV files');
reset role;

-- -------------------------------------------------------------------------------------
-- V. Vacancies
-- -------------------------------------------------------------------------------------
select is((select published_at from public.job_vacancies where id = 'f0000000-0000-4000-8000-000000000001'), private.salon_today(),
  'V1 publishing sets the publication date (salon time)');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
select lives_ok($$insert into public.job_vacancies (title, description, requirements, employment_type) values ('Auszubildende/r (Test)', 'Text', 'Freude am Handwerk', 'ausbildung')$$,
  'V0 recruiter with MFA creates a vacancy (draft by default)');
select lives_ok($$update public.job_vacancies set status = 'veroeffentlicht' where title = 'Auszubildende/r (Test)'$$,
  'V0b recruiter publishes it (publication date set by the trigger, regression 181000)');
select is((select published_at from public.job_vacancies where title = 'Auszubildende/r (Test)'), (now() at time zone 'Europe/Berlin')::date, 'V0c … publication date = today (salon time)');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000072","role":"authenticated","aal":"aal1"}', true);
select is((select count(*) from public.job_vacancies where status = 'entwurf'), 0::bigint, 'V2 staff do not see drafts');
select throws_ok($$insert into public.job_vacancies (title) values ('Staff-Stelle')$$, '42501', null, 'V3 staff cannot create vacancies');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$insert into public.job_vacancies (title) values ('Ohne MFA')$$, '42501', null, 'V4 admin without MFA cannot create vacancies');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
delete from public.job_vacancies where id = 'f0000000-0000-4000-8000-000000000001';
select is((select count(*) from public.job_vacancies where id = 'f0000000-0000-4000-8000-000000000001'), 1::bigint,
  'V5 a published vacancy cannot be deleted (only drafts)');
reset role;

-- -------------------------------------------------------------------------------------
-- P. Public submission (as the server calls it with the secret key)
-- -------------------------------------------------------------------------------------
set local role service_role;
select throws_ok($$select public.submit_job_application('{"vacancy_id":"f0000000-0000-4000-8000-000000000001","first_name":"Erika","last_name":"Bewerberin",
  "email":"erika@test.invalid","phone":"0611 123456","privacy_version":"2026-12"}')$$, 'P0001', 'BEWERBUNG_DISABLED',
  'P1 submissions are refused while no privacy-notice version is configured');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
update public.recruitment_settings set privacy_notice_version = '2026-12';
reset role;
set local role service_role;
select throws_ok($$select public.submit_job_application('{"vacancy_id":"f0000000-0000-4000-8000-000000000001","first_name":"Erika","last_name":"Bewerberin",
  "email":"erika@test.invalid","phone":"0611 123456","privacy_version":"2026-01"}')$$, 'P0001', 'BEWERBUNG_PRIVACY_OUTDATED',
  'P2 an outdated privacy-notice version is refused');
insert into t select 'erika', public.submit_job_application('{"vacancy_id":"f0000000-0000-4000-8000-000000000001","first_name":"Erika","last_name":"Bewerberin",
  "email":"Erika@Test.invalid","phone":"0611 123456","employment":"Vollzeit","experience":"3–5 Jahre","message":"Hallo","privacy_version":"2026-12"}')::text;
select is((select v::jsonb ->> 'status' from t where k = 'erika'), 'created', 'P3 application without CV is stored');
select is((public.submit_job_application('{"vacancy_id":"f0000000-0000-4000-8000-000000000001","first_name":"Erika","last_name":"Bewerberin",
  "email":"erika@test.invalid","phone":"0611 123456","privacy_version":"2026-12"}') ->> 'reference'),
  (select v::jsonb ->> 'reference' from t where k = 'erika'), 'P4 duplicate submission returns the existing reference');
select throws_ok($$select public.submit_job_application('{"vacancy_id":"f0000000-0000-4000-8000-000000000002","first_name":"Max","last_name":"Test",
  "email":"max@test.invalid","phone":"0611 999999","privacy_version":"2026-12"}')$$, 'P0001', 'BEWERBUNG_VACANCY_CLOSED', 'P5 drafts cannot receive applications');
select throws_ok($$select public.submit_job_application('{"vacancy_id":"f0000000-0000-4000-8000-000000000004","first_name":"Max","last_name":"Test",
  "email":"max@test.invalid","phone":"0611 999999","privacy_version":"2026-12"}')$$, 'P0001', 'BEWERBUNG_VACANCY_CLOSED', 'P6 expired vacancies cannot receive applications');
reset role;
update public.recruitment_settings set unsolicited_enabled = false;
set local role service_role;
select throws_ok($$select public.submit_job_application('{"first_name":"Max","last_name":"Test","email":"max@test.invalid","phone":"0611 999999","privacy_version":"2026-12"}')$$,
  'P0001', 'BEWERBUNG_NO_UNSOLICITED', 'P7 unsolicited applications only when enabled');
reset role;
update public.recruitment_settings set unsolicited_enabled = true;
set local role service_role;
select throws_ok($$select public.submit_job_application('{"first_name":"Max","last_name":"Test","email":"max@test.invalid","phone":"0611 999999",
  "privacy_version":"2026-12","keep_on_file":true}')$$, 'P0001', 'BEWERBUNG_KEEP_NOT_OFFERED', 'P8 longer retention consent only when offered');
insert into t select 'max', public.submit_job_application('{"first_name":"Max","last_name":"Initiativ","email":"max@test.invalid","phone":"0611 999999","privacy_version":"2026-12"}')::text;
insert into t select 'cv', public.submit_job_application(('{"vacancy_id":"f0000000-0000-4000-8000-000000000001","first_name":"Clara","last_name":"Lebenslauf",
  "email":"clara@test.invalid","phone":"0611 777777","privacy_version":"2026-12","has_cv":true,"cv_size":2048,"cv_scan":"ungeprueft","cv_sha256":"'
  || repeat('ab', 32) || '"}')::jsonb)::text;
reset role;
select ok((select title = 'Initiativbewerbung' from (select vacancy_title as title from public.job_applications where last_name = 'Initiativ') x),
  'P9 unsolicited application gets the title "Initiativbewerbung"');
select ok((select v::jsonb ->> 'status' = 'upload' and v::jsonb ->> 'path' ~ ('^' || (v::jsonb ->> 'id') || '/[0-9a-f]{32}\.pdf$') from t where k = 'cv'),
  'P10 CV submission reserves a random path <application>/<random>.pdf');
select ok((select legal_basis = 'vertragsanbahnung' and privacy_notice_version = '2026-12' and email = 'erika@test.invalid' and keep_on_file_consent_at is null
             from public.job_applications where last_name = 'Bewerberin'),
  'P11 legal basis + privacy version stored, e-mail normalised, no optional consent by default');
select ok((select count(*) = 1 and bool_and(payload::text not like '%erika%' and payload::text not like '%0611%')
             from public.notification_events where kind = 'application_received' and application_id = (select id from public.job_applications where last_name = 'Bewerberin')),
  'P12 notification event prepared without personal data');

-- upload as the anonymous role into the reserved slot
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$insert into storage.objects (bucket_id, name, metadata) values ('applications', 'fremd/' || md5(random()::text) || '.pdf', '{"size":2048,"mimetype":"application/pdf"}')$$,
  '42501', null, 'P13 anon cannot upload to an unreserved path');
select lives_ok($$insert into storage.objects (bucket_id, name, metadata) select 'applications', v::jsonb ->> 'path', '{"size":2048,"mimetype":"application/pdf"}' from t where k = 'cv'$$,
  'P14 anon can upload exactly into the reserved slot');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
select is((select count(*) from public.job_applications where last_name = 'Lebenslauf'), 0::bigint, 'P15 an incomplete submission is invisible in the dashboard');
reset role;
set local role service_role;
select throws_ok($$select public.finalize_job_application((select (v::jsonb ->> 'id')::uuid from t where k = 'cv'), gen_random_uuid(), true)$$,
  'P0001', 'BEWERBUNG_NOT_FOUND', 'P16 finalising needs the slot token');
select is((select public.finalize_job_application((v::jsonb ->> 'id')::uuid, (v::jsonb ->> 'token')::uuid, true) ->> 'status' from t where k = 'cv'),
  'created', 'P17 finalising verifies the stored object (size + type) and completes the application');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$insert into storage.objects (bucket_id, name, metadata) select 'applications', v::jsonb ->> 'path', '{"size":1,"mimetype":"application/pdf"}' from t where k = 'cv'$$,
  '42501', null, 'P18 a used slot cannot be reused for another file');
reset role;
set local role service_role;
insert into t select 'cv2', public.submit_job_application(('{"first_name":"Dora","last_name":"Abbruch","email":"dora@test.invalid","phone":"0611 555555",
  "privacy_version":"2026-12","has_cv":true,"cv_size":4096,"cv_scan":"ungeprueft","cv_sha256":"' || repeat('cd', 32) || '"}')::jsonb)::text;
select is((select public.finalize_job_application((v::jsonb ->> 'id')::uuid, (v::jsonb ->> 'token')::uuid, false) ->> 'status' from t where k = 'cv2'),
  'aborted', 'P19 a failed upload is reported back');
reset role;
select is((select count(*) from public.job_applications where last_name = 'Abbruch'), 0::bigint, 'P20 failed upload without stored file leaves no record behind');

-- -------------------------------------------------------------------------------------
-- A. Dashboard access + workflow
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000072","role":"authenticated","aal":"aal1"}', true);
select is((select count(*) from public.job_applications) + (select count(*) from public.job_application_events)
          + (select count(*) from public.job_application_notes), 0::bigint, 'A1 staff see no applications, history or notes');
select is((select count(*) from public.notification_events where application_id is not null), 0::bigint, 'A2 staff see no application notifications');
select throws_ok($$select public.application_action((select id from public.job_applications limit 1), 'status', '{"status":"in_pruefung"}')$$,
  '42501', null, 'A3 staff cannot change applications');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000073","role":"authenticated","aal":"aal2"}', true);
select is((select count(*) from public.search_applications()), 0::bigint, 'A4 admin with applications.manage revoked sees nothing');
select is(public.recruitment_stats(), null, 'A5 … and gets no statistics');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal1"}', true);
select is((select count(*) from public.job_applications), 0::bigint, 'A6 recruiter without MFA sees nothing');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
select is((select count(*) from public.job_applications), 3::bigint, 'A7 recruiter with MFA sees the complete applications');
select ok((select total = 1 and last_name = 'Bewerberin' from public.search_applications('erika')), 'A8 search finds by name/e-mail with total');
select is((select count(*) from public.search_applications(null, null, 'initiativ')), 1::bigint, 'A9 filter: unsolicited applications');
select throws_ok($$update public.job_applications set status = 'angenommen'$$, '42501', null, 'A10 no direct status writes');
select lives_ok($$select public.application_action((select id from public.job_applications where last_name = 'Bewerberin'), 'status', '{"status":"in_pruefung"}')$$,
  'A11 status new → under review');
select ok((select from_status = 'neu' and to_status = 'in_pruefung' and actor_id = 'a0000000-0000-4000-8000-000000000071'
             from public.job_application_events where action = 'status' and application_id = (select id from public.job_applications where last_name = 'Bewerberin')),
  'A12 status history records who, from and to');
select throws_ok($$select public.application_action((select id from public.job_applications where last_name = 'Initiativ'), 'status', '{"status":"angenommen"}')$$,
  'P0001', 'UEBERGANG: Dieser Statuswechsel ist nicht möglich.', 'A13 invalid transition (new → accepted) is refused');
select throws_ok($$select public.application_action((select id from public.job_applications where last_name = 'Initiativ'), 'interview', '{"date":"2020-01-01","time":"10:00"}')$$,
  'P0001', 'TERMIN: Der Gesprächstermin liegt in der Vergangenheit.', 'A14 interviews cannot be planned in the past');
select lives_ok($$select public.application_action((select id from public.job_applications where last_name = 'Initiativ'), 'interview', '{"date":"2027-02-02","time":"10:30","note":"im Salon"}')$$,
  'A15 interview planned');
select ok((select status = 'gespraech' and interview_at = '2027-02-02 09:30:00+00' from public.job_applications where last_name = 'Initiativ'),
  'A16 interview moves the status to "Gespräch" (10:30 Berlin = 09:30 UTC)');
select lives_ok($$insert into public.job_application_notes (application_id, text) select id, 'Sehr gutes Gespräch' from public.job_applications where last_name = 'Initiativ'$$,
  'A17 recruiter adds a restricted note');
select ok((select count(*) >= 2 from public.notification_events where kind = 'application_status_changed'), 'A18 status changes prepare notification events');
select ok((public.recruitment_stats() -> 'by_status' ->> 'gespraech')::int = 1 and (public.recruitment_stats() ->> 'open_vacancies')::int = 2,
  'A19 real statistics (by status, open vacancies)');
reset role;
select throws_ok($$update public.job_application_events set note = 'x'$$, '42501', null, 'A20 history is immutable (update)');
select throws_ok($$delete from public.job_application_events$$, '42501', null, 'A21 history is immutable (delete)');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000072","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$insert into public.job_application_notes (application_id, text) values ((select id from public.job_applications limit 1), 'Staff-Notiz')$$,
  '42501', null, 'A22 staff cannot write recruitment notes');
reset role;

-- -------------------------------------------------------------------------------------
-- D. CV access
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000075","role":"authenticated","aal":"aal2"}', true);
select is((select count(*) from storage.objects where bucket_id = 'applications'), 0::bigint, 'D1 a recruiter cannot read CVs directly without a logged access');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
select is(public.application_cv_access((select id from public.job_applications where last_name = 'Lebenslauf')), (select v::jsonb ->> 'path' from t where k = 'cv'),
  'D2 logged access returns the private path');
select is((select count(*) from storage.objects where bucket_id = 'applications'), 1::bigint, 'D3 … and allows exactly that read for 2 minutes');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000075","role":"authenticated","aal":"aal2"}', true);
select is((select count(*) from storage.objects where bucket_id = 'applications'), 0::bigint, 'D4 the grant is personal (another recruiter still sees nothing)');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000072","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select public.application_cv_access((select (v::jsonb ->> 'id')::uuid from t where k = 'cv'))$$, '42501', null, 'D5 staff cannot open CVs');
reset role;
select ok((select count(*) = 1 from audit.access_log where action = 'cv_download' and actor_id = 'a0000000-0000-4000-8000-000000000071'),
  'D6 every CV access is recorded in the access log');
update public.job_applications set cv_scan_status = 'verdaechtig' where last_name = 'Lebenslauf';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
select throws_ok($$select public.application_cv_access((select id from public.job_applications where last_name = 'Lebenslauf'))$$, 'P0001', null,
  'D7 a quarantined CV cannot be opened');
select throws_ok($$select public.application_action((select id from public.job_applications where last_name = 'Lebenslauf'), 'cv_release', '{}')$$, '22023', null,
  'D8 releasing a quarantined CV needs a reason');
select lives_ok($$select public.application_action((select id from public.job_applications where last_name = 'Lebenslauf'), 'cv_release', '{"note":"Manuell geprüft, unbedenklich"}')$$,
  'D9 release with reason (audited)');
select ok(not private.cv_delete_allowed((select v::jsonb ->> 'path' from t where k = 'cv')), 'D10 a live CV can never be deleted directly');
reset role;

-- -------------------------------------------------------------------------------------
-- C. Conversion to an employee
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
select throws_ok($$select public.convert_application_to_employee((select id from public.job_applications where last_name = 'Bewerberin'), '{"confirm":true}')$$,
  'P0001', 'UEBERNAHME: Nur angenommene Bewerbungen können übernommen werden.', 'C1 only accepted applicants can be converted');
select public.application_action((select id from public.job_applications where last_name = 'Bewerberin'), 'status', '{"status":"angenommen"}');
select throws_ok($$select public.convert_application_to_employee((select id from public.job_applications where last_name = 'Bewerberin'), '{}')$$,
  'P0001', 'BESTAETIGUNG: Bitte die Übernahme ausdrücklich bestätigen.', 'C2 explicit confirmation required');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000074","role":"authenticated","aal":"aal2"}', true);
select throws_ok($$select public.convert_application_to_employee((select id from public.job_applications where last_name = 'Bewerberin'), '{"confirm":true}')$$,
  '42501', null, 'C3 conversion also needs employees.manage');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
insert into t select 'emp', public.convert_application_to_employee((select id from public.job_applications where last_name = 'Bewerberin'), '{"confirm":true,"employment_start":"2027-03-01"}')::text;
reset role;
select ok((select e.first_name = 'Erika' and e.email = 'erika@test.invalid' and e.position = 'Friseur/in (Test)' and e.employment_type = 'vollzeit'
               and e.employment_start = '2027-03-01'
             from public.employees e where e.id = (select v::uuid from t where k = 'emp')),
  'C4 employee created with the minimum data (name, contact, position, type, start)');
select is((select (select count(*) from public.employee_notes where employee_id = (select v::uuid from t where k = 'emp'))
                + (select count(*) from public.employee_documents where employee_id = (select v::uuid from t where k = 'emp'))
                + (select count(*) from public.profiles where employee_id = (select v::uuid from t where k = 'emp'))), 0::bigint,
  'C5 no notes, documents or login account are created automatically');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
select throws_ok($$select public.convert_application_to_employee((select id from public.job_applications where last_name = 'Bewerberin'), '{"confirm":true}')$$,
  'P0001', 'UEBERNAHME: Diese Bewerbung wurde bereits übernommen.', 'C6 no duplicate conversion');
select throws_ok($$select public.application_action((select id from public.job_applications where last_name = 'Bewerberin'), 'status', '{"status":"zurueckgezogen"}')$$,
  'P0001', 'UEBERGANG: Bereits als Mitarbeiter übernommen.', 'C7 a converted application cannot be withdrawn');
reset role;
-- second applicant with an e-mail that already belongs to an employee
set local role service_role;
select public.submit_job_application('{"first_name":"Test","last_name":"Doppelt","email":"staff7@test.invalid","phone":"0611 444444","privacy_version":"2026-12"}');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
select public.application_action((select id from public.job_applications where last_name = 'Doppelt'), 'status', '{"status":"in_pruefung"}');
select public.application_action((select id from public.job_applications where last_name = 'Doppelt'), 'status', '{"status":"angenommen"}');
select throws_ok($$select public.convert_application_to_employee((select id from public.job_applications where last_name = 'Doppelt'), '{"confirm":true}')$$,
  'P0001', 'UEBERNAHME: Es gibt bereits einen Mitarbeiter mit dieser E-Mail-Adresse.', 'C8 no second employee for an existing e-mail');
reset role;
select ok((select count(*) = 1 from audit.log where action = 'application_converted' and record_id = (select id::text from public.job_applications where last_name = 'Bewerberin')),
  'C9 conversion is audited');

-- -------------------------------------------------------------------------------------
-- R. Retention + erasure
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
select public.application_action((select id from public.job_applications where last_name = 'Initiativ'), 'status', '{"status":"abgelehnt"}');
reset role;
update public.job_applications set decided_at = now() - interval '7 months' where last_name = 'Initiativ';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
select ok((select count(*) = 1 and bool_and(not period_approved) from public.application_retention_candidates(6)),
  'R1 retention report lists the rejected application (proposal period, not approved)');
select is((select count(*) from public.job_applications where last_name = 'Initiativ'), 1::bigint, 'R2 nothing is deleted automatically');
reset role;
update public.recruitment_settings set keep_on_file_months = 24;
update public.job_applications set keep_on_file_consent_at = now() - interval '8 months' where last_name = 'Initiativ';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
select is((select count(*) from public.application_retention_candidates(6)), 0::bigint, 'R3 optional consent extends the period (24 months)');
select lives_ok($$select public.application_action((select id from public.job_applications where last_name = 'Initiativ'), 'consent_withdraw')$$, 'R4 consent can be withdrawn');
select is((select count(*) from public.application_retention_candidates(6)), 1::bigint, 'R5 after withdrawal the normal period applies again');
select throws_ok($$select public.erase_application((select id from public.job_applications where last_name = 'Initiativ'))$$, '22023', null,
  'R6 erasure needs an explicit request first');
select throws_ok($$select public.request_application_erasure((select id from public.job_applications where last_name = 'Initiativ'), 'x')$$, '22023', null,
  'R7 erasure request needs a reason');
select is(public.request_application_erasure((select id from public.job_applications where last_name = 'Initiativ'), 'Löschfrist abgelaufen (Test)'), null,
  'R8 request without stored file returns no path');
insert into t select 'erased', id::text from public.job_applications where last_name = 'Initiativ';
select lives_ok($$select public.erase_application((select v::uuid from t where k = 'erased'))$$, 'R9 authorised erasure');
reset role;
select is((select (select count(*) from public.job_applications where id = (select v::uuid from t where k = 'erased'))
                + (select count(*) from public.job_application_notes where application_id = (select v::uuid from t where k = 'erased'))
                + (select count(*) from public.job_application_events where application_id = (select v::uuid from t where k = 'erased'))
                + (select count(*) from public.notification_events where application_id = (select v::uuid from t where k = 'erased'))), 0::bigint,
  'R10 erasure removes application, notes, history and notifications');
select ok((select count(*) >= 1 and bool_and(coalesce(old_data::text, '') || coalesce(new_data::text, '') not similar to '%(max@test|999999|"Initiativ")%')
             from audit.log where table_name = 'public.job_applications' and record_id = (select v from t where k = 'erased')),
  'R11 the audit trail keeps no personal values of the erased applicant');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
select is(public.request_application_erasure((select id from public.job_applications where last_name = 'Lebenslauf'), 'Bewerbung zurückgezogen (Test)'),
  (select v::jsonb ->> 'path' from t where k = 'cv'), 'R12 request with stored file returns the path to delete');
select ok(private.cv_delete_allowed((select v::jsonb ->> 'path' from t where k = 'cv')), 'R13 … and allows deleting exactly that file');
select throws_ok($$select public.erase_application((select id from public.job_applications where last_name = 'Lebenslauf'))$$, 'P0001', null,
  'R14 the record is kept while the file still exists (no orphaned file)');
select throws_ok($$select public.application_cv_access((select id from public.job_applications where last_name = 'Lebenslauf'))$$, '22023', null,
  'R15 a CV marked for erasure is no longer opened');
reset role;

-- -------------------------------------------------------------------------------------
-- I. Intake clean-up + settings
-- -------------------------------------------------------------------------------------
set local role service_role;
insert into t select 'stale', public.submit_job_application(('{"first_name":"Emil","last_name":"Haengt","email":"emil@test.invalid","phone":"0611 333333",
  "privacy_version":"2026-12","has_cv":true,"cv_size":1000,"cv_scan":"ungeprueft","cv_sha256":"' || repeat('ef', 32) || '"}')::jsonb)::text;
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
insert into storage.objects (bucket_id, name, metadata) select 'applications', v::jsonb ->> 'path', '{"size":1000,"mimetype":"application/pdf"}' from t where k = 'stale';
reset role;
update public.job_applications set received_at = now() - interval '2 hours' where last_name = 'Haengt';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
select ok((public.application_intake_cleanup() -> 'delete_paths') ? (select v::jsonb ->> 'path' from t where k = 'stale'),
  'I1 a hanging submission (upload never finalised) is aborted and its file offered for deletion');
select ok(private.cv_delete_allowed((select v::jsonb ->> 'path' from t where k = 'stale')), 'I2 … deletion of that orphan is allowed');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000072","role":"authenticated","aal":"aal1"}', true);
select throws_ok('select public.application_intake_cleanup()', '42501', null, 'I3 staff cannot run the clean-up');
update public.recruitment_settings set retention_months = 1;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000071","role":"authenticated","aal":"aal2"}', true);
select is((select retention_months from public.recruitment_settings), null::int, 'I4 staff cannot change recruitment settings');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select is((select privacy_notice_version from public.booking_settings limit 1), null, 'I5 appointment form: privacy-notice version readable, not configured');
reset role;

-- person references (fix 20261204191000)
select lives_ok($$delete from auth.users where id = 'a0000000-0000-4000-8000-000000000071'$$, 'F1 deleting a recruiter with application history works');
select ok((select count(*) >= 1 and bool_and(actor_id is null) from public.job_application_events where action = 'status'), 'F2 the history stays, the actor reference is emptied');

select * from finish();
rollback;
