-- =====================================================================================
-- Security + calculation tests for migration 20261204190000_attendance.sql (Step 8)
-- Same safety model: one transaction, ROLLBACK, refuses to run when any auth user exists.
-- Fixtures: admin a…81 (e…81), staff A a…82 (e…82, Tue–Sat 09–18, 60 min planned break),
--           staff B a…83, admin a…84 (second admin), staff a…85 (suspended later).
-- Past days only (corrections into the future are refused):
--   2026-10-03 Sat = public holiday (Hessen), 2026-10-25 Sun = end of summer time,
--   2026-11-17…21 Tue–Sat, 2026-11-24…26 absences.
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

select plan(100);

select set_config('request.jwt.claims', '', true);
insert into public.employees (id, first_name, last_name, email) values
  ('e0000000-0000-4000-8000-000000000081', 'Test', 'Leitung', 'admin8@test.invalid'),
  ('e0000000-0000-4000-8000-000000000082', 'Test', 'StaffA', 'a8@test.invalid'),
  ('e0000000-0000-4000-8000-000000000083', 'Test', 'StaffB', 'b8@test.invalid'),
  ('e0000000-0000-4000-8000-000000000084', 'Test', 'Zweite', 'admin8b@test.invalid'),
  ('e0000000-0000-4000-8000-000000000085', 'Test', 'Ruhend', 'c8@test.invalid');
insert into public.account_invitations (email, role, employee_id) values
  ('admin8@test.invalid', 'admin', 'e0000000-0000-4000-8000-000000000081'),
  ('a8@test.invalid', 'staff', 'e0000000-0000-4000-8000-000000000082'),
  ('b8@test.invalid', 'staff', 'e0000000-0000-4000-8000-000000000083'),
  ('admin8b@test.invalid', 'admin', 'e0000000-0000-4000-8000-000000000084'),
  ('c8@test.invalid', 'staff', 'e0000000-0000-4000-8000-000000000085');
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000081', 'admin8@test.invalid'), ('a0000000-0000-4000-8000-000000000082', 'a8@test.invalid'),
  ('a0000000-0000-4000-8000-000000000083', 'b8@test.invalid'), ('a0000000-0000-4000-8000-000000000084', 'admin8b@test.invalid'),
  ('a0000000-0000-4000-8000-000000000085', 'c8@test.invalid');
-- the managing admin also works in the salon: per-user grant to record own time (owner decision)
insert into public.profile_permission_overrides (profile_id, permission, effect, reason) values
  ('a0000000-0000-4000-8000-000000000081', 'attendance.track_own', 'grant', 'Leitung arbeitet im Salon mit');
insert into public.leave_requests (employee_id, absence_type, starts_on, ends_on, day_part, days, status) values
  ('e0000000-0000-4000-8000-000000000082', 'urlaub',    '2026-11-24', '2026-11-24', 'ganztags',   1,   'genehmigt'),
  ('e0000000-0000-4000-8000-000000000082', 'sonstiges', '2026-11-25', '2026-11-25', 'ganztags',   1,   'genehmigt'),
  ('e0000000-0000-4000-8000-000000000082', 'urlaub',    '2026-11-26', '2026-11-26', 'vormittags', 0.5, 'genehmigt');

create temporary table t (k text primary key, v text) on commit drop;
grant all on t to anon, authenticated, service_role;

-- helpers: documented admin adjustments (direct, approved) as the second admin
create function pg_temp.sess(p_emp uuid, p_s text, p_e text) returns uuid language plpgsql as $$
declare c uuid; r uuid;
begin
  c := public.request_attendance_correction(jsonb_build_object('employee_id', p_emp, 'kind', 'sitzung_neu', 'start', p_s, 'end', p_e,
                                                                'reason', 'Testdaten (Nachtrag)', 'apply', true));
  select id into r from public.attendance_sessions where correction_id = c;
  return r;
end $$;
create function pg_temp.brk(p_sess uuid, p_s text, p_e text) returns uuid language plpgsql as $$
declare c uuid; r uuid;
begin
  c := public.request_attendance_correction(jsonb_build_object('employee_id', (select employee_id from public.attendance_sessions where id = p_sess),
       'kind', 'pause_neu', 'session_id', p_sess, 'start', p_s, 'end', p_e, 'reason', 'Testdaten (Pause)', 'apply', true));
  select id into r from public.attendance_breaks where correction_id = c;
  return r;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000081","role":"authenticated","aal":"aal2"}', true);
select public.set_work_schedule('e0000000-0000-4000-8000-000000000082', '2026-09-01',
  '[{"weekday":2,"starts":"09:00","ends":"18:00","break_minutes":60},{"weekday":3,"starts":"09:00","ends":"18:00","break_minutes":60},
    {"weekday":4,"starts":"09:00","ends":"18:00","break_minutes":60},{"weekday":5,"starts":"09:00","ends":"18:00","break_minutes":60},
    {"weekday":6,"starts":"09:00","ends":"18:00","break_minutes":60}]');
reset role;

-- -------------------------------------------------------------------------------------
-- S. Structure & cumulative grants (after Step 8)
-- -------------------------------------------------------------------------------------
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname in ('public', 'private', 'audit') and c.relkind = 'r' and not c.relrowsecurity), 0::bigint, 'S1 RLS on every table');
select set_eq($$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute') and p.proname not in ('prepare_payroll', 'prepare_payroll_month', 'set_payroll_overtime', 'submit_payroll', 'approve_payroll', 'return_payroll_to_draft', 'finalize_payroll', 'mark_payroll_exported', 'release_payroll', 'reopen_payroll', 'add_payroll_item', 'approve_payroll_item', 'void_payroll_item', 'approve_commission_agreement', 'commission_preview', 'my_payroll_summaries', 'log_payroll_export') and p.proname not in ('notification_status', 'my_notifications', 'mark_notifications_read', 'set_notification_preference', 'messaging_contacts', 'start_conversation', 'send_message', 'my_conversations', 'mark_conversation_read', 'archive_conversation', 'search_messages', 'save_announcement', 'publish_announcement', 'archive_announcement', 'my_announcements', 'mark_announcement_read', 'email_overview') and p.proname not in ('activate_privacy_notice', 'admin_user_overview', 'set_user_role', 'set_permission_override', 'account_history', 'set_schedule_exception', 'delete_schedule_exception', 'employee_planned_breaks', 'save_service', 'document_access', 'document_access_log', 'delete_employee_document', 'admin_report', 'log_report_export', 'my_payroll_history', 'save_content_draft', 'discard_content_draft', 'publish_content', 'restore_content_version', 'media_overview', 'replace_media_file', 'delete_media', 'storage_usage')$$,
  $$values ('admin_audit_feed'), ('admin_revoke_sessions'), ('audit_account_event'), ('my_access'), ('leave_balance'), ('request_leave'),
           ('record_absence'), ('cancel_leave'), ('decide_leave'), ('set_work_schedule'), ('employee_schedule'), ('employee_accounts'),
           ('appointment_conflicts'), ('search_customers'), ('customer_duplicates'), ('merge_customers'), ('anonymize_customer'),
           ('customer_retention_candidates'), ('create_appointment'), ('appointment_action'),
           ('search_applications'), ('recruitment_stats'), ('application_action'), ('application_cv_access'),
           ('convert_application_to_employee'), ('request_application_erasure'), ('erase_application'),
           ('application_retention_candidates'), ('application_intake_cleanup'),
           ('attendance_clock'), ('attendance_state'), ('request_attendance_correction'), ('decide_attendance_correction'),
           ('withdraw_attendance_correction'), ('attendance_days'), ('working_time_month'), ('close_working_time_month'),
           ('reopen_working_time_month'), ('add_working_time_adjustment'), ('attendance_board'), ('attendance_retention_candidates')$$,
  'S2 authenticated public RPCs (cumulative allow-list)');
select set_eq($$select (table_name::text || ':' || privilege_type::text) collate "default" from information_schema.role_table_grants
                where grantee = 'authenticated' and table_schema = 'public'
                  and table_name in ('attendance_settings', 'employee_time_profiles', 'attendance_sessions', 'attendance_breaks', 'attendance_corrections',
                                     'working_time_accounts', 'working_time_account_events', 'working_time_adjustments')$$,
  $$values ('attendance_settings:SELECT'), ('employee_time_profiles:SELECT'), ('employee_time_profiles:DELETE'), ('attendance_sessions:SELECT'),
           ('attendance_breaks:SELECT'), ('attendance_corrections:SELECT'), ('working_time_accounts:SELECT'),
           ('working_time_account_events:SELECT'), ('working_time_adjustments:SELECT')$$,
  'S3 attendance records are written only through RPCs (no direct writes)');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'audit') and p.prosecdef
              and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')), 0::bigint, 'S4 SECURITY DEFINER pins search_path');
select set_eq($$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname in ('public', 'private', 'audit') and has_function_privilege('service_role', p.oid, 'execute') and p.proname not in ('claim_email_batch', 'complete_email')$$,
  $$values ('auth_rate_limit_hit'), ('submit_appointment_request'), ('submit_job_application'), ('finalize_job_application')$$,
  'S5 the secret key gains nothing in Step 8');
set local role anon;
select throws_ok('select * from public.attendance_sessions', '42501', null, 'S6 the public cannot read attendance');
reset role;
select ok(exists (select 1 from public.public_holidays where date = '2026-10-03'), 'S7 fixture: 3 Oct 2026 is a public holiday in the database');

-- -------------------------------------------------------------------------------------
-- C. Stamping (server time, transitions, isolation)
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000082","role":"authenticated","aal":"aal1"}', true);
select is(public.attendance_clock('kommen') ->> 'state', 'arbeitet', 'C1 staff clocks in');
select throws_ok($$select public.attendance_clock('kommen')$$, 'P0001', 'BEREITS_EINGESTEMPELT: Du bist bereits eingestempelt.', 'C2 duplicate clock-in refused');
select throws_ok($$select public.attendance_clock('pause_ende')$$, 'P0001', 'KEINE_PAUSE: Es läuft keine Pause.', 'C3 break end without break refused');
select is(public.attendance_clock('pause_start') ->> 'state', 'pause', 'C4 break started');
select throws_ok($$select public.attendance_clock('pause_start')$$, 'P0001', 'PAUSE_LAEUFT: Die Pause läuft bereits.', 'C5 second break start refused');
select throws_ok($$select public.attendance_clock('gehen')$$, 'P0001', 'PAUSE_LAEUFT: Bitte zuerst die Pause beenden.', 'C6 clock-out during a break refused (no automatic break change)');
select is(public.attendance_clock('pause_ende') ->> 'state', 'arbeitet', 'C7 break ended');
select public.attendance_clock('pause_start');
select public.attendance_clock('pause_ende');
select is(public.attendance_clock('gehen') ->> 'state', 'aus', 'C8 clock-out');
select public.attendance_clock('kommen');
select public.attendance_clock('gehen');
select ok((select count(*) = 2 and bool_and(ended_at > started_at and started_at between now() - interval '1 minute' and clock_timestamp())
             from public.attendance_sessions where employee_id = 'e0000000-0000-4000-8000-000000000082' and source = 'stempel'),
  'C9 two sessions on one day, server timestamps (never from the client)');
select is((select count(*) from public.attendance_breaks b join public.attendance_sessions s on s.id = b.session_id
            where s.employee_id = 'e0000000-0000-4000-8000-000000000082' and s.source = 'stempel'), 2::bigint, 'C10 several breaks per session');
select throws_ok($$insert into public.attendance_sessions (employee_id, location_id) values ('e0000000-0000-4000-8000-000000000082', private.default_location_id())$$,
  '42501', null, 'C11 no direct inserts for staff');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000083","role":"authenticated","aal":"aal1"}', true);
select is((select count(*) from public.attendance_sessions), 0::bigint, 'C12 staff B sees none of A''s sessions');
select throws_ok($$select public.attendance_state('e0000000-0000-4000-8000-000000000082')$$, '42501', null, 'C13 staff B cannot read A''s state');
select throws_ok($$select * from public.attendance_days('e0000000-0000-4000-8000-000000000082', '2026-11-01', '2026-11-30')$$, '42501', null, 'C14 … nor A''s working time');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000081","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select * from public.attendance_board()$$, '42501', null, 'C15 admin without MFA sees no attendance of others');
reset role;
select throws_ok($$insert into public.attendance_sessions (employee_id, location_id) values ('e0000000-0000-4000-8000-000000000082', private.default_location_id())$$,
  '42501', null, 'C16 even the owner cannot insert stamps outside the clock/corrections');
select throws_ok($$update public.attendance_sessions set started_at = started_at - interval '1 hour' where employee_id = 'e0000000-0000-4000-8000-000000000082'$$,
  '42501', null, 'C17 original timestamps can never be overwritten');
select throws_ok($$delete from public.attendance_sessions where employee_id = 'e0000000-0000-4000-8000-000000000082'$$, '42501', null, 'C18 stamps cannot be deleted');
update public.employees set employment_status = 'suspended' where id = 'e0000000-0000-4000-8000-000000000085';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000085","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select public.attendance_clock('kommen')$$, 'P0001', null, 'C19 suspended employment cannot record attendance');
reset role;
update public.profiles set is_active = false, deactivated_reason = 'Test Sperre' where id = 'a0000000-0000-4000-8000-000000000083';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000083","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select public.attendance_clock('kommen')$$, '42501', null, 'C20 deactivated account cannot record attendance (old token)');
reset role;
update public.profiles set is_active = true where id = 'a0000000-0000-4000-8000-000000000083';

-- -------------------------------------------------------------------------------------
-- K. Corrections
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000082","role":"authenticated","aal":"aal1"}', true);
insert into t select 'k_night', public.request_attendance_correction('{"kind":"sitzung_neu","start":"2026-11-20T21:00:00Z","end":"2026-11-21T01:00:00Z","reason":"Vergessen zu stempeln (Abendtermin)"}')::text;
select ok((select status = 'offen' from public.attendance_corrections where id = (select v::uuid from t where k = 'k_night'))
          and not exists (select 1 from public.attendance_sessions where correction_id = (select v::uuid from t where k = 'k_night')),
  'K1 request stays pending, nothing changes before approval');
select throws_ok($$select public.request_attendance_correction('{"kind":"sitzung_neu","start":"2026-11-10T08:00:00Z","end":"2026-11-10T09:00:00Z","reason":"x"}')$$,
  'P0001', 'BEGRUENDUNG: Bitte eine Begründung angeben (mind. 5 Zeichen).', 'K2 reason is mandatory');
select throws_ok($$select public.request_attendance_correction('{"kind":"sitzung_neu","start":"2030-01-01T08:00:00Z","end":"2030-01-01T09:00:00Z","reason":"Zukunftstest"}')$$,
  'P0001', 'ZUKUNFT: Korrekturen in die Zukunft sind nicht möglich.', 'K3 no corrections into the future');
select throws_ok($$select public.request_attendance_correction('{"kind":"sitzung_neu","start":"2026-11-10T08:00:00Z","end":"2026-11-10T09:00:00Z","reason":"Selbst genehmigt","apply":true}')$$,
  'P0001', 'EIGENGENEHMIGUNG: Eigene Zeiten können nicht selbst genehmigt werden.', 'K4 staff cannot approve their own correction');
select throws_ok($$select public.decide_attendance_correction((select v::uuid from t where k = 'k_night'), true)$$, '42501', null, 'K5 staff cannot decide corrections');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000083","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select public.request_attendance_correction('{"employee_id":"e0000000-0000-4000-8000-000000000082","kind":"sitzung_neu","start":"2026-11-10T08:00:00Z","end":"2026-11-10T09:00:00Z","reason":"Fremder Antrag"}')$$,
  '42501', null, 'K6 staff cannot file corrections for colleagues');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000081","role":"authenticated","aal":"aal2"}', true);
select lives_ok($$select public.decide_attendance_correction((select v::uuid from t where k = 'k_night'), true, 'passt')$$, 'K7 admin approves');
select ok((select source = 'korrektur' and started_at = '2026-11-20T21:00:00Z' and ended_at = '2026-11-21T01:00:00Z'
             from public.attendance_sessions where correction_id = (select v::uuid from t where k = 'k_night')), 'K8 approved session created, marked as correction');
select throws_ok($$select public.request_attendance_correction('{"employee_id":"e0000000-0000-4000-8000-000000000081","kind":"sitzung_neu","start":"2026-11-10T08:00:00Z","end":"2026-11-10T09:00:00Z","reason":"Eigene Zeit","apply":true}')$$,
  'P0001', 'EIGENGENEHMIGUNG: Eigene Zeiten können nicht selbst genehmigt werden.', 'K9 admin cannot adjust their own time directly');
insert into t select 'k_own', public.request_attendance_correction('{"kind":"sitzung_neu","start":"2026-11-10T08:00:00Z","end":"2026-11-10T09:00:00Z","reason":"Eigener Antrag der Leitung"}')::text;
select throws_ok($$select public.decide_attendance_correction((select v::uuid from t where k = 'k_own'), true)$$, 'P0001', null, 'K10 admin cannot approve their own request');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000084","role":"authenticated","aal":"aal2"}', true);
select lives_ok($$select public.decide_attendance_correction((select v::uuid from t where k = 'k_own'), true)$$, 'K11 … a second admin can');
-- fixtures for calculations (direct, documented admin adjustments by the second admin)
insert into t select 's17', pg_temp.sess('e0000000-0000-4000-8000-000000000082', '2026-11-17T08:10:00Z', '2026-11-17T17:00:00Z')::text;
select pg_temp.brk((select v::uuid from t where k = 's17'), '2026-11-17T11:00:00Z', '2026-11-17T11:45:00Z');
select pg_temp.sess('e0000000-0000-4000-8000-000000000082', '2026-11-18T08:00:00Z', '2026-11-18T18:30:00Z');
insert into t select 's19', pg_temp.sess('e0000000-0000-4000-8000-000000000082', '2026-11-19T08:00:00Z', '2026-11-19T16:00:00Z')::text;
select pg_temp.brk((select v::uuid from t where k = 's19'), '2026-11-19T10:00:00Z', '2026-11-19T10:10:00Z');
select pg_temp.brk((select v::uuid from t where k = 's19'), '2026-11-19T13:00:00Z', '2026-11-19T13:10:00Z');
select pg_temp.sess('e0000000-0000-4000-8000-000000000082', '2026-11-21T08:00:00Z', '2026-11-21T12:00:00Z');
select pg_temp.sess('e0000000-0000-4000-8000-000000000082', '2026-10-24T23:30:00Z', '2026-10-25T02:30:00Z');
select throws_ok($$select pg_temp.sess('e0000000-0000-4000-8000-000000000082', '2026-11-17T16:00:00Z', '2026-11-17T18:00:00Z')$$, '23P01', null,
  'K12 overlapping session refused by the database');
select throws_ok($$select pg_temp.brk((select v::uuid from t where k = 's17'), '2026-11-17T17:30:00Z', '2026-11-17T17:45:00Z')$$, 'P0001', null,
  'K13 break outside its session refused');
select throws_ok($$select pg_temp.brk((select v::uuid from t where k = 's17'), '2026-11-17T11:30:00Z', '2026-11-17T12:00:00Z')$$, '23P01', null,
  'K14 overlapping breaks refused');
reset role;
-- staff asks to change an end time; admin approves → original kept
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000082","role":"authenticated","aal":"aal1"}', true);
insert into t select 'k_end', public.request_attendance_correction(jsonb_build_object('kind', 'sitzung_aendern',
  'session_id', (select v from t where k = 's19'), 'end', '2026-11-19T16:30:00Z', 'reason', 'Kundin blieb länger'))::text;
insert into t select 'k_wd', public.request_attendance_correction('{"kind":"sitzung_neu","start":"2026-11-12T08:00:00Z","end":"2026-11-12T09:00:00Z","reason":"Doch nicht nötig"}')::text;
select lives_ok($$select public.withdraw_attendance_correction((select v::uuid from t where k = 'k_wd'))$$, 'K15 staff withdraws a pending request');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000081","role":"authenticated","aal":"aal2"}', true);
select throws_ok($$select public.decide_attendance_correction((select v::uuid from t where k = 'k_wd'), true)$$, '22023', null, 'K16 withdrawn requests cannot be decided');
select throws_ok($$select public.decide_attendance_correction((select v::uuid from t where k = 'k_end'), false)$$, 'P0001',
  'BEGRUENDUNG: Bitte die Ablehnung begründen.', 'K17 rejection needs a reason');
select lives_ok($$select public.decide_attendance_correction((select v::uuid from t where k = 'k_end'), true)$$, 'K18 change approved');
select ok((select ended_at = '2026-11-19T16:00:00Z' and corrected_ended_at = '2026-11-19T16:30:00Z' and upper(eff_range) = '2026-11-19T16:30:00Z'
             from public.attendance_sessions where id = (select v::uuid from t where k = 's19')),
  'K19 original end kept, corrected end effective');
select ok((select before_values ->> 'ende' is not null and decided_by = 'a0000000-0000-4000-8000-000000000081'
             from public.attendance_corrections where id = (select v::uuid from t where k = 'k_end')), 'K20 correction history keeps the previous value and the decider');
reset role;
select throws_ok($$update public.attendance_corrections set reason = 'geändert' where id = (select v::uuid from t where k = 'k_end')$$, 'P0001', null,
  'K21 decided corrections are immutable');
select ok((select count(*) >= 1 from public.notification_events where kind = 'attendance_correction_requested')
          and exists (select 1 from public.notification_events where kind = 'attendance_correction_decided' and recipient_employee_id = 'e0000000-0000-4000-8000-000000000082'),
  'K22 notification events prepared (requested → admins, decided → employee)');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000083","role":"authenticated","aal":"aal1"}', true);
select is((select count(*) from public.notification_events where attendance_correction_id is not null), 0::bigint, 'K23 staff B sees no correction notifications of A');
reset role;

-- -------------------------------------------------------------------------------------
-- W. Working time calculations + compliance warnings
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000082","role":"authenticated","aal":"aal1"}', true);
select ok((select scheduled_sec = 28800 and worked_gross_sec = 31800 and break_sec = 2700 and net_sec = 29100 and late_sec = 600 and early_sec = 0
             from public.attendance_days('e0000000-0000-4000-8000-000000000082', '2026-11-17', '2026-11-17')),
  'W1 17 Nov: plan 8:00, gross 8:50, break 0:45, net 8:05, 10 min late (seconds)');
select ok((select 'TAGESGRENZE' = any(warnings) and not 'HOECHSTGRENZE' = any(warnings) and not 'PAUSE_ZU_KURZ' = any(warnings)
             from public.attendance_days('e0000000-0000-4000-8000-000000000082', '2026-11-17', '2026-11-17')),
  'W2 over 8 h → warning "averaging required" (10 h are NOT treated as allowed per se)');
select ok((select 'HOECHSTGRENZE' = any(warnings) and 'PAUSE_ZU_KURZ' = any(warnings) and 'OHNE_PAUSE_ZU_LANG' = any(warnings) and net_sec = 37800
             from public.attendance_days('e0000000-0000-4000-8000-000000000082', '2026-11-18', '2026-11-18')),
  'W3 10.5 h without break → max limit, missing break, too long without break');
select ok((select break_sec = 1200 and net_sec = 29400 and early_sec = 1800 and 'PAUSE_ZU_KURZ' = any(warnings) and 'OHNE_PAUSE_ZU_LANG' = any(warnings)
             from public.attendance_days('e0000000-0000-4000-8000-000000000082', '2026-11-19', '2026-11-19')),
  'W4 two 10-min breaks: deducted as taken, but not counted as statutory breaks; early departure (corrected end)');
select ok((select worked_gross_sec = 14400 from public.attendance_days('e0000000-0000-4000-8000-000000000082', '2026-11-20', '2026-11-20')),
  'W5 overnight session counts to the day it started (22:00–02:00 = 4 h)');
select ok((select 'RUHEZEIT' = any(warnings) from public.attendance_days('e0000000-0000-4000-8000-000000000082', '2026-11-21', '2026-11-21')),
  'W6 rest period under 11 h warned');
select ok((select worked_gross_sec = 10800 and 'SONNTAG' = any(warnings) and scheduled_sec = 0
             from public.attendance_days('e0000000-0000-4000-8000-000000000082', '2026-10-25', '2026-10-25')),
  'W7 DST night (01:30 CEST–03:30 CET) = 3 h real time, Sunday work flagged');
select ok((select credited_sec = 28800 and credit_reason = 'Feiertag' and net_sec = 0
             from public.attendance_days('e0000000-0000-4000-8000-000000000082', '2026-10-03', '2026-10-03')),
  'W8 public holiday on a planned day credits the planned time');
select ok((select array_agg(credited_sec order by day) = array[28800, 0, 14400] from public.attendance_days('e0000000-0000-4000-8000-000000000082', '2026-11-24', '2026-11-26')),
  'W9 credits: vacation full day 8 h, "Sonstige" not decided → 0, half day 4 h');
select ok((select open_session = false and first_in is not null and last_out is not null and net_sec >= 0 from public.attendance_days('e0000000-0000-4000-8000-000000000082', (now() at time zone 'Europe/Berlin')::date, (now() at time zone 'Europe/Berlin')::date)),
  'W10 today''s stamped time is calculated from server records');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000081","role":"authenticated","aal":"aal2"}', true);
update public.attendance_settings set credit_public_holidays = false;
select is((select credited_sec from public.attendance_days('e0000000-0000-4000-8000-000000000082', '2026-10-03', '2026-10-03')), 0,
  'W11 credit rules are configurable (holiday credit off → 0)');
update public.attendance_settings set credit_public_holidays = true;
insert into public.employee_time_profiles (employee_id, profile) values ('e0000000-0000-4000-8000-000000000082', 'jugendarbeitsschutz');
select ok((select 'HOECHSTGRENZE' = any(warnings) from public.attendance_days('e0000000-0000-4000-8000-000000000082', '2026-11-17', '2026-11-17')),
  'W12 special rule (youth protection): 8:05 h is already over the limit');
update public.employee_time_profiles set profile = 'individuell' where employee_id = 'e0000000-0000-4000-8000-000000000082';
select ok((select 'INDIVIDUELLE_REGELUNG' = any(warnings) and not 'OHNE_PAUSE_ZU_LANG' = any(warnings)
             from public.attendance_days('e0000000-0000-4000-8000-000000000082', '2026-11-18', '2026-11-18')),
  'W13 individual rule: flagged for manual review instead of automatic checks');
delete from public.employee_time_profiles where employee_id = 'e0000000-0000-4000-8000-000000000082';
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000083","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$insert into public.employee_time_profiles (employee_id, profile) values ('e0000000-0000-4000-8000-000000000083', 'individuell')$$,
  '42501', null, 'W14 staff cannot set special working-time rules');
reset role;

-- -------------------------------------------------------------------------------------
-- M. Monthly accounts: adjustments, close, lock, reopen
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000081","role":"authenticated","aal":"aal2"}', true);
insert into t select 'm_nov', public.working_time_month('e0000000-0000-4000-8000-000000000082', '2026-11-01')::text;
select ok((select (v::jsonb ->> 'balance_sec')::bigint = (v::jsonb ->> 'worked_sec')::bigint + (v::jsonb ->> 'credited_sec')::bigint
                   + (v::jsonb ->> 'adjustments_sec')::bigint - (v::jsonb ->> 'scheduled_sec')::bigint
             and (v::jsonb ->> 'worked_sec')::bigint = (select sum(net_sec) from public.attendance_days('e0000000-0000-4000-8000-000000000082', '2026-11-01', '2026-11-30'))
             and (v::jsonb ->> 'payable_basis_sec')::bigint = (v::jsonb ->> 'worked_sec')::bigint + (v::jsonb ->> 'credited_sec')::bigint from t where k = 'm_nov'),
  'M1 month: balance = actual + credits + adjustments − plan; plan, actual, credits and payable basis kept separate');
select ok((select (v::jsonb ->> 'balance_sec')::bigint < 0 and v::jsonb ->> 'status' = 'offen' from t where k = 'm_nov'),
  'M2 a negative balance is shown as a time balance only (no debt, no deduction)');
select throws_ok($$select public.add_working_time_adjustment('e0000000-0000-4000-8000-000000000082', '2026-11-01', 'korrektur', 60, 'x')$$, 'P0001', null, 'M3 adjustment needs a reason');
select throws_ok($$select public.add_working_time_adjustment('e0000000-0000-4000-8000-000000000081', '2026-11-01', 'korrektur', 60, 'Eigene Buchung')$$, 'P0001', null,
  'M4 no adjustments on one''s own account');
select throws_ok($$select public.add_working_time_adjustment('e0000000-0000-4000-8000-000000000082', '2026-11-01', 'freizeitausgleich', 60, 'Falsches Vorzeichen')$$, '23514', null,
  'M5 time off in lieu must reduce the balance');
select lives_ok($$select public.add_working_time_adjustment('e0000000-0000-4000-8000-000000000082', '2026-11-01', 'korrektur', 60, 'Schulung nachgetragen')$$, 'M6 authorised adjustment +60 min');
select lives_ok($$select public.add_working_time_adjustment('e0000000-0000-4000-8000-000000000082', '2026-11-01', 'ueberstunden_freigabe', 120, 'Mehrarbeit Weihnachtsgeschäft freigegeben')$$,
  'M7 overtime approval recorded');
select ok((select (x.j ->> 'adjustments_sec')::bigint = 3600 and (x.j ->> 'approved_overtime_sec')::bigint = 7200
                  and (x.j ->> 'balance_sec')::bigint = (select (v::jsonb ->> 'balance_sec')::bigint from t where k = 'm_nov') + 3600
             from (select public.working_time_month('e0000000-0000-4000-8000-000000000082', '2026-11-01') j) x),
  'M8 adjustment changes the balance; overtime approval is recorded separately (no money)');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000082","role":"authenticated","aal":"aal1"}', true);
insert into t select 'k_open', public.request_attendance_correction('{"kind":"sitzung_neu","start":"2026-11-13T08:00:00Z","end":"2026-11-13T09:00:00Z","reason":"Offener Antrag"}')::text;
select throws_ok($$select public.add_working_time_adjustment('e0000000-0000-4000-8000-000000000082', '2026-11-01', 'korrektur', 60, 'Staff-Buchung')$$, '42501', null,
  'M9 staff cannot book on time accounts');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000081","role":"authenticated","aal":"aal2"}', true);
select throws_ok($$select public.close_working_time_month('e0000000-0000-4000-8000-000000000082', '2026-11-01')$$, 'P0001',
  'OFFENE_KORREKTUR: Es gibt offene Korrekturanträge für diesen Monat.', 'M10 a month with open correction requests cannot be closed');
select public.decide_attendance_correction((select v::uuid from t where k = 'k_open'), false, 'nicht nachvollziehbar');
select throws_ok($$select public.close_working_time_month('e0000000-0000-4000-8000-000000000082', date_trunc('month', current_date)::date)$$, 'P0001', null,
  'M11 the running month cannot be closed');
select throws_ok($$select public.close_working_time_month('e0000000-0000-4000-8000-000000000081', '2026-11-01')$$, 'P0001', null, 'M12 nobody closes their own month');
select lives_ok($$select public.close_working_time_month('e0000000-0000-4000-8000-000000000082', '2026-10-01', 'Oktober geprüft')$$, 'M13 October closed');
select lives_ok($$select public.close_working_time_month('e0000000-0000-4000-8000-000000000082', '2026-11-01', 'November geprüft')$$, 'M14 November closed');
select ok((select a.status = 'abgeschlossen' and a.balance_sec = (public.working_time_month(a.employee_id, a.month) ->> 'balance_sec')::bigint
                  and a.carried_in_sec = (select cumulative_sec from public.working_time_accounts where employee_id = a.employee_id and month = '2026-10-01')
             from public.working_time_accounts a where a.employee_id = 'e0000000-0000-4000-8000-000000000082' and a.month = '2026-11-01'),
  'M15 closed snapshot = calculation; balance carried over from October');
select throws_ok($$select public.request_attendance_correction('{"employee_id":"e0000000-0000-4000-8000-000000000082","kind":"sitzung_neu","start":"2026-11-14T08:00:00Z","end":"2026-11-14T09:00:00Z","reason":"Nach Abschluss","apply":true}')$$,
  'P0001', 'ZEITRAUM_ABGESCHLOSSEN: Der Monat ist abgeschlossen.', 'M16 closed month: no corrections');
select throws_ok($$select public.add_working_time_adjustment('e0000000-0000-4000-8000-000000000082', '2026-11-01', 'korrektur', 60, 'Nach Abschluss')$$, 'P0001',
  'ZEITRAUM_ABGESCHLOSSEN: Der Monat ist abgeschlossen.', 'M17 closed month: no adjustments');
select ok((public.working_time_month('e0000000-0000-4000-8000-000000000082', date_trunc('month', current_date)::date) ->> 'carried_in_sec')::bigint
          = (select cumulative_sec from public.working_time_accounts where employee_id = 'e0000000-0000-4000-8000-000000000082' and month = '2026-11-01'),
  'M18 running month starts with the carried balance');
reset role;
select throws_ok($q$do $x$ begin perform set_config('app.attendance_correction', 'on', true);
  update public.attendance_sessions set corrected_ended_at = corrected_ended_at + interval '1 minute' where id = (select v::uuid from t where k = 's19'); end $x$ $q$,
  'P0001', null, 'M19 the lock holds even for direct changes');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000082","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select public.reopen_working_time_month('e0000000-0000-4000-8000-000000000082', '2026-11-01', 'Ich will ändern')$$, '42501', null, 'M20 staff cannot reopen');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000081","role":"authenticated","aal":"aal2"}', true);
select throws_ok($$select public.reopen_working_time_month('e0000000-0000-4000-8000-000000000082', '2026-11-01', 'x')$$, 'P0001', null, 'M21 reopening needs a reason');
select throws_ok($$select public.reopen_working_time_month('e0000000-0000-4000-8000-000000000082', '2026-10-01', 'Oktober ändern')$$, 'P0001',
  'SPAETERER_MONAT: Bitte zuerst die späteren abgeschlossenen Monate öffnen.', 'M22 later closed months must be reopened first');
select lives_ok($$select public.reopen_working_time_month('e0000000-0000-4000-8000-000000000082', '2026-11-01', 'Nachtrag einer Schulung')$$, 'M23 controlled reopening');
reset role;
select ok((select array_agg(action order by id) = array['abgeschlossen', 'abgeschlossen', 'wieder_geoeffnet']
             from public.working_time_account_events where employee_id = 'e0000000-0000-4000-8000-000000000082')
          and exists (select 1 from audit.log where table_name = 'public.working_time_accounts' and reason = 'Nachtrag einer Schulung'),
  'M24 close/reopen history and audit reason recorded');
select throws_ok($$update public.working_time_adjustments set seconds = 1$$, '42501', null, 'M25 adjustments are immutable');
select throws_ok($$delete from public.working_time_account_events$$, '42501', null, 'M26 account history is immutable');

-- -------------------------------------------------------------------------------------
-- B. Board + retention report
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000084","role":"authenticated","aal":"aal2"}', true);
select ok((select state = 'aus' and worked_today_sec is not null from public.attendance_board() where employee_id = 'e0000000-0000-4000-8000-000000000082'),
  'B1 admin board: status and today''s time per employee');
select ok(not exists (select 1 from public.attendance_board() where employee_id = 'e0000000-0000-4000-8000-000000000085'), 'B2 suspended employees are not listed as expected');
select is((select count(*) from public.attendance_retention_candidates(2)), 0::bigint, 'B3 retention report: nothing due, nothing deleted');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000082","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select * from public.attendance_board()$$, '42501', null, 'B4 staff cannot open the board');
select ok((select count(*) > 0 from public.attendance_sessions) and (select bool_and(employee_id = 'e0000000-0000-4000-8000-000000000082') from public.attendance_sessions),
  'B5 staff see exactly their own sessions');
reset role;

-- -------------------------------------------------------------------------------------
-- R. Person references (fix 20261204191000): deleting a user keeps the history
-- -------------------------------------------------------------------------------------
select lives_ok($$delete from auth.users where id = 'a0000000-0000-4000-8000-000000000084'$$,
  'R1 deleting a user with attendance history works (incl. stamps in a closed month)');
select ok((select count(*) >= 1 from public.attendance_corrections where decided_by is null and status = 'genehmigt')
          and (select count(*) >= 1 from public.attendance_sessions where created_by is null and source = 'korrektur'),
  'R2 decided corrections and stamps stay, only the person reference is emptied');
select lives_ok($$delete from auth.users where id = 'a0000000-0000-4000-8000-000000000081'$$, 'R3 … also with adjustments and account history');
select ok((select bool_and(created_by is null) from public.working_time_adjustments)
          and (select count(*) = 3 from public.working_time_account_events where actor_id is null and employee_id = 'e0000000-0000-4000-8000-000000000082'),
  'R4 adjustments and account history remain');
select throws_ok($$update public.working_time_adjustments set seconds = 1$$, '42501', null, 'R5 real changes stay forbidden');

select * from finish();
rollback;
