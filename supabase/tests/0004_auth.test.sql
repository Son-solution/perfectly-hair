-- =====================================================================================
-- Security tests for migration 20261204150000_auth.sql (database part of Step 4).
-- Same safety model: one transaction, ROLLBACK, refuses to run when any auth user exists.
-- The real end-to-end flow (GoTrue, REST, app routes) is tested by
-- supabase/scripts/e2e-auth.mjs with temporary accounts.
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

select plan(46);

-- Fixtures: super admin a…31, admin a…32, staff a…33, staff a…34, stranger a…35 -----------
select set_config('request.jwt.claims', '', true);
insert into public.employees (id, first_name, last_name, email) values
  ('e0000000-0000-4000-8000-000000000031', 'Test', 'Inhaber', 'sa4@test.invalid'),
  ('e0000000-0000-4000-8000-000000000032', 'Test', 'Leitung', 'admin4@test.invalid'),
  ('e0000000-0000-4000-8000-000000000033', 'Test', 'StaffA',  'a4@test.invalid'),
  ('e0000000-0000-4000-8000-000000000034', 'Test', 'StaffB',  'b4@test.invalid');
insert into public.account_invitations (email, role, employee_id) values
  ('sa4@test.invalid',    'super_admin', 'e0000000-0000-4000-8000-000000000031'),
  ('admin4@test.invalid', 'admin',       'e0000000-0000-4000-8000-000000000032'),
  ('a4@test.invalid',     'staff',       'e0000000-0000-4000-8000-000000000033'),
  ('b4@test.invalid',     'staff',       'e0000000-0000-4000-8000-000000000034');
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000031', 'sa4@test.invalid'),
  ('a0000000-0000-4000-8000-000000000032', 'admin4@test.invalid'),
  ('a0000000-0000-4000-8000-000000000033', 'a4@test.invalid'),
  ('a0000000-0000-4000-8000-000000000034', 'b4@test.invalid'),
  ('a0000000-0000-4000-8000-000000000035', 'stranger4@test.invalid');
insert into auth.sessions (id, user_id) values
  (gen_random_uuid(), 'a0000000-0000-4000-8000-000000000033'),
  (gen_random_uuid(), 'a0000000-0000-4000-8000-000000000033'),
  (gen_random_uuid(), 'a0000000-0000-4000-8000-000000000034');

-- -------------------------------------------------------------------------------------
-- S. Grants (cumulative after Step 4)
-- -------------------------------------------------------------------------------------
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname in ('public', 'private', 'audit') and c.relkind = 'r' and not c.relrowsecurity),
  0::bigint, 'S1 RLS enabled on every table in public, private and audit');
select results_eq(
  $$select p.oid::regprocedure::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private', 'audit') and has_function_privilege('service_role', p.oid, 'execute') and p.proname not in ('submit_appointment_request', 'submit_job_application', 'finalize_job_application', 'claim_email_batch', 'complete_email')$$,
  $$values ('auth_rate_limit_hit(text,text,integer,integer)')$$,
  'S2 service_role may execute exactly one function: the rate limiter');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'audit') and has_function_privilege('anon', p.oid, 'execute') and p.proname <> 'cv_upload_allowed'),
  0::bigint, 'S3 anon cannot execute any function');
select set_eq(
  $$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute')
       and p.proname in ('admin_audit_feed', 'admin_revoke_sessions', 'audit_account_event', 'my_access')$$,
  $$values ('admin_audit_feed'), ('admin_revoke_sessions'), ('audit_account_event'), ('my_access')$$,
  'S4 the Step-1–4 RPCs are callable by authenticated (cumulative list: 0005)');
select ok((select count(*) from information_schema.role_table_grants where grantee = 'service_role' and table_schema in ('public', 'private', 'audit')) = 0
      and (select count(*) from information_schema.column_privileges where grantee = 'service_role' and table_schema in ('public', 'private', 'audit')) = 0,
  'S5 service_role has no table or column privileges anywhere (incl. rate-limit table)');
select set_eq(
  $$select distinct table_name::text collate "default" from information_schema.column_privileges
     where grantee = 'anon' and table_schema = 'public' and table_name <> 'employee_public_profiles' and table_name <> 'employment_types' and table_name not in ('recruitment_settings', 'job_vacancies', 'job_applications', 'job_application_notes', 'job_application_events') and table_name not in ('site_content', 'media_assets')$$,
  $$values ('audience_booking_rules'), ('booking_settings'), ('business_settings'), ('holiday_regions'),
           ('locations'), ('opening_exception_hours'), ('opening_exceptions'), ('opening_hours'),
           ('public_holidays'), ('walk_in_rules'), ('service_categories'), ('services'), ('service_prices')$$,
  'S6 anon public tables unchanged by Step 4 (Step-5 team profiles checked in 0005)');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'audit') and p.prosecdef
              and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')),
  0::bigint, 'S7 every SECURITY DEFINER function pins search_path');
select results_eq(
  $$select (table_name::text || ':' || privilege_type::text) collate "default" from information_schema.role_table_grants
     where grantee = 'authenticated' and table_schema = 'public'
       and table_name in (select distinct table_name from information_schema.role_table_grants where grantee = 'authenticated' and table_schema = 'public' and table_name not in ('absence_types', 'employee_compensation', 'employee_documents', 'employee_locations', 'employee_notes', 'employee_public_profiles', 'employment_history', 'employment_types', 'leave_adjustments', 'leave_entitlements', 'leave_requests', 'schedule_exception_shifts', 'schedule_exceptions', 'work_schedule_shifts', 'work_schedules') and table_name not in ('customers', 'customer_notes', 'appointments', 'appointment_services', 'appointment_events', 'notification_events') and table_name not in ('recruitment_settings', 'job_vacancies', 'job_applications', 'job_application_notes', 'job_application_events') and table_name not in ('attendance_settings', 'employee_time_profiles', 'attendance_sessions', 'attendance_breaks', 'attendance_corrections', 'working_time_accounts', 'working_time_account_events', 'working_time_adjustments') and table_name not in ('minimum_wage_rates', 'commission_agreements', 'payroll_settings', 'payroll_records', 'payroll_items', 'payroll_events') and table_name not in ('notifications', 'notification_preferences', 'communication_settings', 'conversations', 'conversation_members', 'messages', 'announcements', 'announcement_recipients', 'email_settings', 'email_outbox') and table_name not in ('retention_settings', 'privacy_notice_versions', 'work_schedule_breaks', 'schedule_exception_breaks', 'site_content', 'site_content_versions', 'media_assets'))
     order by (table_name::text || ':' || privilege_type::text) collate "C"$$,
  $$values ('account_invitations:SELECT'), ('audience_booking_rules:SELECT'), ('booking_settings:SELECT'),
           ('business_settings:SELECT'), ('employee_services:DELETE'), ('employee_services:SELECT'),
           ('employees:SELECT'), ('holiday_regions:SELECT'), ('locations:SELECT'),
           ('opening_exception_hours:DELETE'), ('opening_exception_hours:SELECT'),
           ('opening_exceptions:DELETE'), ('opening_exceptions:SELECT'),
           ('opening_hours:DELETE'), ('opening_hours:SELECT'), ('permissions:SELECT'),
           ('profile_permission_overrides:DELETE'), ('profile_permission_overrides:SELECT'), ('profiles:SELECT'),
           ('public_holidays:DELETE'), ('public_holidays:SELECT'),
           ('role_permissions:DELETE'), ('role_permissions:INSERT'), ('role_permissions:SELECT'),
           ('service_categories:SELECT'), ('service_price_history:SELECT'),
           ('service_prices:DELETE'), ('service_prices:SELECT'), ('services:SELECT'),
           ('walk_in_rules:DELETE'), ('walk_in_rules:SELECT')$$,
  'S8 authenticated table privileges on Step-1–4 tables unchanged (cumulative: 0005)');
select ok(not has_schema_privilege('service_role', 'private', 'usage') and not has_table_privilege('anon', 'private.auth_rate_limits', 'select, insert, update, delete'),
  'S9 rate-limit table unreachable for service_role/anon');

-- -------------------------------------------------------------------------------------
-- M. my_access()
-- -------------------------------------------------------------------------------------
set local role anon;
select throws_ok('select public.my_access()', '42501', null, 'M1 anon cannot call my_access');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000033","role":"authenticated","aal":"aal1"}', true);
select ok((select (a ->> 'role') = 'staff' and (a ->> 'mfa_required')::boolean = false
                  and jsonb_array_length(a -> 'permissions') = 6 and (a -> 'permissions') ? 'attendance.track_own'
             from (select public.my_access() as a) x),
  'M2 staff: role, no MFA requirement, exactly the 6 staff permissions');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000032","role":"authenticated","aal":"aal1"}', true);
select ok((select (a ->> 'mfa_required')::boolean and jsonb_array_length(a -> 'permissions') = 0 and a ->> 'aal' = 'aal1'
             from (select public.my_access() as a) x),
  'M3 admin without MFA: MFA required, no effective permissions');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000032","role":"authenticated","aal":"aal2"}', true);
select is((select jsonb_array_length(public.my_access() -> 'permissions')), 16, 'M4 admin with MFA: the 16 admin permissions');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000035","role":"authenticated","aal":"aal1"}', true);
select is(public.my_access(), null, 'M5 auth user without profile: no access');
reset role;

insert into public.profile_permission_overrides (profile_id, permission, effect, reason)
values ('a0000000-0000-4000-8000-000000000034', 'customers.view', 'grant', 'Vertretung (Test)');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000034","role":"authenticated","aal":"aal1"}', true);
select ok((select (public.my_access() ->> 'mfa_required')::boolean), 'M6 staff with a sensitive grant must use MFA');
select ok(not ((select public.my_access() -> 'permissions') ? 'customers.view'), 'M7 … and the sensitive grant is inactive until MFA');
reset role;

-- -------------------------------------------------------------------------------------
-- R. Rate limiter
-- -------------------------------------------------------------------------------------
set local role authenticated;
select throws_ok($$select public.auth_rate_limit_hit('login_ip', repeat('a', 64), 3, 60)$$, '42501', null, 'R1 signed-in users cannot call the rate limiter');
reset role;
set local role anon;
select throws_ok($$select public.auth_rate_limit_hit('login_ip', repeat('a', 64), 3, 60)$$, '42501', null, 'R2 anon cannot call the rate limiter');
reset role;
set local role service_role;
select results_eq(
  $$select public.auth_rate_limit_hit('test_bucket', repeat('b', 64), 3, 600) from generate_series(1, 4)$$,
  $$values (true), (true), (true), (false)$$,
  'R3 secret key: 3 hits allowed, the 4th is refused');
select ok(public.auth_rate_limit_hit('test_bucket', repeat('c', 64), 3, 600), 'R4 other keys are counted separately');
select throws_ok($$select public.auth_rate_limit_hit('test_bucket', 'klartext@example.com', 3, 600)$$, '22023', null,
  'R5 only 64-char hex hashes are accepted (no clear-text e-mail/IP)');
select throws_ok('select count(*) from private.auth_rate_limits', '42501', null, 'R6 secret key cannot read the counters');
reset role;

-- -------------------------------------------------------------------------------------
-- X. Session revocation
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000032","role":"authenticated","aal":"aal2"}', true);
select lives_ok($$update public.profiles set is_active = false, deactivated_reason = 'Test Sperre' where id = 'a0000000-0000-4000-8000-000000000033'$$,
  'X1 admin with MFA suspends a staff account');
reset role;
select is((select count(*) from auth.sessions where user_id = 'a0000000-0000-4000-8000-000000000033'), 0::bigint,
  'X2 suspension deleted all sessions (refresh tokens) of that account');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000033","role":"authenticated","aal":"aal1"}', true);
select is(public.my_access(), null, 'X3 the suspended account immediately has no access (even with its old token)');
select is((select count(*) from public.employees), 0::bigint, 'X4 … and reads no data with that token');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000032","role":"authenticated","aal":"aal2"}', true);
select throws_ok($$select public.admin_revoke_sessions('a0000000-0000-4000-8000-000000000034')$$, '42501', null,
  'X5 admin without roles.manage cannot revoke sessions');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000031","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select public.admin_revoke_sessions('a0000000-0000-4000-8000-000000000034')$$, '42501', null,
  'X6 super admin without MFA cannot revoke sessions');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000031","role":"authenticated","aal":"aal2"}', true);
select is(public.admin_revoke_sessions('a0000000-0000-4000-8000-000000000034'), 1, 'X7 super admin with MFA revokes the sessions of another user');
select throws_ok($$select public.admin_revoke_sessions('a0000000-0000-4000-8000-000000000031')$$, '42501', null,
  'X8 own sessions cannot be revoked this way');
reset role;
select ok(exists (select 1 from audit.log where action = 'sessions_revoked' and record_id = 'a0000000-0000-4000-8000-000000000034'
                   and actor_id = 'a0000000-0000-4000-8000-000000000031'),
  'X9 session revocation is audited with actor');

-- -------------------------------------------------------------------------------------
-- E. Account audit events
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000034","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select public.audit_account_event('invite_sent', 'a0000000-0000-4000-8000-000000000032')$$, '42501', null,
  'E1 staff cannot write admin audit events');
select lives_ok($$select public.audit_account_event('mfa_enrolled', 'a0000000-0000-4000-8000-000000000034')$$,
  'E2 users can record self events about themselves');
select throws_ok($$select public.audit_account_event('mfa_enrolled', 'a0000000-0000-4000-8000-000000000032')$$, '42501', null,
  'E3 … but not about other users');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000032","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$select public.audit_account_event('account_suspended', 'a0000000-0000-4000-8000-000000000034')$$, '42501', null,
  'E4 admin without MFA cannot write admin events');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000032","role":"authenticated","aal":"aal2"}', true);
select lives_ok($$select public.audit_account_event('account_suspended', 'a0000000-0000-4000-8000-000000000034', '{"note":"Test"}')$$,
  'E5 admin with MFA writes an account event');
select throws_ok($$select public.audit_account_event('mfa_reset', 'a0000000-0000-4000-8000-000000000034')$$, '42501', null,
  'E6 MFA reset events need roles.manage');
select throws_ok($$select public.audit_account_event('anything_else', 'a0000000-0000-4000-8000-000000000034')$$, '22023', null,
  'E7 unknown actions are rejected');
select throws_ok($$select public.audit_account_event('account_suspended', 'a0000000-0000-4000-8000-000000000034', '[1,2]')$$, '22023', null,
  'E8 details must be a JSON object');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000031","role":"authenticated","aal":"aal2"}', true);
select lives_ok($$select public.audit_account_event('mfa_reset', 'a0000000-0000-4000-8000-000000000034')$$,
  'E9 super admin with MFA can record an MFA reset');
reset role;
select ok(exists (select 1 from audit.log where action = 'account_suspended' and actor_id = 'a0000000-0000-4000-8000-000000000032'
                   and record_id = 'a0000000-0000-4000-8000-000000000034' and new_data ->> 'note' = 'Test'),
  'E10 account events land in the immutable audit log');

-- -------------------------------------------------------------------------------------
-- G. Last-super-admin protection + owner maintenance switch
-- -------------------------------------------------------------------------------------
select set_config('request.jwt.claims', '', true);
select throws_ok($$update public.profiles set is_active = false, deactivated_reason = 'Test' where id = 'a0000000-0000-4000-8000-000000000031'$$,
  'P0001', null, 'G1 the last super admin is still protected (SQL console without the switch)');
select set_config('app.maintenance_allow_last_super_admin', 'on', true);
select lives_ok($$update public.profiles set is_active = false, deactivated_reason = 'Wartung (Test)' where id = 'a0000000-0000-4000-8000-000000000031'$$,
  'G2 the SQL-console owner can lift the protection inside one transaction (bootstrap/clean-up)');
select ok(exists (select 1 from audit.log where table_name = 'public.profiles' and record_id = 'a0000000-0000-4000-8000-000000000031'
                   and 'is_active' = any (changed_fields) and db_role = 'none'),
  'G3 the maintenance change is still audited (db_role none = SQL console)');
select set_config('app.maintenance_allow_last_super_admin', '', true);

-- regression: guard rules for API users are unchanged
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000032","role":"authenticated","aal":"aal2"}', true);
select throws_ok($$update public.profiles set role = 'admin' where id = 'a0000000-0000-4000-8000-000000000034'$$, '42501', null,
  'G4 admins still cannot change roles');
select throws_ok($$update public.profiles set is_active = false, deactivated_reason = 'x x x' where id = 'a0000000-0000-4000-8000-000000000032'$$, '42501', null,
  'G5 nobody can suspend themselves');
reset role;

select * from finish();
rollback;
