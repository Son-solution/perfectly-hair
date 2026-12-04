-- =====================================================================================
-- Phase 5B · Step 5a · Owner-only maintenance deletion of employment history
--
-- The history stays immutable for every API user and for normal SQL. Deleting rows (e.g. the
-- cascade when test data is removed, or a future approved GDPR erasure job) is possible only
-- from the owner's SQL console inside one transaction with app.maintenance_cleanup = 'on' —
-- the same pattern as audit.prevent_mutation (app.audit_purge). Updates remain impossible.
-- =====================================================================================
create or replace function private.prevent_history_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and not private.is_end_user()
     and coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on' then
    return old;
  end if;
  raise exception 'Die Beschäftigungshistorie ist unveränderlich.' using errcode = '42501';
end $$;

revoke execute on function private.prevent_history_change() from public, anon, authenticated, service_role;
