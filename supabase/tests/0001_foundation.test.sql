-- =====================================================================================
-- Security tests for migration 20261204120000_foundation.sql
--
-- Runs against the hosted project ONLY while it holds no real data (initial development
-- phase, decision 2026-12-04):   npx supabase test db --remote=<db-url>
-- Safety:
--   * one transaction, ROLLBACK at the end: fixtures, the pgTAP extension and every change
--     disappear; an aborted run (error, lost connection) rolls back as well
--   * pre-flight guard: refuses to run if the database contains any auth user or profile,
--     i.e. as soon as real accounts exist this suite must move to a dev/staging database
--   * fixtures are fictional (@test.invalid, fixed UUIDs)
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

select plan(66);

-- -------------------------------------------------------------------------------------
-- Fixtures (as postgres): 4 employees, 4 invitations, 5 auth users (one not invited)
--   a…01 super_admin · a…02 admin · a…03 staff A · a…04 staff B · a…05 stranger
-- -------------------------------------------------------------------------------------
select set_config('request.jwt.claims', '', true);

insert into public.employees (id, first_name, last_name, email, phone) values
  ('e0000000-0000-4000-8000-000000000001', 'Test', 'Inhaberin', 'sa@test.invalid',    '0611 000 0001'),
  ('e0000000-0000-4000-8000-000000000002', 'Test', 'Leitung',   'admin@test.invalid', '0611 000 0002'),
  ('e0000000-0000-4000-8000-000000000003', 'Test', 'StaffA',    'a@test.invalid',     '0611 000 0003'),
  ('e0000000-0000-4000-8000-000000000004', 'Test', 'StaffB',    'b@test.invalid',     '0611 000 0004');

insert into public.account_invitations (email, role, employee_id) values
  ('sa@test.invalid',    'super_admin', 'e0000000-0000-4000-8000-000000000001'),
  ('admin@test.invalid', 'admin',       'e0000000-0000-4000-8000-000000000002'),
  ('a@test.invalid',     'staff',       'e0000000-0000-4000-8000-000000000003'),
  ('b@test.invalid',     'staff',       'e0000000-0000-4000-8000-000000000004');

insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000001', 'sa@test.invalid'),
  ('a0000000-0000-4000-8000-000000000002', 'admin@test.invalid'),
  ('a0000000-0000-4000-8000-000000000003', 'a@test.invalid'),
  ('a0000000-0000-4000-8000-000000000004', 'b@test.invalid'),
  ('a0000000-0000-4000-8000-000000000005', 'stranger@test.invalid');

-- -------------------------------------------------------------------------------------
-- A. Structure: RLS, grants allow-list, function hardening
-- -------------------------------------------------------------------------------------
select is(
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity),
  0::bigint, 'A1 RLS is enabled on every table in public');

select is((select count(*) from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'public'),
  0::bigint, 'A2 anon has no table privileges in public');
-- Scoped to the Step-1 identity/HR tables: later steps grant anon read access to approved
-- public business information (locations from Step 2 on); that is checked in their own suites.
select is((select count(*) from information_schema.column_privileges where grantee = 'anon' and table_schema = 'public'
            and table_name in ('employees', 'profiles', 'permissions', 'role_permissions',
                               'profile_permission_overrides', 'account_invitations')),
  0::bigint, 'A3 anon has no column privileges on identity/HR tables');
select is((select count(*) from information_schema.role_table_grants where grantee = 'service_role' and table_schema = 'public'),
  0::bigint, 'A4 service_role (secret key) has no table privileges in public');
select is((select count(*) from information_schema.column_privileges where grantee = 'service_role' and table_schema = 'public'),
  0::bigint, 'A5 service_role (secret key) has no column privileges in public');

select results_eq(
  $$select (table_name::text || ':' || privilege_type::text) collate "default" from information_schema.role_table_grants
     where grantee = 'authenticated' and table_schema = 'public'
       and table_name in ('locations', 'permissions', 'role_permissions', 'employees', 'profiles',
                          'profile_permission_overrides', 'account_invitations')
     order by (table_name::text || ':' || privilege_type::text) collate "C"$$,
  $$values ('account_invitations:SELECT'), ('employees:SELECT'), ('locations:SELECT'), ('permissions:SELECT'),
           ('profile_permission_overrides:DELETE'), ('profile_permission_overrides:SELECT'), ('profiles:SELECT'),
           ('role_permissions:DELETE'), ('role_permissions:INSERT'), ('role_permissions:SELECT')$$,
  'A6 authenticated table privileges on Step-1 tables match the allow-list exactly');

select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private', 'audit') and p.prosecdef
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')),
  0::bigint, 'A7 every SECURITY DEFINER function pins search_path');

select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private', 'audit') and has_function_privilege('anon', p.oid, 'execute') and p.proname <> 'cv_upload_allowed'),
  0::bigint, 'A8 anon cannot execute any function in public/private/audit');
-- auth_rate_limit_hit is the only service_role function, allow-listed in Step 4 (checked in 0004).
select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private', 'audit') and has_function_privilege('service_role', p.oid, 'execute')
      and p.proname not in ('auth_rate_limit_hit', 'submit_appointment_request', 'submit_job_application', 'finalize_job_application', 'claim_email_batch', 'complete_email')),
  0::bigint, 'A9 service_role cannot execute any function in public/private/audit');

select ok(not has_schema_privilege('authenticated', 'audit', 'usage')
      and not has_schema_privilege('anon', 'audit', 'usage')
      and not has_schema_privilege('service_role', 'audit', 'usage'),
  'A10 no API role can use the audit schema');
select ok(not has_schema_privilege('service_role', 'private', 'usage')
      and (select count(*) from information_schema.table_privileges where grantee = 'anon' and table_schema = 'private') = 0,
  'A11 service_role cannot use the private schema; anon reads no private table (only the Step-7 upload check, see 0007)');

-- -------------------------------------------------------------------------------------
-- B. Seed data
-- -------------------------------------------------------------------------------------
select is((select count(*) from public.permissions), 24::bigint, 'B1 24 permissions (same as permissions.ts)');
select results_eq(
  $$select role::text, count(*) from public.role_permissions group by role order by role::text collate "C"$$,
  $$values ('admin', 16::bigint), ('staff', 6::bigint), ('super_admin', 18::bigint)$$,
  'B2 role defaults: staff 6, admin 16, super_admin 18');

-- -------------------------------------------------------------------------------------
-- C. Invitation-only accounts
-- -------------------------------------------------------------------------------------
select is((select count(*) from public.profiles), 4::bigint, 'C1 invited users received a profile');
select is((select count(*) from public.profiles where id = 'a0000000-0000-4000-8000-000000000005'),
  0::bigint, 'C2 a user without invitation gets no profile (no access)');
select is((select count(*) from public.account_invitations where accepted_at is not null),
  4::bigint, 'C3 invitations are marked accepted');

-- -------------------------------------------------------------------------------------
-- D. anon (publishable key, not signed in)
-- -------------------------------------------------------------------------------------
set local role anon;
select throws_ok('select * from public.employees', '42501', null, 'D1 anon cannot read employees');
select throws_ok('select * from public.profiles',  '42501', null, 'D2 anon cannot read profiles');
select throws_ok($$select private.has_permission('employees.view')$$, '42501', null, 'D3 anon cannot call private helpers');
reset role;

-- -------------------------------------------------------------------------------------
-- E. service_role (secret key) cannot read identity / HR data
-- -------------------------------------------------------------------------------------
set local role service_role;
select throws_ok('select * from public.employees', '42501', null, 'E1 secret key cannot read employees');
select throws_ok('select * from public.profiles',  '42501', null, 'E2 secret key cannot read profiles');
reset role;

-- -------------------------------------------------------------------------------------
-- F. Staff A (aal1)
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated","aal":"aal1"}', true);

select is((select count(*) from public.employees), 1::bigint, 'F1 staff sees exactly one employee row');
select is((select id from public.employees), 'e0000000-0000-4000-8000-000000000003'::uuid, 'F2 … and it is their own');
select is((select count(*) from public.profiles), 1::bigint, 'F3 staff sees only their own profile');
select ok(private.has_permission('attendance.track_own'), 'F4 staff may track own attendance');
select ok(not private.has_permission('payroll.view'), 'F5 staff may not view payroll');
select throws_ok($$insert into public.profiles (id, role) values ('a0000000-0000-4000-8000-000000000005', 'admin')$$,
  '42501', null, 'F6 staff cannot create profiles');
select throws_ok($$insert into public.role_permissions (role, permission) values ('staff', 'payroll.view')$$,
  '42501', null, 'F7 staff cannot change the role matrix');
select throws_ok('select * from audit.log', '42501', null, 'F8 staff cannot read the audit log');
select throws_ok('select * from public.admin_audit_feed()', '42501', null, 'F9 staff cannot call the audit feed');
select lives_ok($$update public.profiles set role = 'admin' where id = 'a0000000-0000-4000-8000-000000000003'$$,
  'F10 self-promotion attempt is filtered by RLS (no row updated)');
reset role;
select is((select role::text from public.profiles where id = 'a0000000-0000-4000-8000-000000000003'),
  'staff', 'F11 staff role is unchanged');

-- -------------------------------------------------------------------------------------
-- G. Admin WITHOUT MFA (aal1) has no admin power
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated","aal":"aal1"}', true);
select is((select count(*) from public.employees), 1::bigint, 'G1 admin without MFA sees only own employee row');
select ok(not private.has_permission('employees.view'), 'G2 admin without MFA has no admin permissions');

-- -------------------------------------------------------------------------------------
-- H. Admin WITH MFA (aal2)
-- -------------------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated","aal":"aal2"}', true);
select is((select count(*) from public.employees), 4::bigint, 'H1 admin with MFA sees all employees');
select throws_ok($$update public.profiles set role = 'admin' where id = 'a0000000-0000-4000-8000-000000000003'$$,
  '42501', null, 'H2 admin cannot change roles');
select throws_ok($$update public.profiles set is_active = false, deactivated_reason = 'Test' where id = 'a0000000-0000-4000-8000-000000000001'$$,
  '42501', null, 'H3 admin cannot deactivate the super admin');
select lives_ok($$update public.profiles set is_active = false, deactivated_reason = 'Austritt (Test)' where id = 'a0000000-0000-4000-8000-000000000004'$$,
  'H4 admin can deactivate a staff account with a reason');
select lives_ok($$insert into public.employees (first_name, last_name, email, phone) values ('Neu', 'Mitarbeiter', 'neu@test.invalid', '0611 000 0099')$$,
  'H5 admin can create an employee');
select throws_ok($$insert into public.account_invitations (email, role) values ('x@test.invalid', 'admin')$$,
  '42501', null, 'H6 admin cannot invite another admin');
select lives_ok($$insert into public.account_invitations (email, role, employee_id)
                  select 'neu@test.invalid', 'staff', id from public.employees where email = 'neu@test.invalid'$$,
  'H7 admin can invite a staff member');
select ok((select count(*) from public.admin_audit_feed()) > 0, 'H8 admin with MFA can read the audit feed');
reset role;

-- -------------------------------------------------------------------------------------
-- I. Deactivated staff B loses all access immediately
-- -------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000004","role":"authenticated","aal":"aal1"}', true);
select is((select count(*) from public.employees), 0::bigint, 'I1 deactivated user sees no employee data');
select ok(not private.has_permission('attendance.track_own'), 'I2 deactivated user has no permissions');

-- -------------------------------------------------------------------------------------
-- J. Super admin (aal2): per-user permissions and lock-out protection
-- -------------------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', true);
select lives_ok($$insert into public.profile_permission_overrides (profile_id, permission, effect, reason)
                  values ('a0000000-0000-4000-8000-000000000003', 'customers.view', 'grant', 'Vertretung Empfang (Test)')$$,
  'J1 super admin can grant a single permission to a staff member');
select throws_ok($$insert into public.profile_permission_overrides (profile_id, permission, effect, reason)
                   values ('a0000000-0000-4000-8000-000000000003', 'roles.manage', 'grant', 'Nicht erlaubt (Test)')$$,
  '42501', null, 'J2 super-admin-only permissions cannot be granted individually');
select throws_ok($$insert into public.profile_permission_overrides (profile_id, permission, effect, reason)
                   values ('a0000000-0000-4000-8000-000000000001', 'payroll.view', 'revoke', 'Selbst (Test)')$$,
  '42501', null, 'J3 nobody can change their own permissions');
select throws_ok($$insert into public.role_permissions (role, permission) values ('admin', 'roles.manage')$$,
  '42501', null, 'J4 super-admin-only permissions cannot be attached to the admin role');
select throws_ok($$delete from public.role_permissions where role = 'super_admin' and permission = 'roles.manage'$$,
  '42501', null, 'J5 super admin role cannot lose roles.manage');

-- Sensitive per-user grant needs MFA on the receiving side as well.
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated","aal":"aal1"}', true);
select ok(not private.has_permission('customers.view'), 'J6 sensitive per-user grant is inactive without MFA');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated","aal":"aal2"}', true);
select ok(private.has_permission('customers.view'), 'J7 … and active with MFA');

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', true);
select throws_ok($$update public.profiles set role = 'admin' where id = 'a0000000-0000-4000-8000-000000000001'$$,
  '42501', null, 'J8 super admin cannot change their own role');
select lives_ok($$update public.profiles set role = 'admin' where id = 'a0000000-0000-4000-8000-000000000003'$$,
  'J9 super admin can promote staff to admin');
reset role;
select set_config('request.jwt.claims', '', true);

select throws_ok($$update public.profiles set is_active = false, deactivated_reason = 'Test' where id = 'a0000000-0000-4000-8000-000000000001'$$,
  'P0001', null, 'J10 the last active super admin cannot be deactivated (not even from the SQL console)');

-- -------------------------------------------------------------------------------------
-- K. Audit trail
-- -------------------------------------------------------------------------------------
select ok(exists (select 1 from audit.log
                   where table_name = 'public.profiles' and record_id = 'a0000000-0000-4000-8000-000000000003'
                     and 'role' = any (changed_fields) and new_data ->> 'role' = 'admin'
                     and actor_id = 'a0000000-0000-4000-8000-000000000001'),
  'K1 role change is audited with actor and new value');
select is((select new_data ->> 'phone' from audit.log
            where table_name = 'public.employees' and action = 'insert' and new_data ->> 'first_name' = 'Neu'),
  '[redacted]', 'K2 personal values are redacted in the audit log');
select ok(exists (select 1 from audit.log
                   where table_name = 'public.profiles' and record_id = 'a0000000-0000-4000-8000-000000000004'
                     and 'is_active' = any (changed_fields) and actor_id = 'a0000000-0000-4000-8000-000000000002'),
  'K3 deactivation is audited with actor');
select throws_ok($$update audit.log set reason = 'manipuliert'$$, '42501', null, 'K4 audit log cannot be updated (even by the owner)');
select throws_ok($$delete from audit.log$$, '42501', null, 'K5 audit log cannot be deleted (even by the owner)');

-- -------------------------------------------------------------------------------------
-- L. Europe/Berlin time zone incl. daylight saving (switches 2027-03-28 and 2027-10-31)
-- -------------------------------------------------------------------------------------
select is(private.local_date('2027-03-27 23:30+00'), '2027-03-28'::date, 'L1 UTC late evening is already the next Berlin day');
select is(private.local_to_utc('2027-03-27', '09:00'), '2027-03-27 08:00+00'::timestamptz, 'L2 winter time: 09:00 Berlin = 08:00 UTC');
select is(private.local_to_utc('2027-03-28', '09:00'), '2027-03-28 07:00+00'::timestamptz, 'L3 summer time: 09:00 Berlin = 07:00 UTC');
select is(private.local_to_utc('2027-10-31', '09:00'), '2027-10-31 08:00+00'::timestamptz, 'L4 back to winter time on 2027-10-31');
select is(private.local_to_utc('2027-10-31', '18:00') - private.local_to_utc('2027-10-30', '18:00'),
  interval '25 hours', 'L5 the autumn switch day has 25 real hours');

-- -------------------------------------------------------------------------------------
-- M. Locations
-- -------------------------------------------------------------------------------------
select is((select count(*) from public.locations where is_default), 1::bigint, 'M1 exactly one default location');
select throws_ok($$update public.locations set timezone = 'Mars/Olympus' where is_default$$,
  '22023', null, 'M2 invalid time zones are rejected');

select * from finish();
rollback;
