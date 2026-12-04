-- ROLLBACK for 20261204161000_staff_maintenance.sql: history fully immutable again.
begin;
create or replace function private.prevent_history_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'Die Beschäftigungshistorie ist unveränderlich.' using errcode = '42501';
end $$;
revoke execute on function private.prevent_history_change() from public, anon, authenticated, service_role;
commit;
