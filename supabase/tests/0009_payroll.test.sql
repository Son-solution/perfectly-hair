-- =====================================================================================
-- Calculation + security tests for migration 20261204200000_payroll.sql (Step 9)
-- Same safety model: one transaction, ROLLBACK, refuses to run when any auth user exists.
-- Fixtures (November 2026, accounts closed through the Step-8 functions):
--   H e…92 hourly 15,00 € until 15.11., 16,00 € from 16.11.; 7,5 h + 8 h worked, 8 h vacation
--   F e…93 fixed 3.000 €, overtime rate 25 €/h, 4 h worked (negative balance), 2 h overtime approved
--   M e…94 hourly 12,00 € (below the 2026 minimum wage), 4 h worked
--   P e…98 fixed 3.100 €, employment starts 16.11. (15 of 30 days)
-- Admins: a…91 (prepares), a…95, a…96 (approve); super admin a…97; staff users a…92 (H), a…93 (F).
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

select plan(75);

select set_config('request.jwt.claims', '', true);
insert into public.employees (id, first_name, last_name, email, employment_start) values
  ('e0000000-0000-4000-8000-000000000091', 'Test', 'Lohnbuero', 'admin9@test.invalid', null),
  ('e0000000-0000-4000-8000-000000000092', 'Test', 'Stunde', 'h9@test.invalid', null),
  ('e0000000-0000-4000-8000-000000000093', 'Test', 'Fest', 'f9@test.invalid', null),
  ('e0000000-0000-4000-8000-000000000094', 'Test', 'Mindest', 'm9@test.invalid', null),
  ('e0000000-0000-4000-8000-000000000095', 'Test', 'Pruefer', 'admin9b@test.invalid', null),
  ('e0000000-0000-4000-8000-000000000096', 'Test', 'Zweitpruefer', 'admin9c@test.invalid', null),
  ('e0000000-0000-4000-8000-000000000097', 'Test', 'Inhaber', 'owner9@test.invalid', null),
  ('e0000000-0000-4000-8000-000000000098', 'Test', 'Neu', 'p9@test.invalid', '2026-11-16');
insert into public.account_invitations (email, role, employee_id) values
  ('admin9@test.invalid', 'admin', 'e0000000-0000-4000-8000-000000000091'),
  ('h9@test.invalid', 'staff', 'e0000000-0000-4000-8000-000000000092'),
  ('f9@test.invalid', 'staff', 'e0000000-0000-4000-8000-000000000093'),
  ('admin9b@test.invalid', 'admin', 'e0000000-0000-4000-8000-000000000095'),
  ('admin9c@test.invalid', 'admin', 'e0000000-0000-4000-8000-000000000096'),
  ('owner9@test.invalid', 'super_admin', 'e0000000-0000-4000-8000-000000000097');
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000091', 'admin9@test.invalid'), ('a0000000-0000-4000-8000-000000000092', 'h9@test.invalid'),
  ('a0000000-0000-4000-8000-000000000093', 'f9@test.invalid'), ('a0000000-0000-4000-8000-000000000095', 'admin9b@test.invalid'),
  ('a0000000-0000-4000-8000-000000000096', 'admin9c@test.invalid'), ('a0000000-0000-4000-8000-000000000097', 'owner9@test.invalid');
insert into public.leave_requests (employee_id, absence_type, starts_on, ends_on, day_part, days, status)
values ('e0000000-0000-4000-8000-000000000092', 'urlaub', '2026-11-24', '2026-11-24', 'ganztags', 1, 'genehmigt');

create temporary table t (k text primary key, v text) on commit drop;
grant all on t to anon, authenticated, service_role;

create function pg_temp.sess(p_emp uuid, p_s text, p_e text) returns uuid language plpgsql as $$
declare c uuid; r uuid;
begin
  c := public.request_attendance_correction(jsonb_build_object('employee_id', p_emp, 'kind', 'sitzung_neu', 'start', p_s, 'end', p_e,
                                                                'reason', 'Testdaten (Nachtrag)', 'apply', true));
  select id into r from public.attendance_sessions where correction_id = c;
  return r;
end $$;
create function pg_temp.as_user(p_user text, p_aal text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', 'a0000000-0000-4000-8000-0000000000' || p_user, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;

-- attendance fixtures and closed November accounts (Step 8)
set local role authenticated;
select pg_temp.as_user('95');
select public.set_work_schedule('e0000000-0000-4000-8000-000000000092', '2026-09-01',
  '[{"weekday":2,"starts":"09:00","ends":"18:00","break_minutes":60},{"weekday":3,"starts":"09:00","ends":"18:00","break_minutes":60},
    {"weekday":4,"starts":"09:00","ends":"18:00","break_minutes":60},{"weekday":5,"starts":"09:00","ends":"18:00","break_minutes":60},
    {"weekday":6,"starts":"09:00","ends":"18:00","break_minutes":60}]');
select public.set_work_schedule('e0000000-0000-4000-8000-000000000093', '2026-09-01',
  '[{"weekday":2,"starts":"09:00","ends":"18:00","break_minutes":60},{"weekday":3,"starts":"09:00","ends":"18:00","break_minutes":60},
    {"weekday":4,"starts":"09:00","ends":"18:00","break_minutes":60}]');
insert into t select 'h10', pg_temp.sess('e0000000-0000-4000-8000-000000000092', '2026-11-10T08:00:00Z', '2026-11-10T16:00:00Z')::text;
select public.request_attendance_correction(jsonb_build_object('employee_id', 'e0000000-0000-4000-8000-000000000092', 'kind', 'pause_neu',
  'session_id', (select v from t where k = 'h10'), 'start', '2026-11-10T11:00:00Z', 'end', '2026-11-10T11:30:00Z', 'reason', 'Testdaten (Pause)', 'apply', true));
select pg_temp.sess('e0000000-0000-4000-8000-000000000092', '2026-11-17T08:00:00Z', '2026-11-17T16:00:00Z');
select pg_temp.sess('e0000000-0000-4000-8000-000000000093', '2026-11-11T08:00:00Z', '2026-11-11T12:00:00Z');
select pg_temp.sess('e0000000-0000-4000-8000-000000000094', '2026-11-12T08:00:00Z', '2026-11-12T12:00:00Z');
select pg_temp.as_user('91');
select public.add_working_time_adjustment('e0000000-0000-4000-8000-000000000093', '2026-11-01', 'ueberstunden_freigabe', 120, 'Mehrarbeit freigegeben (Test)');
select public.close_working_time_month(x, '2026-11-01', 'Test') from unnest(array['e0000000-0000-4000-8000-000000000092', 'e0000000-0000-4000-8000-000000000093',
  'e0000000-0000-4000-8000-000000000094', 'e0000000-0000-4000-8000-000000000098']::uuid[]) x;
-- compensation (payroll.manage + MFA)
insert into public.employee_compensation (employee_id, valid_from, valid_to, pay_type, hourly_rate_cents) values
  ('e0000000-0000-4000-8000-000000000092', '2026-09-01', '2026-11-15', 'stundenlohn', 1500),
  ('e0000000-0000-4000-8000-000000000092', '2026-11-16', null, 'stundenlohn', 1600),
  ('e0000000-0000-4000-8000-000000000094', '2026-09-01', null, 'stundenlohn', 1200);
insert into public.employee_compensation (employee_id, valid_from, pay_type, monthly_salary_cents, overtime_rate_cents, contract_seconds_month) values
  ('e0000000-0000-4000-8000-000000000093', '2026-09-01', 'festgehalt', 300000, 2500, 160 * 3600),
  ('e0000000-0000-4000-8000-000000000098', '2026-11-16', 'festgehalt', 310000, null, 160 * 3600);
reset role;

-- -------------------------------------------------------------------------------------
-- S. Structure, grants, isolation
-- -------------------------------------------------------------------------------------
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname in ('public', 'private', 'audit') and c.relkind = 'r' and not c.relrowsecurity), 0::bigint, 'S1 RLS on every table');
select set_eq($$select (table_name::text || ':' || privilege_type::text) collate "default" from information_schema.role_table_grants
                where grantee = 'authenticated' and table_schema = 'public' and table_name in ('payroll_records', 'payroll_items', 'payroll_events')$$,
  $$values ('payroll_records:SELECT'), ('payroll_items:SELECT'), ('payroll_events:SELECT')$$, 'S2 payroll is written only through RPCs');
select set_eq($$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute') and p.proname not in ('notification_status', 'my_notifications', 'mark_notifications_read', 'set_notification_preference', 'messaging_contacts', 'start_conversation', 'send_message', 'my_conversations', 'mark_conversation_read', 'archive_conversation', 'search_messages', 'save_announcement', 'publish_announcement', 'archive_announcement', 'my_announcements', 'mark_announcement_read', 'email_overview') and p.proname not in ('activate_privacy_notice', 'admin_user_overview', 'set_user_role', 'set_permission_override', 'account_history', 'set_schedule_exception', 'delete_schedule_exception', 'employee_planned_breaks', 'save_service', 'document_access', 'document_access_log', 'delete_employee_document', 'admin_report', 'log_report_export', 'my_payroll_history', 'save_content_draft', 'discard_content_draft', 'publish_content', 'restore_content_version', 'media_overview', 'replace_media_file', 'delete_media', 'storage_usage')$$,
  $$values ('admin_audit_feed'), ('admin_revoke_sessions'), ('audit_account_event'), ('my_access'), ('leave_balance'), ('request_leave'), ('record_absence'), ('cancel_leave'), ('decide_leave'), ('set_work_schedule'), ('employee_schedule'), ('employee_accounts'), ('appointment_conflicts'), ('search_customers'), ('customer_duplicates'), ('merge_customers'), ('anonymize_customer'), ('customer_retention_candidates'), ('create_appointment'), ('appointment_action'), ('search_applications'), ('recruitment_stats'), ('application_action'), ('application_cv_access'), ('convert_application_to_employee'), ('request_application_erasure'), ('erase_application'), ('application_retention_candidates'), ('application_intake_cleanup'), ('attendance_clock'), ('attendance_state'), ('request_attendance_correction'), ('decide_attendance_correction'), ('withdraw_attendance_correction'), ('attendance_days'), ('working_time_month'), ('close_working_time_month'), ('reopen_working_time_month'), ('add_working_time_adjustment'), ('attendance_board'), ('attendance_retention_candidates'), ('prepare_payroll'), ('prepare_payroll_month'), ('set_payroll_overtime'), ('submit_payroll'), ('approve_payroll'), ('return_payroll_to_draft'), ('finalize_payroll'), ('mark_payroll_exported'), ('release_payroll'), ('reopen_payroll'), ('add_payroll_item'), ('approve_payroll_item'), ('void_payroll_item'), ('approve_commission_agreement'), ('commission_preview'), ('my_payroll_summaries'), ('log_payroll_export')$$,
  'S2b authenticated public RPCs (cumulative allow-list after Step 9)');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'audit') and p.prosecdef
              and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')), 0::bigint, 'S3 SECURITY DEFINER pins search_path');
select set_eq($$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname in ('public', 'private', 'audit') and has_function_privilege('service_role', p.oid, 'execute') and p.proname not in ('claim_email_batch', 'complete_email')$$,
  $$values ('auth_rate_limit_hit'), ('submit_appointment_request'), ('submit_job_application'), ('finalize_job_application')$$, 'S4 the secret key gains nothing');
select ok(private.div_round(1, 2) = 1 and private.div_round(1, 3) = 0 and private.div_round(5, 2) = 3 and private.div_round(-5, 2) = -3
          and private.div_round(27000 * 1500, 3600) = 11250, 'S5 integer rounding: half a cent up, symmetric for negatives, no floating point');
set local role authenticated;
select pg_temp.as_user('92', 'aal1');
select is((select count(*) from public.employee_compensation where employee_id <> 'e0000000-0000-4000-8000-000000000092'), 0::bigint,
  'S6 staff see no compensation of colleagues');
select throws_ok($$select public.prepare_payroll('e0000000-0000-4000-8000-000000000092', '2026-11-01')$$, '42501', null, 'S7 staff cannot prepare payroll');
select pg_temp.as_user('91', 'aal1');
select throws_ok($$select public.prepare_payroll('e0000000-0000-4000-8000-000000000092', '2026-11-01')$$, '42501', null, 'S8 admin without MFA has no payroll rights');
reset role;

-- -------------------------------------------------------------------------------------
-- P. Preparation + calculation
-- -------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('91');
select throws_ok($$select public.prepare_payroll('e0000000-0000-4000-8000-000000000092', date_trunc('month', current_date)::date)$$, 'P0001', null,
  'P1 no payroll from an open working-time account');
select throws_ok($$select public.prepare_payroll('e0000000-0000-4000-8000-000000000091', '2026-11-01')$$, 'P0001', null, 'P2 nobody prepares their own payroll');
insert into t select 'rh', public.prepare_payroll('e0000000-0000-4000-8000-000000000092', '2026-11-01')::text;
select ok((select pay_type = 'stundenlohn' and worked_sec = 55800 and credited_sec = 28800 and payable_sec = 84600 and base_cents = 36850
             from public.payroll_records where id = (select v::uuid from t where k = 'rh')),
  'P3 hourly: 15,5 h worked + 8 h vacation = 23,5 h payable → 368,50 € (rate change mid-month)');
select ok((select (calc_detail -> 'gruppen' -> 0 ->> 'betrag_cents')::int = 11250 and (calc_detail -> 'gruppen' -> 1 ->> 'betrag_cents')::int = 25600
                  and (calc_detail -> 'gruppen' -> 0 ->> 'sekunden')::int = 27000 and (calc_detail -> 'gruppen' -> 1 ->> 'sekunden')::int = 57600
             from public.payroll_records where id = (select v::uuid from t where k = 'rh')),
  'P4 per rate: 7,5 h × 15 € = 112,50 €; 16 h × 16 € = 256,00 € (historical rates kept)');
select is(public.prepare_payroll('e0000000-0000-4000-8000-000000000092', '2026-11-01'), (select v::uuid from t where k = 'rh'), 'P5 recalculation updates the same draft');
select is((select count(*) from public.payroll_records where employee_id = 'e0000000-0000-4000-8000-000000000092'), 1::bigint, 'P6 never two records per employee and month');
insert into t select 'rf', public.prepare_payroll('e0000000-0000-4000-8000-000000000093', '2026-11-01')::text;
select ok((select base_cents = 300000 and balance_sec < 0 and 'NEGATIVER_SALDO_KEINE_KUERZUNG' = any(warnings) and approved_overtime_sec = 7200
             from public.payroll_records where id = (select v::uuid from t where k = 'rf')),
  'P7 fixed salary: full 3.000 € despite a negative balance (no automatic reduction)');
insert into t select 'rm', public.prepare_payroll('e0000000-0000-4000-8000-000000000094', '2026-11-01')::text;
select ok((select base_cents = 4800 and 'MINDESTLOHN_UNTERSCHRITTEN' = any(warnings) from public.payroll_records where id = (select v::uuid from t where k = 'rm')),
  'P8 12,00 €/h below the 2026 minimum wage (13,90 €) is flagged');
insert into t select 'rp', public.prepare_payroll('e0000000-0000-4000-8000-000000000098', '2026-11-01')::text;
select ok((select base_cents = 155000 and 'ANTEILIG' = any(warnings) from public.payroll_records where id = (select v::uuid from t where k = 'rp')),
  'P9 joining on 16.11.: 15/30 calendar days of 3.100 € = 1.550 € (documented pro-rata)');
select ok((select (j ->> 'vorbereitet')::int >= 4 and j -> 'uebersprungen' @> '[{"grund":"eigene Lohnvorbereitung"}]'
             from (select public.prepare_payroll_month('2026-11-01') j) x), 'P10 monthly batch prepares all closed accounts and lists skipped ones');

-- -------------------------------------------------------------------------------------
-- O. Overtime (no double counting)
-- -------------------------------------------------------------------------------------
select throws_ok($$select public.set_payroll_overtime((select v::uuid from t where k = 'rf'), 180)$$, 'P0001', null, 'O1 never more than the approved overtime');
select throws_ok($$select public.set_payroll_overtime((select v::uuid from t where k = 'rh'), 60)$$, 'P0001', null, 'O2 no overtime pay without an agreement');
select lives_ok($$select public.set_payroll_overtime((select v::uuid from t where k = 'rf'), 120)$$, 'O3 2 h overtime paid');
select ok((select overtime_paid_sec = 7200 and overtime_cents = 5000 and preliminary_gross_cents = 305000
             from public.payroll_records where id = (select v::uuid from t where k = 'rf')),
  'O4 2 h × 25 € = 50 € on top of the salary; preliminary gross 3.050 €');

-- -------------------------------------------------------------------------------------
-- I. Bonuses, advances, deductions
-- -------------------------------------------------------------------------------------
insert into t select 'ib', public.add_payroll_item('{"employee_id":"e0000000-0000-4000-8000-000000000092","month":"2026-11-01","kind":"leistungsbonus","amount_cents":5000,"reason":"Weihnachtsaktion","internal_note":"intern: sehr gut"}')::text;
select throws_ok($$select public.submit_payroll((select v::uuid from t where k = 'rh'))$$, 'P0001', null, 'I1 unapproved items block the submission');
select throws_ok($$select public.approve_payroll_item((select v::uuid from t where k = 'ib'))$$, 'P0001', null, 'I2 the creator cannot approve their own item');
select throws_ok($$select public.add_payroll_item('{"employee_id":"e0000000-0000-4000-8000-000000000092","month":"2026-11-01","kind":"abzug","amount_cents":1000,"reason":"Schaden Föhn"}')$$,
  '23514', null, 'I3 deductions need a documented legal or contractual basis');
insert into t select 'id', public.add_payroll_item('{"employee_id":"e0000000-0000-4000-8000-000000000092","month":"2026-11-01","kind":"abzug","amount_cents":1000,"reason":"Rückzahlung Schulungskosten","legal_basis":"Rückzahlungsvereinbarung vom 01.09.2026, § 4"}')::text;
insert into t select 'iv', public.add_payroll_item('{"employee_id":"e0000000-0000-4000-8000-000000000092","month":"2026-11-01","kind":"vorschuss","amount_cents":20000,"reason":"Vorschuss am 10.11. ausgezahlt"}')::text;
select ok((select needs_professional_review from public.payroll_items where id = (select v::uuid from t where k = 'id')), 'I4 deductions are always flagged for professional review');
select throws_ok($$select public.add_payroll_item('{"employee_id":"e0000000-0000-4000-8000-000000000092","month":"2026-11-01","kind":"provision","amount_cents":1000,"reason":"Provision ohne Vereinbarung"}')$$,
  'P0001', null, 'I5 no commission without an approved agreement');
select throws_ok($$select public.add_payroll_item('{"employee_id":"e0000000-0000-4000-8000-000000000092","month":"2026-11-01","kind":"leistungsbonus","amount_cents":-100,"reason":"negativer Bonus"}')$$,
  '23514', null, 'I6 bonuses cannot be negative (no hidden deductions)');
insert into t select 'ix', public.add_payroll_item('{"employee_id":"e0000000-0000-4000-8000-000000000092","month":"2026-11-01","kind":"sonderzahlung","amount_cents":9900,"reason":"Falsch erfasst"}')::text;
select lives_ok($$select public.void_payroll_item((select v::uuid from t where k = 'ix'), 'Doppelt erfasst')$$, 'I7 items are voided with a reason');
reset role;
select throws_ok($$delete from public.payroll_items$$, '42501', null, 'I8 items are never deleted');
set local role authenticated;
select pg_temp.as_user('95');
select lives_ok($$select public.approve_payroll_item(x) from unnest(array[(select v::uuid from t where k = 'ib'), (select v::uuid from t where k = 'id'), (select v::uuid from t where k = 'iv')]) x$$,
  'I9 a second person approves the items');

-- -------------------------------------------------------------------------------------
-- W. Workflow: submit, dual approval, finalize, release, reopen
-- -------------------------------------------------------------------------------------
select pg_temp.as_user('91');
select lives_ok($$select public.submit_payroll((select v::uuid from t where k = 'rh'))$$, 'W1 submitted for review (recalculated)');
select ok((select status = 'in_pruefung' and preliminary_gross_cents = 41850 and gross_items_cents = 5000 and advances_cents = 20000 and deductions_cents = 1000
             from public.payroll_records where id = (select v::uuid from t where k = 'rh')),
  'W2 gross = 368,50 € + 50 € bonus = 418,50 €; advance (200 €) and deduction (10 €) stay on the net side');
select throws_ok($$select public.add_payroll_item('{"employee_id":"e0000000-0000-4000-8000-000000000092","month":"2026-11-01","kind":"sonderzahlung","amount_cents":100,"reason":"zu spät"}')$$,
  'P0001', null, 'W3 no item changes while under review');
select throws_ok($$select public.approve_payroll((select v::uuid from t where k = 'rh'), 'Ich habe alles geprüft')$$, 'P0001', null, 'W4 the preparer cannot approve');
select pg_temp.as_user('95');
select throws_ok($$select public.approve_payroll((select v::uuid from t where k = 'rh'))$$, 'P0001', null, 'W5 flagged deduction needs a justification on approval');
select is(public.approve_payroll((select v::uuid from t where k = 'rh'), 'Abzug laut Vereinbarung geprüft'), 'in_pruefung', 'W6 first approval (dual approval required)');
select throws_ok($$select public.approve_payroll((select v::uuid from t where k = 'rh'), 'zweites Mal ich selbst')$$, 'P0001', null, 'W7 the same person cannot approve twice');
select pg_temp.as_user('96');
select is(public.approve_payroll((select v::uuid from t where k = 'rh'), 'Zweite Prüfung ohne Befund'), 'freigegeben', 'W8 second person approves → released for finalization');
select lives_ok($$select public.finalize_payroll((select v::uuid from t where k = 'rh'))$$, 'W9 finalized');
select throws_ok($$select public.prepare_payroll('e0000000-0000-4000-8000-000000000092', '2026-11-01')$$, 'P0001', null, 'W10 a finalized month is not recalculated');
reset role;
select throws_ok($$update public.payroll_records set base_cents = 1 where id = (select v::uuid from t where k = 'rh')$$, '42501', null, 'W11 no direct changes');
select throws_ok($q$do $x$ begin perform set_config('app.payroll_write', 'on', true);
  update public.payroll_records set base_cents = 1 where id = (select v::uuid from t where k = 'rh'); end $x$ $q$, 'P0001', null, 'W12 finalized records are immutable, even inside the functions');
select throws_ok($$insert into public.payroll_records (employee_id, month) values ('e0000000-0000-4000-8000-000000000092', '2026-11-01')$$, '23505', null,
  'W13 duplicate payroll records are impossible');
select throws_ok($$update public.employee_compensation set valid_to = '2026-11-20' where employee_id = 'e0000000-0000-4000-8000-000000000092' and valid_to is null$$, 'P0001', null,
  'W14 compensation used by finalized payroll is not changed retroactively');
set local role authenticated;
select pg_temp.as_user('92', 'aal1');
select is(jsonb_array_length(public.my_payroll_summaries()), 0, 'W15 staff do not see unreleased payroll');
select pg_temp.as_user('91');
select lives_ok($$select public.release_payroll((select v::uuid from t where k = 'rh'))$$, 'W16 released to the employee');
select pg_temp.as_user('92', 'aal1');
select ok((select jsonb_array_length(j) = 1 and (j -> 0 ->> 'preliminary_gross_cents')::int = 41850 and j::text not like '%intern:%'
                  and jsonb_array_length(j -> 0 -> 'items') = 3 from (select public.my_payroll_summaries() j) x),
  'W17 employee sees their released summary (approved items, no internal notes)');
select is((select count(*) from public.payroll_records), 0::bigint, 'W18 … but never the payroll tables');
select pg_temp.as_user('93', 'aal1');
select is(jsonb_array_length(public.my_payroll_summaries()), 0, 'W19 a colleague sees nothing of it');
-- F: overtime is booked out of the time account on finalization
select pg_temp.as_user('91');
select public.submit_payroll((select v::uuid from t where k = 'rf'));
select pg_temp.as_user('95');
select public.approve_payroll((select v::uuid from t where k = 'rf'));
select pg_temp.as_user('96');
select public.approve_payroll((select v::uuid from t where k = 'rf'));
select lives_ok($$select public.finalize_payroll((select v::uuid from t where k = 'rf'))$$, 'W20 fixed salary finalized');
select ok((select seconds = -7200 and month = '2026-12-01' from public.working_time_adjustments where employee_id = 'e0000000-0000-4000-8000-000000000093' and kind = 'ueberstunden_ausgezahlt')
          and (public.working_time_month('e0000000-0000-4000-8000-000000000093', '2026-12-01') ->> 'adjustments_sec')::int = -7200,
  'W21 paid overtime is booked out of the time account (no double counting)');
-- reopen = new version, the finalized one stays
select throws_ok($$select public.reopen_payroll((select v::uuid from t where k = 'rh'), 'kurz')$$, 'P0001', null, 'W22 reopening needs a justification');
insert into t select 'rh2', public.reopen_payroll((select v::uuid from t where k = 'rh'), 'Nachzahlung Fahrtkosten vergessen')::text;
select ok((select r1.status = 'abgeschlossen' and r1.superseded_at is not null and r1.preliminary_gross_cents = 41850
                  and r2.version = 2 and r2.status = 'entwurf' and r2.previous_id = r1.id
             from public.payroll_records r1, public.payroll_records r2
            where r1.id = (select v::uuid from t where k = 'rh') and r2.id = (select v::uuid from t where k = 'rh2')),
  'W23 controlled reopening: version 2 as draft, version 1 unchanged');
-- dependent working-time account reopened → payroll flagged
select public.submit_payroll((select v::uuid from t where k = 'rp'));
select public.reopen_working_time_month('e0000000-0000-4000-8000-000000000098', '2026-11-01', 'Nachtrag Arbeitszeit');
select ok((select review_required from public.payroll_records where id = (select v::uuid from t where k = 'rp')), 'W24 reopened time account flags the payroll for review');
select pg_temp.as_user('95');
select throws_ok($$select public.approve_payroll((select v::uuid from t where k = 'rp'), 'trotzdem freigeben')$$, 'P0001', null, 'W25 flagged payroll cannot be approved');
reset role;

-- -------------------------------------------------------------------------------------
-- A. Single-admin mode, settings, commissions, exports
-- -------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('91');
update public.payroll_settings set single_admin_mode = true, single_admin_reason = 'Nur eine Person im Salon';
select is((select single_admin_mode from public.payroll_settings), false, 'A1 only the super admin changes the approval rules');
select pg_temp.as_user('97');
select throws_ok($$update public.payroll_settings set single_admin_mode = true, single_admin_reason = null$$, '23514', null, 'A2 single-admin mode needs a reason');
update public.payroll_settings set single_admin_mode = true, single_admin_reason = 'Salon mit nur einer berechtigten Person (Test)';
select pg_temp.as_user('91');
select public.submit_payroll((select v::uuid from t where k = 'rm'));
select throws_ok($$select public.approve_payroll((select v::uuid from t where k = 'rm'), 'kurz')$$, 'P0001', null, 'A3 single-admin approval needs a justification');
select pg_temp.as_user('91', 'aal1');
select throws_ok($$select public.approve_payroll((select v::uuid from t where k = 'rm'), 'Mindestlohn geprüft, Satz wird angepasst')$$, '42501', null, 'A4 … and MFA');
select pg_temp.as_user('91');
select is(public.approve_payroll((select v::uuid from t where k = 'rm'), 'Mindestlohn geprüft, Satz wird angepasst'), 'freigegeben',
  'A5 explicitly enabled single-admin approval (audited)');
select ok(exists (select 1 from public.payroll_events where record_id = (select v::uuid from t where k = 'rm') and action = 'freigabe_einzeln'),
  'A6 single-admin approval is recorded as such');
select is(public.commission_preview('e0000000-0000-4000-8000-000000000092', '2026-11-01') ->> 'vereinbarung', 'false', 'A7 no commission preview without agreement');
insert into public.commission_agreements (employee_id, valid_from, rate_bp, note) values ('e0000000-0000-4000-8000-000000000092', '2026-11-01', 1000, 'Test 10 %');
select throws_ok($$select public.approve_commission_agreement((select id from public.commission_agreements limit 1))$$, '42501', null,
  'A8 commission agreements are approved only with commission.manage');
select pg_temp.as_user('97');
select lives_ok($$select public.approve_commission_agreement((select id from public.commission_agreements limit 1))$$, 'A9 owner approves the agreement');
select ok((select (j ->> 'vereinbarung')::boolean and (j ->> 'basis_cents')::int = 0 from (select public.commission_preview('e0000000-0000-4000-8000-000000000092', '2026-11-01') j) x),
  'A10 preview from completed appointments only (none here) – never booked automatically');
select pg_temp.as_user('92', 'aal1');
select throws_ok($$select public.log_payroll_export('summary', '2026-11-01', 'e0000000-0000-4000-8000-000000000093')$$, '42501', null, 'A11 staff cannot export colleagues');
select lives_ok($$select public.log_payroll_export('summary', '2026-11-01', 'e0000000-0000-4000-8000-000000000092')$$, 'A12 own summary export allowed');
select pg_temp.as_user('91');
select lives_ok($$select public.log_payroll_export('monat', '2026-11-01')$$, 'A13 admin export allowed');
reset role;
select ok((select count(*) = 2 from audit.access_log where action = 'payroll_export' and actor_id in ('a0000000-0000-4000-8000-000000000092', 'a0000000-0000-4000-8000-000000000091')),
  'A14 exports are recorded in the access log');
select throws_ok($$update public.payroll_events set note = 'x'$$, '42501', null, 'A15 payroll history is immutable');
select ok(exists (select 1 from audit.log where table_name = 'public.payroll_records')
          and not exists (select 1 from audit.log where table_name = 'public.payroll_records'
                           and coalesce(old_data::text, '') || coalesce(new_data::text, '') like '%41850%'), 'A16 audit rows redact amounts');
select lives_ok($$delete from auth.users where id = 'a0000000-0000-4000-8000-000000000095'$$, 'A17 deleting an approver keeps the finalized records (references emptied)');
select ok((select second_approved_by is not null and approved_by is null and status = 'abgeschlossen' from public.payroll_records where id = (select v::uuid from t where k = 'rh')),
  'A18 … the finalized record is otherwise unchanged');

select * from finish();
rollback;
