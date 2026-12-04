-- Rollback for 20261204181000_recruitment_fix.sql: restores the original (invoker) trigger
-- function. Note: with it, admins cannot publish vacancies (see the fix migration).
create or replace function private.vacancy_defaults()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'veroeffentlicht' and new.published_at is null then
    new.published_at := private.salon_today();
  end if;
  return new;
end $$;

revoke execute on function private.vacancy_defaults() from public, anon, authenticated, service_role;
