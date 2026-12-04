-- =====================================================================================
-- Phase 5B · Step 4 · Authentication support: access summary, rate limiting, session
-- revocation, account audit events, owner maintenance switch.
-- See docs/PHASE_5B_ARCHITECTURE.md §18.
--
-- Changes to earlier objects (reviewed):
--   * private.guard_profiles: unchanged rules + an OWNER-ONLY maintenance switch
--     (transaction-local GUC app.maintenance_allow_last_super_admin = 'on', ignored for API
--     roles) so test/bootstrap data can be removed from the SQL console. API users can never
--     remove the last super admin.
--   * new trigger on public.profiles: deactivation revokes all refresh sessions at once.
-- =====================================================================================


-- -------------------------------------------------------------------------------------
-- 1. Access summary for the signed-in user (used by the app's server-side guards)
-- -------------------------------------------------------------------------------------
create function public.my_access()
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when p.id is null then null else jsonb_build_object(
    'user_id',      p.id,
    'role',         p.role,
    'employee_id',  p.employee_id,
    'display_name', nullif(trim(coalesce(e.first_name, '') || ' ' || coalesce(e.last_name, '')), ''),
    'aal',          coalesce((select auth.jwt() ->> 'aal'), 'aal1'),
    -- MFA is mandatory for admins and for anyone holding a sensitive per-user grant.
    'mfa_required', p.role in ('admin', 'super_admin')
                    or exists (select 1 from public.profile_permission_overrides o
                                 join public.permissions pm on pm.key = o.permission
                                where o.profile_id = p.id and o.effect = 'grant' and pm.is_sensitive),
    -- effective permissions right now (already respects MFA and overrides)
    'permissions',  (select coalesce(jsonb_agg(pm.key order by pm.sort_order), '[]'::jsonb)
                       from public.permissions pm where private.has_permission(pm.key))
  ) end
  from (select 1) as one
  left join public.profiles p  on p.id = (select auth.uid()) and p.is_active
  left join public.employees e on e.id = p.employee_id
$$;


-- -------------------------------------------------------------------------------------
-- 2. Rate limiting for pre-authentication endpoints (login, password reset)
--    Keys are HMAC hashes computed by the server (no e-mail or IP stored in clear text).
--    Callable ONLY with the secret key (service_role) — there is no user yet to authorize.
-- -------------------------------------------------------------------------------------
create table private.auth_rate_limits (
  bucket        text not null,
  key_hash      text not null,
  window_start  timestamptz not null,
  hits          int not null default 0,
  primary key (bucket, key_hash, window_start)
);
alter table private.auth_rate_limits enable row level security;   -- no policies: unreachable for API roles

create function public.auth_rate_limit_hit(p_bucket text, p_key_hash text, p_max int, p_window_seconds int)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare
  v_window timestamptz;
  v_hits   int;
begin
  if p_bucket !~ '^[a-z_:]{3,40}$' or p_key_hash !~ '^[0-9a-f]{64}$'
     or p_max not between 1 and 1000 or p_window_seconds not between 10 and 86400 then
    raise exception 'Ungültige Parameter.' using errcode = '22023';
  end if;
  v_window := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);

  insert into private.auth_rate_limits as r (bucket, key_hash, window_start, hits)
  values (p_bucket, p_key_hash, v_window, 1)
  on conflict (bucket, key_hash, window_start) do update set hits = r.hits + 1
  returning r.hits into v_hits;

  -- opportunistic clean-up of old windows (rows hold only hashes)
  if random() < 0.02 then
    delete from private.auth_rate_limits where window_start < now() - interval '1 day';
  end if;

  return v_hits <= p_max;
end $$;


-- -------------------------------------------------------------------------------------
-- 3. Deactivation revokes all sessions immediately (refresh tokens cascade with sessions).
--    Already-issued access tokens stay cryptographically valid until they expire, but every
--    data access re-checks profiles.is_active, so they no longer return any data.
-- -------------------------------------------------------------------------------------
create function private.revoke_sessions_on_deactivation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.is_active and not new.is_active then
    delete from auth.sessions where user_id = new.id;
  end if;
  return null;
end $$;

create trigger profiles_revoke_sessions after update of is_active on public.profiles
  for each row execute function private.revoke_sessions_on_deactivation();

-- Super admin (roles.manage + MFA) can revoke another user's sessions, e.g. after an MFA reset.
create function public.admin_revoke_sessions(p_user uuid)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare
  v_count int;
begin
  if not private.has_permission('roles.manage') or not private.mfa_ok() then
    raise exception 'Keine Berechtigung.' using errcode = '42501';
  end if;
  if p_user = (select auth.uid()) then
    raise exception 'Eigene Sitzungen bitte über „Abmelden“ beenden.' using errcode = '42501';
  end if;
  delete from auth.sessions where user_id = p_user;
  get diagnostics v_count = row_count;
  insert into audit.log (actor_id, actor_role, db_role, action, table_name, record_id, new_data)
  values ((select auth.uid()), private.current_app_role(), current_setting('role', true),
          'sessions_revoked', 'auth.users', p_user::text, jsonb_build_object('sessions', v_count));
  return v_count;
end $$;


-- -------------------------------------------------------------------------------------
-- 4. Audit events for Auth Admin API operations (written with the acting user's session)
-- -------------------------------------------------------------------------------------
create function public.audit_account_event(p_action text, p_target uuid, p_detail jsonb default '{}'::jsonb)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if p_detail is null or jsonb_typeof(p_detail) <> 'object' or length(p_detail::text) > 2000 then
    raise exception 'Ungültige Details.' using errcode = '22023';
  end if;

  if p_action in ('mfa_enrolled', 'password_set', 'signed_in', 'signed_out') then
    -- self events: only about yourself, only with an active profile
    if p_target is distinct from v_uid or private.current_app_role() is null then
      raise exception 'Keine Berechtigung.' using errcode = '42501';
    end if;
  elsif p_action in ('invite_sent', 'invite_failed', 'invite_withdrawn', 'account_suspended', 'account_reactivated',
                     'ban_failed', 'unban_failed') then
    if not private.has_permission('employees.manage') or not private.mfa_ok() then
      raise exception 'Keine Berechtigung.' using errcode = '42501';
    end if;
  elsif p_action in ('mfa_reset') then
    if not private.has_permission('roles.manage') or not private.mfa_ok() then
      raise exception 'Keine Berechtigung.' using errcode = '42501';
    end if;
  else
    raise exception 'Unbekannte Aktion.' using errcode = '22023';
  end if;

  insert into audit.log (actor_id, actor_role, db_role, action, table_name, record_id, new_data)
  values (v_uid, private.current_app_role(), current_setting('role', true), p_action, 'auth.users', p_target::text, p_detail);
end $$;


-- -------------------------------------------------------------------------------------
-- 5. guard_profiles: same rules as Step 1 + owner-only maintenance switch
-- -------------------------------------------------------------------------------------
create or replace function private.guard_profiles()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_uid      uuid    := (select auth.uid());
  v_end_user boolean := private.is_end_user();
  v_maint    boolean := not private.is_end_user()
                        and coalesce(current_setting('app.maintenance_allow_last_super_admin', true), '') = 'on';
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

  -- Last active super_admin: never removable by API users. The SQL-console owner may lift
  -- this inside one transaction (bootstrap/test clean-up); the change is still audited.
  if old.role = 'super_admin' and old.is_active and not v_maint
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


-- -------------------------------------------------------------------------------------
-- 6. Grants
--    authenticated: my_access, audit_account_event, admin_revoke_sessions (each checks
--    permissions itself). service_role: ONLY auth_rate_limit_hit.
-- -------------------------------------------------------------------------------------
revoke execute on function
  public.my_access(),
  public.auth_rate_limit_hit(text, text, int, int),
  private.revoke_sessions_on_deactivation(),
  public.admin_revoke_sessions(uuid),
  public.audit_account_event(text, uuid, jsonb),
  private.guard_profiles()
from public, anon, authenticated, service_role;

grant execute on function public.my_access()                               to authenticated;
grant execute on function public.audit_account_event(text, uuid, jsonb)    to authenticated;
grant execute on function public.admin_revoke_sessions(uuid)               to authenticated;
grant execute on function public.auth_rate_limit_hit(text, text, int, int) to service_role;
