-- =====================================================================================
-- ROLLBACK for 20261204120000_foundation.sql
--
-- NOT applied automatically (it lives outside supabase/migrations on purpose).
-- Use only:
--   * locally / on staging, or
--   * on production right after a failed deploy, BEFORE any real account exists.
-- It irreversibly deletes every row in the tables below, including the audit trail.
-- On production: take a backup first and get written approval (docs/PHASE_5B_ARCHITECTURE.md §13).
--
-- Local:       npx supabase db reset   (rebuilds from migrations; no need for this file)
-- Otherwise:   run this file in one transaction, then delete the migration file or mark it
--              reverted:  npx supabase migration repair --status reverted 20261204120000
-- =====================================================================================
begin;

-- 1. Auth hook first, so Supabase Auth keeps working without our functions.
drop trigger if exists on_auth_user_created on auth.users;

-- 2. API function.
drop function if exists public.admin_audit_feed(int, bigint, text);

-- 3. Tables (dependents first). Triggers and policies are dropped with their tables.
drop table if exists public.account_invitations;
drop table if exists public.profile_permission_overrides;
drop table if exists public.profiles;
drop table if exists public.employees;
drop table if exists public.role_permissions;
drop table if exists public.permissions;
drop table if exists public.locations;

-- 4. Internal schemas (helpers, trigger functions, audit tables).
--    The audit tables block DELETE/TRUNCATE by trigger, but DROP is allowed.
drop schema if exists audit cascade;
drop schema if exists private cascade;

-- 5. Types.
drop type if exists public.audience;
drop type if exists public.app_role;

-- 6. Default privileges: intentionally NOT restored. The explicit-grant model stays in force
--    for any later migration. Only if the project should go back to Supabase's automatic
--    grants (not recommended), run:
--      alter default privileges for role postgres in schema public grant all on tables    to anon, authenticated, service_role;
--      alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
--      alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;

commit;
