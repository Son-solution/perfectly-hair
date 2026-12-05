-- =====================================================================================
-- Security + behaviour tests for migration 20261206100000_administration.sql (Step 11)
-- Same safety model: one transaction, ROLLBACK, refuses to run when any auth user exists.
-- Users: admin A (…b1), staff S1 (…b2), staff S2 (…b3), super admin O (…b4).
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

select plan(119);

select set_config('request.jwt.claims', '', true);
insert into public.employees (id, first_name, last_name, email) values
  ('e0000000-0000-4000-8000-0000000000b1', 'Anna', 'Leitung', 'a11@test.invalid'),
  ('e0000000-0000-4000-8000-0000000000b2', 'Sina', 'Eins', 's11@test.invalid'),
  ('e0000000-0000-4000-8000-0000000000b3', 'Sven', 'Zwei', 's12@test.invalid'),
  ('e0000000-0000-4000-8000-0000000000b4', 'Otto', 'Inhaber', 'o11@test.invalid');
insert into public.account_invitations (email, role, employee_id) values
  ('a11@test.invalid', 'admin', 'e0000000-0000-4000-8000-0000000000b1'), ('s11@test.invalid', 'staff', 'e0000000-0000-4000-8000-0000000000b2'),
  ('s12@test.invalid', 'staff', 'e0000000-0000-4000-8000-0000000000b3'), ('o11@test.invalid', 'super_admin', 'e0000000-0000-4000-8000-0000000000b4');
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-0000000000b1', 'a11@test.invalid'), ('a0000000-0000-4000-8000-0000000000b2', 's11@test.invalid'),
  ('a0000000-0000-4000-8000-0000000000b3', 's12@test.invalid'), ('a0000000-0000-4000-8000-0000000000b4', 'o11@test.invalid');

create temporary table t (k text primary key, v text) on commit drop;
grant all on t to anon, authenticated, service_role;
create function pg_temp.as_user(p text, p_aal text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', 'a0000000-0000-4000-8000-0000000000' || p, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;
create function pg_temp.owner() returns void language sql as $$ select set_config('request.jwt.claims', '', true); $$;

-- -------------------------------------------------------------------------------------
-- S. Structure & cumulative grants (after Step 11)
-- -------------------------------------------------------------------------------------
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname in ('public', 'private', 'audit') and c.relkind = 'r' and not c.relrowsecurity), 0::bigint, 'S1 RLS on every table');
select set_eq($$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname in ('public', 'private', 'audit') and has_function_privilege('service_role', p.oid, 'execute')$$,
  $$values ('auth_rate_limit_hit'), ('submit_appointment_request'), ('submit_job_application'), ('finalize_job_application'), ('claim_email_batch'), ('complete_email')$$,
  'S2 the secret key gains nothing in Step 11');
select set_eq($$select (table_name::text || ':' || privilege_type::text) collate "default" from information_schema.role_table_grants
                where grantee = 'authenticated' and table_schema = 'public'
                  and table_name in ('work_schedule_breaks', 'schedule_exception_breaks', 'site_content', 'site_content_versions')$$,
  $$values ('work_schedule_breaks:SELECT'), ('schedule_exception_breaks:SELECT'), ('site_content:SELECT'), ('site_content_versions:SELECT')$$,
  'S3 breaks and CMS documents are written only through RPCs');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'audit') and p.prosecdef
              and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')), 0::bigint, 'S4 SECURITY DEFINER pins search_path');
select set_eq($$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute')$$,
  $$values ('admin_audit_feed'), ('admin_revoke_sessions'), ('audit_account_event'), ('my_access'), ('leave_balance'), ('request_leave'), ('record_absence'), ('cancel_leave'), ('decide_leave'), ('set_work_schedule'), ('employee_schedule'), ('employee_accounts'), ('appointment_conflicts'), ('search_customers'), ('customer_duplicates'), ('merge_customers'), ('anonymize_customer'), ('customer_retention_candidates'), ('create_appointment'), ('appointment_action'), ('search_applications'), ('recruitment_stats'), ('application_action'), ('application_cv_access'), ('convert_application_to_employee'), ('request_application_erasure'), ('erase_application'), ('application_retention_candidates'), ('application_intake_cleanup'), ('attendance_clock'), ('attendance_state'), ('request_attendance_correction'), ('decide_attendance_correction'), ('withdraw_attendance_correction'), ('attendance_days'), ('working_time_month'), ('close_working_time_month'), ('reopen_working_time_month'), ('add_working_time_adjustment'), ('attendance_board'), ('attendance_retention_candidates'), ('prepare_payroll'), ('prepare_payroll_month'), ('set_payroll_overtime'), ('submit_payroll'), ('approve_payroll'), ('return_payroll_to_draft'), ('finalize_payroll'), ('mark_payroll_exported'), ('release_payroll'), ('reopen_payroll'), ('add_payroll_item'), ('approve_payroll_item'), ('void_payroll_item'), ('approve_commission_agreement'), ('commission_preview'), ('my_payroll_summaries'), ('log_payroll_export'), ('notification_status'), ('my_notifications'), ('mark_notifications_read'), ('set_notification_preference'), ('messaging_contacts'), ('start_conversation'), ('send_message'), ('my_conversations'), ('mark_conversation_read'), ('archive_conversation'), ('search_messages'), ('save_announcement'), ('publish_announcement'), ('archive_announcement'), ('my_announcements'), ('mark_announcement_read'), ('email_overview'),
           ('activate_privacy_notice'), ('admin_user_overview'), ('set_user_role'), ('set_permission_override'), ('account_history'), ('set_schedule_exception'), ('delete_schedule_exception'), ('employee_planned_breaks'), ('save_service'), ('document_access'), ('document_access_log'), ('delete_employee_document'), ('admin_report'), ('log_report_export'), ('my_payroll_history'), ('save_content_draft'), ('discard_content_draft'), ('publish_content'), ('restore_content_version'), ('media_overview'), ('replace_media_file'), ('delete_media'), ('storage_usage')$$,
  'S4b authenticated public RPCs (cumulative allow-list after Step 11)');
select is((select count(*) from public.permissions), 24::bigint, 'S5 permission catalogue unchanged (24)');
select ok((select public from storage.buckets where id = 'website-media') and not (select public from storage.buckets where id = 'hr-documents')
          and not (select public from storage.buckets where id = 'employee-photos') and not (select public from storage.buckets where id = 'applications'),
  'S6 only website media is public; HR, photos and applications stay private');
select is((select count(*) from public.locations), 1::bigint, 'S7 no fictional location was created');
select is((select count(*) from public.service_prices where duration_min is not null), 0::bigint, 'S8 no service duration was invented');

-- -------------------------------------------------------------------------------------
-- P. Users, roles, per-user permissions, history  (from here on: API role "authenticated")
-- -------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('b1');
select throws_ok($$select public.set_user_role('a0000000-0000-4000-8000-0000000000b2', 'admin', 'Befoerderung Test')$$, '42501', null, 'P1 an admin cannot change roles');
select throws_ok($$select public.set_permission_override('a0000000-0000-4000-8000-0000000000b3', 'reports.view', 'grant', 'Testfreigabe')$$, '42501', null, 'P2 an admin cannot change permissions');
select ok((select count(*) from public.admin_user_overview()) = 4 and (select bool_and(overrides is null) from public.admin_user_overview()),
  'P3 admins see the user overview but not the override details');
select pg_temp.as_user('b1', 'aal1');
select is((select count(*) from public.admin_user_overview()), 0::bigint, 'P4 no user overview without MFA');
select pg_temp.as_user('b2');
select is((select count(*) from public.admin_user_overview()), 0::bigint, 'P5 staff see no user overview');

select pg_temp.as_user('b4');
select throws_ok($$select public.set_user_role('a0000000-0000-4000-8000-0000000000b4', 'admin', 'Selbst herabstufen')$$, '42501', null, 'P6 own role cannot be changed');
select throws_ok($$select public.set_user_role('a0000000-0000-4000-8000-0000000000b2', 'admin', 'x')$$, '22023', null, 'P7 a role change needs a reason');
select lives_ok($$select public.set_user_role('a0000000-0000-4000-8000-0000000000b2', 'admin', 'Uebernimmt Leitung Test')$$, 'P8 the super admin changes a role');
select is((select role::text from public.profiles where id = 'a0000000-0000-4000-8000-0000000000b2'), 'admin', 'P9 role stored');
select lives_ok($$select public.set_user_role('a0000000-0000-4000-8000-0000000000b2', 'staff', 'Zurueck zur Mitarbeiterrolle')$$, 'P10 role change reverted');
select throws_ok($$select public.set_permission_override('a0000000-0000-4000-8000-0000000000b3', 'roles.manage', 'grant', 'Eskalation Test')$$, '42501', null,
  'P11 super-admin-only rights can never be granted individually');
select throws_ok($$select public.set_permission_override('a0000000-0000-4000-8000-0000000000b4', 'reports.view', 'revoke', 'Selbst aendern')$$, '42501', null,
  'P12 own permissions cannot be changed');
select lives_ok($$select public.set_permission_override('a0000000-0000-4000-8000-0000000000b3', 'reports.view', 'grant', 'Berichte fuer Schichtleitung')$$, 'P13 a permission is granted individually');
select pg_temp.as_user('b3');
select ok(private.has_permission('reports.view'), 'P14 the grant is effective');
select pg_temp.as_user('b4');
select lives_ok($$select public.set_permission_override('a0000000-0000-4000-8000-0000000000b3', 'leave.request_own', 'revoke', 'Kein Urlaubsantrag ueber Portal')$$, 'P15 a default right is revoked individually');
select pg_temp.as_user('b3');
select ok(not private.has_permission('leave.request_own'), 'P16 the revocation is effective');
select pg_temp.as_user('b4');
select lives_ok($$select public.set_permission_override('a0000000-0000-4000-8000-0000000000b3', 'leave.request_own', null, 'Zurueck zum Rollenstandard')$$, 'P17 back to the role default');
select pg_temp.as_user('b3');
select ok(private.has_permission('leave.request_own'), 'P18 role default restored');
select pg_temp.as_user('b4');
select ok((select count(*) from public.account_history('a0000000-0000-4000-8000-0000000000b3') where reason = 'Berichte fuer Schichtleitung') >= 1
          and (select count(*) from public.account_history('a0000000-0000-4000-8000-0000000000b2') where reason = 'Uebernimmt Leitung Test') >= 1,
  'P19 permission and role history with reasons');
select ok((select jsonb_array_length(overrides) from public.admin_user_overview() where user_id = 'a0000000-0000-4000-8000-0000000000b3') = 1,
  'P20 the super admin sees individual overrides');
select pg_temp.as_user('b2');
select is((select count(*) from public.account_history('a0000000-0000-4000-8000-0000000000b3')), 0::bigint, 'P21 staff see no account history');

-- -------------------------------------------------------------------------------------
-- B. Planned breaks, appointment availability, conflicts
-- -------------------------------------------------------------------------------------
select pg_temp.as_user('b1');
select lives_ok($$select public.set_work_schedule('e0000000-0000-4000-8000-0000000000b2', '2027-01-04',
  '[{"weekday":2,"starts":"09:00","ends":"18:00","breaks":[{"starts":"12:00","ends":"12:30"},{"starts":"15:30","ends":"15:45"}]}]')$$,
  'B1 a weekly shift with two exact planned breaks');
select is((select s.break_minutes from public.work_schedule_shifts s join public.work_schedules w on w.id = s.schedule_id
            where w.employee_id = 'e0000000-0000-4000-8000-0000000000b2' and s.weekday = 2), 45, 'B2 planned break minutes = sum of the planned breaks');
select throws_ok($$select public.set_work_schedule('e0000000-0000-4000-8000-0000000000b2', '2027-01-04',
  '[{"weekday":2,"starts":"09:00","ends":"18:00","breaks":[{"starts":"08:00","ends":"08:30"}]}]')$$, '23514', null, 'B3 a break outside the shift is refused');
select throws_ok($$select public.set_work_schedule('e0000000-0000-4000-8000-0000000000b2', '2027-01-04',
  '[{"weekday":2,"starts":"09:00","ends":"18:00","breaks":[{"starts":"12:00","ends":"12:30"},{"starts":"12:15","ends":"12:45"}]}]')$$, 'P0001', null, 'B4 overlapping breaks are refused');
reset role;
insert into public.employee_services (employee_id, service_id) values ('e0000000-0000-4000-8000-0000000000b2', 'cut-and-go');
set local role authenticated;
select ok(exists (select 1 from public.appointment_conflicts('e0000000-0000-4000-8000-0000000000b2', '2027-03-09', '12:15', 30, array['cut-and-go'], 'damen') where code = 'EMPLOYEE_BREAK'),
  'B5 an appointment inside a planned break is blocked');
select ok(not exists (select 1 from public.appointment_conflicts('e0000000-0000-4000-8000-0000000000b2', '2027-03-09', '10:00', 30, array['cut-and-go'], 'damen')),
  'B6 an appointment outside the breaks is possible');
select ok(exists (select 1 from public.appointment_conflicts('e0000000-0000-4000-8000-0000000000b2', '2027-03-09', '11:45', 30, array['cut-and-go'], 'damen') where code = 'EMPLOYEE_BREAK'),
  'B7 partial overlap with a break is blocked');
reset role;
select pg_temp.owner();
insert into public.appointments (id, customer_name, audience, employee_id, status, source, starts_at, ends_at)
values ('c0000000-0000-4000-8000-0000000000b1', 'Test Kunde', 'damen', 'e0000000-0000-4000-8000-0000000000b2', 'confirmed', 'telefon',
        private.local_to_utc('2027-03-09', '14:00', 'Europe/Berlin'), private.local_to_utc('2027-03-09', '14:30', 'Europe/Berlin'));
set local role authenticated;
select pg_temp.as_user('b1');
select throws_like($$select public.set_work_schedule('e0000000-0000-4000-8000-0000000000b2', '2027-01-04',
  '[{"weekday":2,"starts":"09:00","ends":"18:00","breaks":[{"starts":"14:00","ends":"14:30"}]}]')$$, 'KONFLIKT%', 'B8 a new break over a confirmed appointment needs an explicit resolution');
select ok((select count(*) from public.work_schedule_breaks b join public.work_schedule_shifts s on s.id = b.shift_id join public.work_schedules w on w.id = s.schedule_id
            where w.employee_id = 'e0000000-0000-4000-8000-0000000000b2' and b.starts = '12:00') = 1, 'B9 the refused change left the plan untouched');
select lives_ok($$select public.set_work_schedule('e0000000-0000-4000-8000-0000000000b2', '2027-01-04',
  '[{"weekday":2,"starts":"09:00","ends":"18:00","breaks":[{"starts":"14:00","ends":"14:30"}]}]', null, 'termine_beibehalten')$$, 'B10 keeping the appointment is an explicit decision');
reset role;
select ok(exists (select 1 from audit.access_log where action = 'plan_conflict_kept' and record_id = 'e0000000-0000-4000-8000-0000000000b2'), 'B11 the decision is logged');
set local role authenticated;
select is((select status::text from public.appointments where id = 'c0000000-0000-4000-8000-0000000000b1'), 'confirmed', 'B12 appointments are never changed silently');
select lives_ok($$select public.set_work_schedule('e0000000-0000-4000-8000-0000000000b2', '2027-01-04',
  '[{"weekday":2,"starts":"09:00","ends":"18:00","breaks":[{"starts":"12:00","ends":"12:30"}]}]')$$, 'B13 plan restored');
select throws_like($$select public.set_schedule_exception('e0000000-0000-4000-8000-0000000000b2', '2027-03-09', true)$$, 'KONFLIKT%',
  'B14 a day off over a confirmed appointment needs an explicit resolution');
select lives_ok($$select public.set_schedule_exception('e0000000-0000-4000-8000-0000000000b2', '2027-03-16', false,
  '[{"starts":"10:00","ends":"16:00","breaks":[{"starts":"13:00","ends":"13:20"}]}]', 'Kurzer Tag')$$, 'B15 a date exception with its own planned break');
select ok(exists (select 1 from public.employee_planned_breaks('e0000000-0000-4000-8000-0000000000b2', '2027-03-16', '2027-03-16') where starts = '13:00')
          and not exists (select 1 from public.employee_planned_breaks('e0000000-0000-4000-8000-0000000000b2', '2027-03-16', '2027-03-16') where starts = '12:00'),
  'B16 the date exception replaces the recurring breaks');
select pg_temp.as_user('b3');
select throws_ok($$select * from public.employee_planned_breaks('e0000000-0000-4000-8000-0000000000b2', '2027-03-09', '2027-03-09')$$, '42501', null,
  'B17 colleagues cannot read other plans');
select pg_temp.as_user('b2');
select ok((select count(*) from public.employee_planned_breaks('e0000000-0000-4000-8000-0000000000b2', '2027-03-09', '2027-03-09')) = 1, 'B18 staff see their own planned breaks');
reset role;
select is((select count(*) from public.attendance_breaks where employee_id = 'e0000000-0000-4000-8000-0000000000b2'), 0::bigint,
  'B19 planned breaks never create or deduct attendance breaks');
set local role authenticated;

-- -------------------------------------------------------------------------------------
-- V. Services, prices, durations, history
-- -------------------------------------------------------------------------------------
select pg_temp.as_user('b2');
select throws_ok($$select public.save_service('{"name":"Test Glanzpflege"}')$$, '42501', null, 'V1 staff cannot edit the catalogue');
select pg_temp.as_user('b1', 'aal1');
select throws_ok($$select public.save_service('{"name":"Test Glanzpflege"}')$$, '42501', null, 'V2 no catalogue changes without MFA');
select pg_temp.as_user('b1');
insert into t values ('svc', public.save_service('{"name":"Test Glänzpflege","prices":[{"audience":"damen","price_cents":3000,"duration_min":40}]}'));
select ok((select v from t where k = 'svc') = 'test-glaenzpflege'
          and not (select is_visible from public.services where id = 'test-glaenzpflege'), 'V3 new service: readable id, hidden until published');
select is((select count(*) from public.service_price_history where service_id = 'test-glaenzpflege'), 1::bigint, 'V4 first price version recorded');
select lives_ok($$select public.save_service('{"id":"test-glaenzpflege","name":"Test Glänzpflege","prices":[{"audience":"damen","price_cents":3200,"duration_min":45},{"audience":"herren","price_cents":2000,"price_is_from":true}]}')$$,
  'V5 price, duration and a new audience price in one save');
select ok((select count(*) from public.service_price_history where service_id = 'test-glaenzpflege' and audience = 'damen') = 2
          and (select count(*) from public.service_price_history where service_id = 'test-glaenzpflege' and audience = 'damen' and valid_to is null) = 1
          and (select duration_min from public.service_prices where service_id = 'test-glaenzpflege' and audience = 'damen') = 45,
  'V6 history keeps the old price, exactly one current version');
select lives_ok($$select public.save_service('{"id":"test-glaenzpflege","name":"Test Glänzpflege","prices":[{"audience":"damen","price_cents":3200,"duration_min":45}]}')$$, 'V7 an audience price is removed');
select ok(not exists (select 1 from public.service_prices where service_id = 'test-glaenzpflege' and audience = 'herren')
          and exists (select 1 from public.service_price_history where service_id = 'test-glaenzpflege' and audience = 'herren'), 'V8 removed price stays in the history');
select throws_ok($$select public.save_service('{"name":"Haarschnitt"}')$$, 'P0001', null, 'V9 duplicate service names are refused');
select throws_ok($$select public.save_service('{"id":"test-glaenzpflege","name":"Test Glänzpflege","prices":[{"audience":"damen","price_cents":3000,"kurz":3300,"mittel":3600}]}')$$,
  '23514', null, 'V10 length prices must match the "from" price rule');
select lives_ok($$select public.save_service('{"id":"test-glaenzpflege","name":"Test Glänzpflege","is_visible":true,"prices":[{"audience":"damen","price_cents":3200,"duration_min":45}]}')$$, 'V11 explicit publication');
set local role anon;
select ok(exists (select 1 from public.services where id = 'test-glaenzpflege'), 'V12 only now the public sees the service');
set local role authenticated;
select pg_temp.as_user('b1');
select is((select price_cents from public.service_prices where service_id = 'haarschnitt' and audience = 'herren'), 2500, 'V13 existing catalogue values untouched');

-- -------------------------------------------------------------------------------------
-- D. Employee documents, photos, team profiles
-- -------------------------------------------------------------------------------------
reset role;
select pg_temp.owner();
insert into public.employee_documents (id, employee_id, kind, title, storage_path, mime_type, size_bytes, shared_with_employee) values
  ('d0000000-0000-4000-8000-0000000000b1', 'e0000000-0000-4000-8000-0000000000b2', 'vertrag', 'Arbeitsvertrag', 'e0000000-0000-4000-8000-0000000000b2/vertrag.pdf', 'application/pdf', 1000, true),
  ('d0000000-0000-4000-8000-0000000000b2', 'e0000000-0000-4000-8000-0000000000b2', 'sonstiges', 'Interne Notiz', 'e0000000-0000-4000-8000-0000000000b2/intern.pdf', 'application/pdf', 1000, false);
set local role authenticated;
select pg_temp.as_user('b2');
select is(public.document_access('d0000000-0000-4000-8000-0000000000b1'), 'e0000000-0000-4000-8000-0000000000b2/vertrag.pdf', 'D1 employees open their shared documents');
select throws_ok($$select public.document_access('d0000000-0000-4000-8000-0000000000b2')$$, '42501', null, 'D2 unshared documents stay closed');
select pg_temp.as_user('b3');
select throws_ok($$select public.document_access('d0000000-0000-4000-8000-0000000000b1')$$, '42501', null, 'D3 colleagues never see documents');
select pg_temp.as_user('b1');
select ok((select count(*) from public.document_access_log('e0000000-0000-4000-8000-0000000000b2') where action = 'document_download') = 1, 'D4 every download is logged');
select throws_like($$select public.delete_employee_document('d0000000-0000-4000-8000-0000000000b2', 'Nicht mehr benoetigt')$$, 'ARCHIV%', 'D5 only archived documents can be deleted');
update public.employee_documents set archived_at = now(), retain_until = '2030-12-31' where id = 'd0000000-0000-4000-8000-0000000000b2';
select throws_like($$select public.delete_employee_document('d0000000-0000-4000-8000-0000000000b2', 'Nicht mehr benoetigt')$$, 'AUFBEWAHRUNG%', 'D6 retention periods block deletion');
update public.employee_documents set retain_until = null where id = 'd0000000-0000-4000-8000-0000000000b2';
select is(public.delete_employee_document('d0000000-0000-4000-8000-0000000000b2', 'Nicht mehr benoetigt'), 'e0000000-0000-4000-8000-0000000000b2/intern.pdf', 'D7 deletion with reason returns the file to remove');
reset role;
select ok(exists (select 1 from audit.access_log where action = 'document_deleted' and record_id = 'd0000000-0000-4000-8000-0000000000b2'), 'D8 deletion is logged');
set local role authenticated;
select pg_temp.as_user('b2');
select is((select count(*) from public.document_access_log('e0000000-0000-4000-8000-0000000000b2')), 0::bigint, 'D9 the access history is for managers only');
select pg_temp.as_user('b1');
select throws_ok($$update public.employees set photo_path = '../../etc/passwd' where id = 'e0000000-0000-4000-8000-0000000000b2'$$, '23514', null, 'D10 photo paths are validated');
select throws_ok($$insert into public.employee_public_profiles (employee_id, slug, display_name, is_visible) values ('e0000000-0000-4000-8000-0000000000b2', 'sina', 'Sina', true)$$,
  '23514', null, 'D11 no publication without recorded consent');
insert into public.employee_public_profiles (employee_id, slug, display_name) values ('e0000000-0000-4000-8000-0000000000b2', 'sina', 'Sina');
update public.employee_public_profiles set consent_at = now(), consent_note = 'schriftlich', is_visible = true where employee_id = 'e0000000-0000-4000-8000-0000000000b2';
select ok((select is_visible and consent_recorded_by = 'a0000000-0000-4000-8000-0000000000b1' from public.employee_public_profiles where employee_id = 'e0000000-0000-4000-8000-0000000000b2'),
  'D12 consent is recorded with who/when');
update public.employee_public_profiles set consent_at = null where employee_id = 'e0000000-0000-4000-8000-0000000000b2';
select ok((select not is_visible and consent_withdrawn_at is not null from public.employee_public_profiles where employee_id = 'e0000000-0000-4000-8000-0000000000b2'),
  'D13 withdrawing consent unpublishes immediately');

-- -------------------------------------------------------------------------------------
-- L. Locations
-- -------------------------------------------------------------------------------------
select pg_temp.as_user('b2');
select throws_ok($$insert into public.locations (slug, name) values ('filiale-test', 'Filiale Test')$$, '42501', null, 'L1 staff cannot create locations');
select pg_temp.as_user('b1');
select throws_ok($$insert into public.locations (slug, name, is_default) values ('filiale-test', 'Filiale Test', true)$$, '42501', null, 'L2 nobody creates a second default location');
insert into public.locations (slug, name, holiday_region) values ('filiale-test', 'Filiale Test', 'DE-HE');
select ok((select mode::text from public.booking_settings b join public.locations l on l.id = b.location_id where l.slug = 'filiale-test') = 'REQUEST_ONLY'
          and (select count(*) from public.audience_booking_rules r join public.locations l on l.id = r.location_id where l.slug = 'filiale-test') = 3,
  'L3 a new location starts with safe booking defaults');
select ok((select is_default from public.locations where slug = 'hauptsalon'), 'L4 the current salon stays the default location');

-- -------------------------------------------------------------------------------------
-- R. Reports and exports
-- -------------------------------------------------------------------------------------
select pg_temp.as_user('b2');
select throws_ok($$select public.admin_report('termine', '2027-01-01', '2027-03-31')$$, '42501', null, 'R1 staff cannot run reports');
select pg_temp.as_user('b1');
select ok((public.admin_report('termine', '2027-01-01', '2027-03-31') -> 'daten' ->> 'gesamt')::int = 1, 'R2 appointment report from real data');
select throws_ok($$select public.admin_report('termine', '2027-01-01', '2028-03-31')$$, '22023', null, 'R3 at most 12 months per report');
select throws_ok($$select public.admin_report('geheim', '2027-01-01', '2027-03-31')$$, '22023', null, 'R4 unknown reports are refused');
select lives_ok($$select public.admin_report(k, '2027-01-01', '2027-03-31') from unnest(array['leistungen', 'mitarbeiter', 'standorte', 'kunden', 'arbeitszeit', 'abwesenheiten', 'bewerbungen', 'lohn']) k$$,
  'R5 every report runs for an administrator');
select pg_temp.as_user('b3');
select lives_ok($$select public.admin_report('termine', '2027-01-01', '2027-03-31')$$, 'R6 an individual reports.view grant opens the general reports');
select throws_ok($$select public.admin_report('lohn', '2027-01-01', '2027-03-31')$$, '42501', null, 'R7 payroll reports need payroll rights');
select throws_ok($$select public.admin_report('kunden', '2027-01-01', '2027-03-31')$$, '42501', null, 'R8 customer statistics need customer rights');
select pg_temp.as_user('b1');
select lives_ok($$select public.log_report_export('termine', 'xlsx', '2027-01-01', '2027-03-31')$$, 'R9 exports are logged');
select throws_ok($$select public.log_report_export('termine', 'exe', '2027-01-01', '2027-03-31')$$, '22023', null, 'R10 only CSV, XLSX and PDF');

-- -------------------------------------------------------------------------------------
-- K. Compensation history for employees
-- -------------------------------------------------------------------------------------
reset role;
select pg_temp.owner();
insert into public.payroll_records (id, employee_id, month, version, status, released_at, superseded_at, preliminary_gross_cents, approval_note) values
  ('f0000000-0000-4000-8000-0000000000b1', 'e0000000-0000-4000-8000-0000000000b2', '2027-01-01', 1, 'abgeschlossen', now(), now(), 100000, 'intern'),
  ('f0000000-0000-4000-8000-0000000000b2', 'e0000000-0000-4000-8000-0000000000b2', '2027-01-01', 2, 'abgeschlossen', now(), null, 110000, 'intern'),
  ('f0000000-0000-4000-8000-0000000000b3', 'e0000000-0000-4000-8000-0000000000b3', '2027-01-01', 1, 'abgeschlossen', now(), null, 90000, null),
  ('f0000000-0000-4000-8000-0000000000b4', 'e0000000-0000-4000-8000-0000000000b2', '2027-02-01', 1, 'abgeschlossen', null, null, 95000, null);
set local role authenticated;
select pg_temp.as_user('b2');
select is(jsonb_array_length(public.my_payroll_history()), 2, 'K1 own released versions only (incl. the corrected one, without unreleased months)');
select ok((select bool_or((x ->> 'superseded')::boolean) and bool_or(not (x ->> 'superseded')::boolean) from jsonb_array_elements(public.my_payroll_history()) x),
  'K2 corrected versions are marked');
select ok(position('intern' in public.my_payroll_history()::text) = 0 and position('approval_note' in public.my_payroll_history()::text) = 0,
  'K3 internal notes are never shown');

-- -------------------------------------------------------------------------------------
-- C. CMS documents, versions, legal pages, media
-- -------------------------------------------------------------------------------------
select pg_temp.as_user('b2');
select throws_ok($$select public.save_content_draft('page:salon', '{"x":1}')$$, '42501', null, 'C1 staff cannot edit website content');
select pg_temp.as_user('b1');
select lives_ok($$select public.save_content_draft('page:salon', '{"titel":"Entwurf A"}')$$, 'C2 draft saved');
set local role anon;
select is((select count(*) from public.site_content where key = 'page:salon'), 0::bigint, 'C3 drafts are invisible to the public');
select throws_ok('select draft from public.site_content', '42501', null, 'C4 the public can never read draft columns');
set local role authenticated;
select pg_temp.as_user('b1');
select is(public.publish_content('page:salon', 'Erste Fassung'), 1, 'C5 publication creates version 1');
set local role anon;
select is((select published ->> 'titel' from public.site_content where key = 'page:salon'), 'Entwurf A', 'C6 only the published version is public');
set local role authenticated;
select pg_temp.as_user('b1');
select lives_ok($$select public.save_content_draft('page:salon', '{"titel":"Entwurf B"}')$$, 'C7 a new draft does not change the public page');
set local role anon;
select is((select published ->> 'titel' from public.site_content where key = 'page:salon'), 'Entwurf A', 'C8 public page unchanged while editing');
set local role authenticated;
select pg_temp.as_user('b1');
select is(public.publish_content('page:salon'), 2, 'C9 version 2');
select lives_ok($$select public.restore_content_version('page:salon', 1)$$, 'C10 rollback: version 1 becomes the draft');
select ok((select draft ->> 'titel' from public.site_content where key = 'page:salon') = 'Entwurf A'
          and (select published ->> 'titel' from public.site_content where key = 'page:salon') = 'Entwurf B', 'C11 rollback is previewed before publishing');
select throws_ok($$update public.site_content_versions set note = 'x'$$, '42501', null, 'C12 versions are immutable');
select lives_ok($$select public.save_content_draft('page:impressum', '{"titel":"Impressum Entwurf"}')$$, 'C13 legal page draft');
select throws_like($$select public.publish_content('page:impressum')$$, 'RECHTSTEXT%', 'C14 legal pages need the confirmed legal review');
select is(public.publish_content('page:impressum', 'geprueft', true), 1, 'C15 published only with confirmation');
select throws_ok($$select public.save_content_draft('page:<script>', '{}')$$, '23514', null, 'C16 unknown content keys are refused');
insert into public.media_assets (id, storage_path, alt, size_bytes, mime_type) values ('salon-test', 'salon/salon-test.webp', 'Salon Innenansicht', 1000, 'image/webp');
select lives_ok($$select public.save_content_draft('gallery', '[{"imageId":"salon-test"}]')$$, 'C17 gallery draft references the image');
select throws_like($$select public.delete_media('salon-test')$$, 'IN_VERWENDUNG%', 'C18 referenced images cannot be deleted');
select is(public.replace_media_file('salon-test', 'salon/salon-test-2.webp', 800, 600, 900, 'image/webp'), 'salon/salon-test.webp', 'C19 safe replacement keeps the id');
select lives_ok($$select public.discard_content_draft('gallery')$$, 'C20 draft discarded');
select is(public.delete_media('salon-test'), 'salon/salon-test-2.webp', 'C21 unused images can be deleted');
set local role anon;
select throws_ok('select size_bytes from public.media_assets', '42501', null, 'C22 the public sees only public media fields');
set local role authenticated;
select pg_temp.as_user('b2');
select is((select count(*) from public.storage_usage()), 0::bigint, 'C23 storage overview only for administrators');

-- -------------------------------------------------------------------------------------
-- E. Settings: retention decisions, privacy-notice versions
-- -------------------------------------------------------------------------------------
select pg_temp.as_user('b2');
update public.retention_settings set customers_months = 1 where id;
select is((select customers_months from public.retention_settings), null::int, 'E1 staff cannot change retention decisions');
select pg_temp.as_user('b1');
with x as (insert into public.privacy_notice_versions (scope, version) values ('anfrage', '2027-01') returning id) insert into t select 'pn', id::text from x;
select throws_like($$select public.activate_privacy_notice((select v::uuid from t where k = 'pn'))$$, 'NICHT_GEPRUEFT%', 'E2 unreviewed privacy notices cannot be activated');
update public.privacy_notice_versions set legal_reviewed = true where id = (select v::uuid from t where k = 'pn');
select lives_ok($$select public.activate_privacy_notice((select v::uuid from t where k = 'pn'))$$, 'E3 a reviewed version is activated');
select is((select privacy_notice_version from public.booking_settings b join public.locations l on l.id = b.location_id where l.is_default), '2027-01', 'E4 the active version is used by the request form');

select * from finish();
rollback;
