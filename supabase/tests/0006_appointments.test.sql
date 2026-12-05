-- =====================================================================================
-- Security + business-rule tests for migration 20261204170000_appointments.sql
-- Same safety model: one transaction, ROLLBACK, refuses to run when any auth user exists.
-- Fixtures: admin a…61, staff A a…62 (e…62; Haarschnitt + Färben; Di–Sa 09–18), staff B a…63.
-- 2027-01-15 = Friday (Herren walk-in only), 2027-01-21 = Thursday (A on approved leave),
-- 2027-05-27 = Fronleichnam, 2027-03-30 = first Tuesday of summer time.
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

select plan(68);

select set_config('request.jwt.claims', '', true);
insert into public.employees (id, first_name, last_name, email) values
  ('e0000000-0000-4000-8000-000000000061', 'Test', 'Leitung', 'admin6@test.invalid'),
  ('e0000000-0000-4000-8000-000000000062', 'Test', 'StaffA', 'a6@test.invalid'),
  ('e0000000-0000-4000-8000-000000000063', 'Test', 'StaffB', 'b6@test.invalid');
insert into public.account_invitations (email, role, employee_id) values
  ('admin6@test.invalid', 'admin', 'e0000000-0000-4000-8000-000000000061'),
  ('a6@test.invalid', 'staff', 'e0000000-0000-4000-8000-000000000062'),
  ('b6@test.invalid', 'staff', 'e0000000-0000-4000-8000-000000000063');
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000061', 'admin6@test.invalid'), ('a0000000-0000-4000-8000-000000000062', 'a6@test.invalid'),
  ('a0000000-0000-4000-8000-000000000063', 'b6@test.invalid');
insert into public.employee_services (employee_id, service_id) values
  ('e0000000-0000-4000-8000-000000000062', 'haarschnitt'), ('e0000000-0000-4000-8000-000000000062', 'faerben');
insert into public.leave_requests (employee_id, absence_type, starts_on, ends_on, days, status)
values ('e0000000-0000-4000-8000-000000000062', 'sonstiges', '2027-01-21', '2027-01-21', 1, 'genehmigt');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000061","role":"authenticated","aal":"aal2"}', true);
select public.set_work_schedule('e0000000-0000-4000-8000-000000000062', '2027-01-01',
  '[{"weekday":2,"starts":"09:00","ends":"18:00"},{"weekday":3,"starts":"09:00","ends":"18:00"},{"weekday":4,"starts":"09:00","ends":"18:00"},
    {"weekday":5,"starts":"09:00","ends":"18:00"},{"weekday":6,"starts":"09:00","ends":"18:00"}]');
reset role;

-- -------------------------------------------------------------------------------------
-- S. Structure & cumulative grants (after Step 6)
-- -------------------------------------------------------------------------------------
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname in ('public', 'private', 'audit') and c.relkind = 'r' and not c.relrowsecurity), 0::bigint, 'S1 RLS on every table');
select set_eq($$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname in ('public', 'private', 'audit') and has_function_privilege('service_role', p.oid, 'execute') and p.proname not in ('submit_job_application', 'finalize_job_application', 'claim_email_batch', 'complete_email')$$,
  $$values ('auth_rate_limit_hit'), ('submit_appointment_request')$$, 'S2 the secret key may execute exactly the rate limiter and the public request RPC');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'audit') and has_function_privilege('anon', p.oid, 'execute') and p.proname <> 'cv_upload_allowed'), 0::bigint, 'S3 anon cannot execute any function');
select set_eq($$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute') and p.proname not in ('search_applications', 'recruitment_stats', 'application_action', 'application_cv_access', 'convert_application_to_employee', 'request_application_erasure', 'erase_application', 'application_retention_candidates', 'application_intake_cleanup') and p.proname not in ('attendance_clock', 'attendance_state', 'request_attendance_correction', 'decide_attendance_correction', 'withdraw_attendance_correction', 'attendance_days', 'working_time_month', 'close_working_time_month', 'reopen_working_time_month', 'add_working_time_adjustment', 'attendance_board', 'attendance_retention_candidates') and p.proname not in ('prepare_payroll', 'prepare_payroll_month', 'set_payroll_overtime', 'submit_payroll', 'approve_payroll', 'return_payroll_to_draft', 'finalize_payroll', 'mark_payroll_exported', 'release_payroll', 'reopen_payroll', 'add_payroll_item', 'approve_payroll_item', 'void_payroll_item', 'approve_commission_agreement', 'commission_preview', 'my_payroll_summaries', 'log_payroll_export') and p.proname not in ('notification_status', 'my_notifications', 'mark_notifications_read', 'set_notification_preference', 'messaging_contacts', 'start_conversation', 'send_message', 'my_conversations', 'mark_conversation_read', 'archive_conversation', 'search_messages', 'save_announcement', 'publish_announcement', 'archive_announcement', 'my_announcements', 'mark_announcement_read', 'email_overview') and p.proname not in ('activate_privacy_notice', 'admin_user_overview', 'set_user_role', 'set_permission_override', 'account_history', 'set_schedule_exception', 'delete_schedule_exception', 'employee_planned_breaks', 'save_service', 'document_access', 'document_access_log', 'delete_employee_document', 'admin_report', 'log_report_export', 'my_payroll_history', 'save_content_draft', 'discard_content_draft', 'publish_content', 'restore_content_version', 'media_overview', 'replace_media_file', 'delete_media', 'storage_usage')$$,
  $$values ('admin_audit_feed'), ('admin_revoke_sessions'), ('audit_account_event'), ('my_access'), ('leave_balance'), ('request_leave'),
           ('record_absence'), ('cancel_leave'), ('decide_leave'), ('set_work_schedule'), ('employee_schedule'), ('employee_accounts'),
           ('appointment_conflicts'), ('search_customers'), ('customer_duplicates'), ('merge_customers'), ('anonymize_customer'),
           ('customer_retention_candidates'), ('create_appointment'), ('appointment_action')$$,
  'S4 authenticated public RPCs (cumulative allow-list)');
select set_eq($$select (table_name::text || ':' || privilege_type::text) collate "default" from information_schema.role_table_grants
                where grantee = 'authenticated' and table_schema = 'public'
                  and table_name in ('customers', 'customer_notes', 'appointments', 'appointment_services', 'appointment_events', 'notification_events')$$,
  $$values ('customers:SELECT'), ('customer_notes:SELECT'), ('appointments:SELECT'), ('appointment_services:SELECT'),
           ('appointment_events:SELECT'), ('notification_events:SELECT')$$,
  'S5 no direct writes to appointments, snapshots, events (only RPCs); customers written column-wise');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'audit') and p.prosecdef
              and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')), 0::bigint, 'S6 SECURITY DEFINER pins search_path');
set local role anon;
select throws_ok('select * from public.customers', '42501', null, 'S7 the public cannot read customers');
select throws_ok('select * from public.appointments', '42501', null, 'S8 the public cannot read appointments');
reset role;

-- -------------------------------------------------------------------------------------
-- P. Public request (as the server would call it with the secret key)
-- -------------------------------------------------------------------------------------
set local role service_role;
select is((public.submit_appointment_request('{"first_name":"Erika","last_name":"Test","phone":"0611 123456","email":"Erika@Test.invalid",
  "audience":"damen","service_id":"faerben","date":"2027-01-15","time":"10:00","message":"bitte Rückruf","privacy_version":"2026-12","marketing":false}') ->> 'status'),
  'created', 'P1 public request for Damen on Friday is accepted');
select is((public.submit_appointment_request('{"first_name":"Erika","last_name":"Test","phone":"+49 611 123456","audience":"damen","service_id":"faerben",
  "date":"2027-01-15","time":"11:00","privacy_version":"2026-12"}') ->> 'status'), 'duplicate', 'P2 duplicate submission returns the existing request');
select throws_ok($$select public.submit_appointment_request('{"first_name":"Max","last_name":"Test","phone":"0611 999","audience":"herren","service_id":"haarschnitt","date":"2027-01-15","time":"10:00"}')$$,
  'P0001', 'ANFRAGE_WALK_IN_ONLY', 'P3 Herren on Friday is walk-in only (never silently overridden)');
select throws_ok($$select public.submit_appointment_request('{"first_name":"Max","last_name":"Test","phone":"0611 999","audience":"damen","service_id":"faerben","date":"2027-01-11","time":"10:00"}')$$,
  'P0001', 'ANFRAGE_CLOSED', 'P4 Monday is closed');
select throws_ok($$select public.submit_appointment_request('{"first_name":"Max","last_name":"Test","phone":"0611 999","audience":"damen","service_id":"faerben","date":"2027-01-16","time":"17:45"}')$$,
  'P0001', 'ANFRAGE_OUTSIDE_HOURS', 'P5 too close to closing time');
select throws_ok($$select public.submit_appointment_request('{"first_name":"Max","last_name":"Test","phone":"0611 999","audience":"kinder","service_id":"haarschnitt","date":"2027-01-12","time":"10:00"}')$$,
  'P0001', 'LEISTUNG: Diese Leistung wird für den gewählten Bereich nicht angeboten.', 'P6 service not offered for that area');
reset role;
update public.booking_settings set mode = 'DISABLED';
set local role service_role;
select throws_ok($$select public.submit_appointment_request('{"first_name":"Max","last_name":"Test","phone":"0611 999","audience":"damen","service_id":"faerben","date":"2027-01-12","time":"10:00"}')$$,
  'P0001', 'ANFRAGE_BOOKINGS_DISABLED', 'P7 disabled booking refuses public requests');
reset role;
update public.booking_settings set mode = 'REQUEST_ONLY';
select ok((select legal_basis = 'vertragsanbahnung' and marketing_consent_at is null and email = 'erika@test.invalid' and phone_e164 = '+49611123456'
             from public.customers where last_name = 'Test' and first_name = 'Erika'),
  'P8 customer stored with legal basis, normalised phone/e-mail, NO marketing consent by default');
select ok((select s.price_cents = 4800 and s.duration_min is null and s.price_version_id = (select id from public.service_price_history h where h.service_id = 'faerben' and h.audience = 'damen' and h.valid_to is null)
             from public.appointment_services s join public.appointments a on a.id = s.appointment_id where a.source = 'online'),
  'P9 price snapshot = current price version (Färben Damen 48 €), duration unknown (NULL, not invented)');
select ok((select status = 'requested' and starts_at is null and slot is null from public.appointments where source = 'online'),
  'P10 a request does not block any time slot');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000061","role":"authenticated","aal":"aal2"}', true);
select throws_ok($$select public.submit_appointment_request('{}')$$, '42501', null, 'P11 signed-in users cannot call the public RPC directly');

-- -------------------------------------------------------------------------------------
-- A. Admin workflow and availability
-- -------------------------------------------------------------------------------------
select throws_ok($$select public.appointment_action((select id from public.appointments where source = 'online'), 'confirm',
  '{"employee_id":"e0000000-0000-4000-8000-000000000062"}')$$, 'P0001', null, 'A1 confirmation without a duration is refused');
select throws_ok($$select public.appointment_action((select id from public.appointments where source = 'online'), 'confirm',
  '{"employee_id":"e0000000-0000-4000-8000-000000000063","duration_min":60}')$$, 'P0001', 'EMPLOYEE_NOT_QUALIFIED: Der Mitarbeiter führt mindestens eine der Leistungen nicht aus.',
  'A2 an unqualified employee cannot be assigned');
select lives_ok($$select public.appointment_action((select id from public.appointments where source = 'online'), 'confirm',
  '{"employee_id":"e0000000-0000-4000-8000-000000000062","duration_min":60}')$$, 'A3 admin confirms with employee + duration (wish time 10:00)');
select throws_ok($$select public.create_appointment('{"first_name":"Paul","last_name":"Kunde","phone":"0611 222","audience":"damen","services":[{"service_id":"faerben"}],
  "employee_id":"e0000000-0000-4000-8000-000000000062","date":"2027-01-15","time":"10:30","duration_min":30,"source":"telefon"}')$$,
  'P0001', 'OVERLAP: Der Mitarbeiter hat zu dieser Zeit bereits einen bestätigten Termin.', 'A4 overlapping confirmed appointments are refused');
select lives_ok($$select public.create_appointment('{"first_name":"Paul","last_name":"Kunde","phone":"0611 222","audience":"damen","services":[{"service_id":"faerben"}],
  "employee_id":"e0000000-0000-4000-8000-000000000062","date":"2027-01-15","time":"11:00","duration_min":30,"source":"telefon"}')$$,
  'A5 an adjacent appointment is fine');
select throws_ok($$select public.create_appointment('{"first_name":"Max","last_name":"Herr","phone":"0611 333","audience":"herren","services":[{"service_id":"haarschnitt"}],
  "employee_id":"e0000000-0000-4000-8000-000000000062","date":"2027-01-15","time":"14:00","duration_min":30,"source":"telefon"}')$$,
  'P0001', 'WALK_IN_ONLY: An diesem Tag werden für diesen Bereich keine Termine vergeben (nur ohne Termin).', 'A6 phone booking for Herren on Friday refused');
select throws_ok($$select public.create_appointment('{"first_name":"Max","last_name":"Herr","phone":"0611 333","audience":"herren","services":[{"service_id":"haarschnitt"}],
  "employee_id":"e0000000-0000-4000-8000-000000000062","date":"2027-01-15","time":"14:00","duration_min":30,"source":"walk_in"}')$$,
  'P0001', 'WALK_IN_NOT_TODAY: Laufkundschaft kann nur für heute erfasst werden.', 'A7 walk-ins only for today');
select throws_ok($$select public.create_appointment('{"first_name":"Ina","last_name":"Spät","phone":"0611 444","audience":"damen","services":[{"service_id":"faerben"}],
  "employee_id":"e0000000-0000-4000-8000-000000000062","date":"2027-01-12","time":"18:15","duration_min":30,"source":"telefon"}')$$,
  'P0001', 'EMPLOYEE_NO_SHIFT: Der Termin liegt außerhalb der Schicht des Mitarbeiters.', 'A8 outside the employee''s shift (salon still open)');
select throws_ok($$select public.create_appointment('{"first_name":"Ina","last_name":"Spät","phone":"0611 444","audience":"damen","services":[{"service_id":"faerben"}],
  "employee_id":"e0000000-0000-4000-8000-000000000062","date":"2027-01-21","time":"10:00","duration_min":30,"source":"telefon"}')$$,
  'P0001', 'EMPLOYEE_ABSENT: Der Mitarbeiter ist an diesem Tag abwesend.', 'A9 employee on approved leave');
select throws_ok($$select public.create_appointment('{"first_name":"Ina","last_name":"Spät","phone":"0611 444","audience":"damen","services":[{"service_id":"faerben"}],
  "employee_id":"e0000000-0000-4000-8000-000000000062","date":"2027-05-27","time":"10:00","duration_min":30,"source":"telefon"}')$$,
  'P0001', 'SALON_CLOSED: Der Salon ist zu dieser Zeit geschlossen.', 'A10 public holiday (salon closed)');
select lives_ok($$select public.create_appointment('{"first_name":"Ina","last_name":"Sommer","phone":"0611 555","audience":"damen","services":[{"service_id":"faerben"}],
  "employee_id":"e0000000-0000-4000-8000-000000000062","date":"2027-03-30","time":"09:00","duration_min":45,"source":"telefon"}')$$, 'A11 appointment on the first summer-time Tuesday');
reset role;
select is((select starts_at from public.appointments where customer_name = 'Ina Sommer'), '2027-03-30 07:00+00'::timestamptz, 'A12 09:00 Berlin in summer = 07:00 UTC (DST-correct)');
set local role authenticated;
select ok((select count(*) > 0 from public.appointment_conflicts('e0000000-0000-4000-8000-000000000062', '2027-01-15', '10:15', 30, array['faerben'], 'damen')),
  'A13 conflict check reports a clash for the dialog');
select is((select count(*) from public.appointment_conflicts('e0000000-0000-4000-8000-000000000062', '2027-01-15', '15:00', 30, array['faerben'], 'damen')), 0::bigint,
  'A14 conflict check is empty for a free slot');
select lives_ok($$select public.appointment_action((select id from public.appointments where source = 'online'), 'reschedule', '{"date":"2027-01-15","time":"12:00"}')$$,
  'A15 admin reschedules the confirmed appointment');
select throws_ok($$select public.appointment_action((select id from public.appointments where source = 'online'), 'complete')$$, 'P0001', 'Der Termin hat noch nicht begonnen.',
  'A16 a future appointment cannot be completed');
select throws_ok($$select public.appointment_action((select id from public.appointments where source = 'online'), 'reject', '{"reason":"Test"}')$$, 'P0001', null,
  'A17 a confirmed appointment cannot be "rejected" (invalid transition)');
select throws_ok($$select public.appointment_action((select id from public.appointments where customer_name = 'Paul Kunde'), 'cancel')$$, '22023', null,
  'A18 cancellation needs a reason');
select lives_ok($$select public.appointment_action((select id from public.appointments where customer_name = 'Paul Kunde'), 'cancel', '{"reason":"Kunde hat abgesagt"}')$$,
  'A19 cancellation with reason');
select throws_ok($$select public.appointment_action((select id from public.appointments where customer_name = 'Paul Kunde'), 'reschedule', '{"date":"2027-01-16","time":"10:00"}')$$,
  'P0001', null, 'A20 a cancelled appointment cannot be changed any more');
reset role;
select ok((select array_agg(distinct kind) @> array['appointment_requested', 'appointment_confirmed', 'appointment_assigned', 'appointment_rescheduled', 'appointment_cancelled']
             from public.notification_events), 'A21 notification events prepared for request, confirmation, assignment, rescheduling, cancellation');
select ok((select count(*) >= 3 from public.appointment_events e join public.appointments a on a.id = e.appointment_id where a.source = 'online'),
  'A22 appointment history records request, confirmation and rescheduling');
select ok(not exists (select 1 from public.notification_events where payload ?| array['customer_name', 'customer_phone', 'email', 'phone']),
  'A23 notification events contain no customer contact data');
select throws_ok($$update public.appointment_services set price_cents = 1$$, '42501', null, 'A24 price snapshots are immutable (even for the owner)');
update public.service_prices set price_cents = 5000, price_kurz_cents = 5000 where service_id = 'faerben' and audience = 'damen';
select is((select s.price_cents from public.appointment_services s join public.appointments a on a.id = s.appointment_id where a.source = 'online'), 4800,
  'A25 a later price change does not touch the booked snapshot');

-- -------------------------------------------------------------------------------------
-- T. Staff
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000061","role":"authenticated","aal":"aal2"}', true);
select lives_ok($$select public.create_appointment('{"first_name":"Lena","last_name":"Anfrage","phone":"0611 666","audience":"damen","services":[{"service_id":"faerben"}],
  "employee_id":"e0000000-0000-4000-8000-000000000062","date":"2027-01-13","time":"10:00","duration_min":30,"status":"requested","source":"telefon"}')$$,
  'T1 admin records a request assigned to staff A');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000062","role":"authenticated","aal":"aal1"}', true);
select ok((select count(*) > 0 and bool_and(employee_id = 'e0000000-0000-4000-8000-000000000062') from public.appointments), 'T2 staff A sees only own appointments');
select is((select count(*) from public.customers), 0::bigint, 'T3 staff cannot read customer profiles');
select throws_ok($$select public.appointment_action((select id from public.appointments where customer_name = 'Ina Sommer'), 'reschedule', '{"date":"2027-03-31","time":"10:00"}')$$,
  '42501', null, 'T4 staff cannot reschedule');
select lives_ok($$select public.appointment_action((select id from public.appointments where customer_name = 'Lena Anfrage'), 'confirm')$$,
  'T5 staff accepts an own request (salon policy allows it)');
select throws_ok($$select public.appointment_action((select id from public.appointments where customer_name = 'Ina Sommer'), 'cancel', '{"reason":"krank"}')$$,
  '42501', null, 'T6 staff cannot cancel (policy off by default)');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000063","role":"authenticated","aal":"aal1"}', true);
select is((select count(*) from public.appointments), 0::bigint, 'T7 staff B sees none of staff A''s appointments');
select throws_ok($$select public.appointment_action('00000000-0000-4000-8000-000000000000', 'confirm')$$, '42501', null, 'T8 staff B cannot act on foreign appointments');
reset role;
update public.booking_settings set staff_may_decide_own = false;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000061","role":"authenticated","aal":"aal2"}', true);
select public.create_appointment('{"first_name":"Lena","last_name":"Zwei","phone":"0611 667","audience":"damen","services":[{"service_id":"faerben"}],
  "employee_id":"e0000000-0000-4000-8000-000000000062","date":"2027-01-14","time":"10:00","duration_min":30,"status":"requested","source":"telefon"}');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000062","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select public.appointment_action((select id from public.appointments where customer_name = 'Lena Zwei'), 'reject', '{"reason":"keine Zeit"}')$$,
  '42501', null, 'T9 with the policy switched off staff cannot decide');

-- -------------------------------------------------------------------------------------
-- C. Customers
-- -------------------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000061","role":"authenticated","aal":"aal2"}', true);
select ok((select count(*) = 1 and max(total) = 1 from public.search_customers('0611 123456')), 'C1 search finds a customer by phone (with total for pagination)');
select ok((select count(*) >= 1 from public.search_customers('erika')), 'C2 search by name (case-insensitive)');
select lives_ok($$insert into public.customers (first_name, last_name, phone_display, source) values ('Erika', 'Test-Doppelt', '0611/123456', 'telefon')$$,
  'C3 admin creates a second profile with the same phone');
select is((select reason from public.customer_duplicates((select id from public.customers where last_name = 'Test' and first_name = 'Erika')) limit 1),
  'Gleiche Telefonnummer', 'C4 duplicate detection by phone');
select lives_ok($$select public.merge_customers((select id from public.customers where last_name = 'Test' and first_name = 'Erika'),
  (select id from public.customers where last_name = 'Test-Doppelt'), 'Doppelt angelegt (Test)')$$, 'C5 controlled merge with reason');
select is((select count(*) from public.search_customers('Test-Doppelt')), 0::bigint, 'C6 the merged profile no longer appears');
select throws_ok($$select public.anonymize_customer((select id from public.customers where last_name = 'Sommer'), 'Löschwunsch (Test)')$$,
  'P0001', null, 'C7 anonymisation refused while future appointments exist');
select lives_ok($$insert into public.customers (first_name, last_name, phone_display, source) values ('Otto', 'Löschen', '0611 777', 'telefon')$$, 'C8 customer without appointments');
select lives_ok($$select public.anonymize_customer((select id from public.customers where last_name = 'Löschen'), 'Löschwunsch nach Art. 17 (Test)')$$, 'C9 GDPR anonymisation');
select ok((select first_name = 'Gelöschter' and phone_e164 is null and email is null and anonymized_at is not null from public.customers where id =
             (select id from public.customers where first_name = 'Gelöschter' limit 1)), 'C10 personal data removed, record kept');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000062","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select public.merge_customers(gen_random_uuid(), gen_random_uuid(), 'nicht erlaubt')$$, '42501', null, 'C11 staff cannot merge customers');
select throws_ok($$insert into public.customer_notes (customer_id, text) values (gen_random_uuid(), 'Test')$$, '42501', null, 'C12 staff cannot write customer notes');
reset role;
select ok(not exists (select 1 from public.customers where marketing_consent_at is not null), 'C13 nobody was enrolled in marketing automatically');
-- regression (fix 20261204174000): FK "created_by → NULL" on an inactive employee's assignment
update public.employees set employment_status = 'terminated', employment_end = '2026-12-31' where id = 'e0000000-0000-4000-8000-000000000063';
insert into public.employee_services (employee_id, service_id) select 'e0000000-0000-4000-8000-000000000062', 'bartrasur';
update public.employees set employment_status = 'terminated', employment_end = '2026-12-31' where id = 'e0000000-0000-4000-8000-000000000062';
select lives_ok($$update public.employee_services set created_by = null where employee_id = 'e0000000-0000-4000-8000-000000000062'$$,
  'R1 clearing created_by on a terminated employee''s assignments works (user deletion is not blocked)');
select throws_ok($$insert into public.employee_services (employee_id, service_id) values ('e0000000-0000-4000-8000-000000000062', 'waschen-styling')$$,
  '23514', null, 'R2 new assignments for inactive employees are still refused');

select * from finish();
rollback;
