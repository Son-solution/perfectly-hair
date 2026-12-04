-- =====================================================================================
-- Phase 5B · Step 7 · Fix: publishing a vacancy as an admin failed with 42501.
-- The BEFORE trigger private.vacancy_defaults() ran with the caller's rights and called
-- private.salon_today(), which API roles may not execute. Found by the end-to-end test
-- (the pgTAP fixtures had published vacancies only as owner). Now SECURITY DEFINER with a
-- pinned search_path; still not executable by any API role directly.
-- =====================================================================================
create or replace function private.vacancy_defaults()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'veroeffentlicht' and new.published_at is null then
    new.published_at := private.salon_today();
  end if;
  return new;
end $$;

revoke execute on function private.vacancy_defaults() from public, anon, authenticated, service_role;
