-- =====================================================================================
-- Phase 5B · Step 6d · Fix: private.guard_employee_services ran on EVERY update, including the
-- automatic "created_by → NULL" of ON DELETE SET NULL when an auth user is deleted. For a
-- terminated (inactive) employee this raised "Der Mitarbeiter ist nicht aktiv." and blocked the
-- user deletion. Found by the end-to-end clean-up. The rules now apply only when an assignment
-- is created or its employee/service changes.
-- =====================================================================================
create or replace function private.guard_employee_services()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.employee_id = old.employee_id and new.service_id = old.service_id then
    return new;   -- e.g. created_by set to NULL by a foreign key: nothing to validate
  end if;
  if exists (select 1 from public.services s where s.id = new.service_id and s.status = 'archived') then
    raise exception 'Archivierte Leistungen können nicht zugewiesen werden.' using errcode = '23514';
  end if;
  if not exists (select 1 from public.employees e where e.id = new.employee_id and e.is_active) then
    raise exception 'Der Mitarbeiter ist nicht aktiv.' using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function private.guard_employee_services() from public, anon, authenticated, service_role;
