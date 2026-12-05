-- =====================================================================================
-- Tests for migration 20261206110000_environment_guard.sql (Step 12.1)
-- Runs only through the guarded runner (supabase/scripts/run-pgtap.mjs), which first executes
-- private.assert_test_run_allowed(...). Everything is rolled back.
-- Scenarios that need a different marker are built inside the transaction with the triggers
-- disabled (owner-only; the API roles can never do this).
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

select plan(31);

create temporary table t (k text primary key, v text) on commit drop;
insert into t select 'ref', project_ref from private.environment;
insert into t select 'env', environment from private.environment;

-- -------------------------------------------------------------------------------------
-- A. Marker present and unreachable for every API role
-- -------------------------------------------------------------------------------------
select is((select count(*) from private.environment), 1::bigint, 'A1 exactly one environment marker');
select ok((select project_ref ~ '^[a-z0-9]{20}$' from private.environment), 'A2 the marker names a Supabase project id');
select ok((select relrowsecurity from pg_class where oid = 'private.environment'::regclass)
          and (select relrowsecurity from pg_class where oid = 'private.test_run_authorizations'::regclass), 'A3 RLS on both tables (no policies)');
select ok(not has_table_privilege('anon', 'private.environment', 'select') and not has_table_privilege('authenticated', 'private.environment', 'select')
          and not has_table_privilege('service_role', 'private.environment', 'select'), 'A4 no API role may read the marker');
select ok(not has_table_privilege('authenticated', 'private.environment', 'update') and not has_table_privilege('service_role', 'private.environment', 'update')
          and not has_table_privilege('authenticated', 'private.test_run_authorizations', 'insert') and not has_table_privilege('service_role', 'private.test_run_authorizations', 'insert'),
  'A5 no API role may change the marker or create authorisations');
select ok(not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                       where n.nspname = 'private' and p.proname in ('test_run_status', 'assert_test_run_allowed', 'authorize_test_run', 'revoke_test_run_authorizations', 'guard_environment')
                         and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))),
  'A6 no API role may execute the guard functions');
set local role authenticated;
select throws_ok('select environment from private.environment', '42501', null, 'A7 signed-in users cannot read the marker');
select throws_ok($$update private.environment set note = 'x'$$, '42501', null, 'A8 signed-in users cannot change the marker');
reset role;
set local role service_role;
select throws_ok($$update private.environment set environment = 'development'$$, '42501', null, 'A9 the secret key cannot change the marker');
reset role;

-- -------------------------------------------------------------------------------------
-- B. Owner-console changes: explicit confirmation, production is one-way
-- -------------------------------------------------------------------------------------
select throws_ok($$update private.environment set note = 'ohne Bestätigung'$$, '42501', null, 'B1 changes need the explicit confirmation flag');
select set_config('ph.environment_change', 'confirmed', true);
select lives_ok($$update private.environment set note = 'mit Bestätigung'$$, 'B2 owner change with confirmation works');
select throws_ok($$update private.environment set project_ref = 'aaaaaaaaaaaaaaaaaaaa'$$, '42501', null, 'B3 the project id is immutable');
select throws_ok($$insert into private.environment (environment, project_ref) values ('development', 'bbbbbbbbbbbbbbbbbbbb')$$, '23505', null, 'B4 a second marker cannot be added');
select throws_ok('truncate private.environment', '42501', null, 'B5 the marker cannot be truncated');

-- production scenario (built with triggers off, then protected again)
alter table private.environment disable trigger environment_guard;
update private.environment set environment = 'production', pre_launch = true;
alter table private.environment enable trigger environment_guard;
select throws_ok($$update private.environment set environment = 'development'$$, '42501', null, 'B6 production can never be re-declared as development');
select throws_ok('delete from private.environment', '42501', null, 'B7 the production marker cannot be deleted');

-- -------------------------------------------------------------------------------------
-- C. Test-run gate
-- -------------------------------------------------------------------------------------
update private.test_run_authorizations set revoked_at = now() where revoked_at is null;
select is(private.test_run_status(true), 'refused:production-not-authorized', 'C1 empty production without authorisation: refused');
select throws_like($$select private.assert_test_run_allowed('pgtap', true)$$, 'PRODUCTION_GUARD%', 'C2 assert raises without authorisation');
select isnt(private.authorize_test_run('Abschließender Testlauf vor dem Start', 30), null, 'C3 explicit time-limited authorisation');
select is(private.test_run_status(true), 'allowed:preproduction-authorized', 'C4 authorised + empty: allowed');
select throws_ok($$select private.authorize_test_run('zu lange Freigabe für Tests', 600)$$, '22023', null, 'C5 authorisations are limited to 4 hours');
select throws_like($$select private.assert_test_run_allowed('pgtap', true, 'cccccccccccccccccccc')$$, 'PRODUCTION_GUARD%', 'C6 a wrong expected project id is refused');
insert into public.customers (first_name, last_name, phone_display, source, legal_basis) values ('Test', 'Kunde', '0611 000000', 'telefon', 'vertragsanbahnung');
select is(private.test_run_status(true), 'refused:production-has-data', 'C7 production with data: refused even when authorised');
select is(private.test_run_status(false), 'allowed:preproduction-authorized', 'C8 clean-up mode (no emptiness check) still needs the authorisation');
select is(private.revoke_test_run_authorizations() >= 1, true, 'C9 authorisations can be revoked');
select is(private.test_run_status(false), 'refused:production-not-authorized', 'C10 after revocation: refused');
update private.environment set pre_launch = false;
select throws_like($$select private.authorize_test_run('Nach dem Start nicht mehr möglich', 30)$$, 'PRODUCTION_GUARD%', 'C11 after launch no authorisation can be created');
select throws_ok($$update private.environment set pre_launch = true$$, '42501', null, 'C12 the pre-launch phase cannot be reopened');

-- other markers (owner-only construction)
alter table private.environment disable trigger environment_guard;
delete from private.environment;
select is(private.test_run_status(true), 'refused:unidentified', 'C13 missing marker: fail closed');
insert into private.environment (environment, project_ref) values ('restore', (select v from t where k = 'ref'));
select is(private.test_run_status(true), 'refused:restore', 'C14 restore rehearsal databases refuse destructive tools');
update private.environment set environment = 'development';
alter table private.environment enable trigger environment_guard;
select is(private.test_run_status(true), 'allowed:development', 'C15 development databases allow tests');

select * from finish();
rollback;
