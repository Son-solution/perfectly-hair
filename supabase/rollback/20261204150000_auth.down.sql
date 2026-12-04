-- =====================================================================================
-- ROLLBACK for 20261204150000_auth.sql
-- Manual only (rules: 20261204120000_foundation.down.sql). Removes the auth support
-- functions; restores guard_profiles exactly as in Step 1 (no maintenance switch).
-- The app's sign-in (Step 4 code) stops working without public.my_access.
-- Afterwards: npx supabase migration repair --status reverted 20261204150000 --remote=<url>
-- =====================================================================================
begin;

drop trigger if exists profiles_revoke_sessions on public.profiles;
drop function if exists private.revoke_sessions_on_deactivation();
drop function if exists public.admin_revoke_sessions(uuid);
drop function if exists public.audit_account_event(text, uuid, jsonb);
drop function if exists public.auth_rate_limit_hit(text, text, int, int);
drop function if exists public.my_access();
drop table if exists private.auth_rate_limits;

create or replace function private.guard_profiles()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_uid      uuid    := (select auth.uid());
  v_end_user boolean := private.is_end_user();
begin
  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id then
      raise exception 'Die Profil-ID ist unveränderlich.' using errcode = '42501';
    end if;
    if v_end_user then
      if old.role in ('admin', 'super_admin') and not private.is_super_admin() then
        raise exception 'Nur Super-Admins dürfen Admin-Konten ändern.' using errcode = '42501';
      end if;
      if new.role is distinct from old.role then
        if not private.is_super_admin() then
          raise exception 'Nur Super-Admins dürfen Rollen ändern.' using errcode = '42501';
        end if;
        if new.id = v_uid then
          raise exception 'Die eigene Rolle kann nicht geändert werden.' using errcode = '42501';
        end if;
      end if;
      if new.is_active is distinct from old.is_active and new.id = v_uid then
        raise exception 'Das eigene Konto kann nicht deaktiviert werden.' using errcode = '42501';
      end if;
    end if;
    if new.is_active is distinct from old.is_active then
      if new.is_active then
        new.deactivated_at := null; new.deactivated_by := null; new.deactivated_reason := null;
      else
        new.deactivated_at := now(); new.deactivated_by := v_uid;
      end if;
    end if;
  end if;
  if old.role = 'super_admin' and old.is_active
     and (tg_op = 'DELETE' or new.role <> 'super_admin' or not new.is_active) then
    perform pg_advisory_xact_lock(hashtext('private.guard_profiles.super_admin'));
    if not exists (select 1 from public.profiles p
                   where p.role = 'super_admin' and p.is_active and p.id <> old.id) then
      raise exception 'Der letzte aktive Super-Admin kann nicht entfernt oder deaktiviert werden.' using errcode = 'P0001';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end $$;
revoke execute on function private.guard_profiles() from public, anon, authenticated, service_role;

commit;
