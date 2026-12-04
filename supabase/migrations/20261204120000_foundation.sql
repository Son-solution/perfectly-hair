-- =====================================================================================
-- Phase 5B · Step 1 · Foundation & identity core
-- See docs/PHASE_5B_ARCHITECTURE.md §14.
--
-- Contains NO personal data and NO test data. The only rows seeded are system configuration:
--   * permission catalogue + role defaults (mirror of src/features/dashboard/permissions.ts)
--   * the main salon location
--
-- Security model in this file:
--   * explicit grants only: Supabase's automatic grants to anon/authenticated/service_role in
--     `public` are revoked; every table/column/function grant below is deliberate
--   * RLS enabled on every table
--   * admin/super_admin rights take effect only with MFA (JWT aal2)
--   * service_role (secret key) gets NO privileges on these tables
--   * audit trail for every change, append-only
-- =====================================================================================


-- -------------------------------------------------------------------------------------
-- 1. Schemas
-- -------------------------------------------------------------------------------------
create schema if not exists private;   -- helpers, internal tables (not exposed by the Data API)
create schema if not exists audit;     -- audit trail (not exposed by the Data API)

revoke all on schema private from public, anon, authenticated, service_role;
revoke all on schema audit   from public, anon, authenticated, service_role;


-- -------------------------------------------------------------------------------------
-- 2. Explicit-grant baseline
--    Supabase grants ALL on new objects in `public` to anon/authenticated/service_role by
--    default. Remove that, so nothing is reachable through the API unless granted below.
--    (PUBLIC's built-in EXECUTE on functions cannot be removed per schema, so every function
--    is revoked explicitly in §9.)
-- -------------------------------------------------------------------------------------
alter default privileges for role postgres in schema public revoke all on tables    from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated, service_role;

revoke all on all tables    in schema public from anon, authenticated, service_role;
revoke all on all sequences in schema public from anon, authenticated, service_role;

grant usage on schema public to anon, authenticated;


-- -------------------------------------------------------------------------------------
-- 3. Types (values identical to the TypeScript unions)
-- -------------------------------------------------------------------------------------
create type public.app_role as enum ('super_admin', 'admin', 'staff');
create type public.audience as enum ('herren', 'damen', 'kinder');


-- -------------------------------------------------------------------------------------
-- 4. Generic trigger functions
-- -------------------------------------------------------------------------------------
create function private.set_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create function private.set_created_by()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.created_by := (select auth.uid());
  return new;
end $$;


-- -------------------------------------------------------------------------------------
-- 5. Locations (multi-location ready; one default location today)
-- -------------------------------------------------------------------------------------
create table public.locations (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]*$'),
  name        text not null check (length(trim(name)) between 2 and 120),
  timezone    text not null default 'Europe/Berlin',
  is_default  boolean not null default false,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index locations_single_default on public.locations (is_default) where is_default;

create function private.validate_location()
returns trigger language plpgsql set search_path = '' as $$
begin
  perform now() at time zone new.timezone;   -- raises on an unknown time zone
  if not new.is_active and new.is_default then
    raise exception 'Der Hauptstandort kann nicht deaktiviert werden.' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger locations_validate   before insert or update on public.locations for each row execute function private.validate_location();
create trigger locations_updated_at before update           on public.locations for each row execute function private.set_updated_at();

insert into public.locations (slug, name, timezone, is_default)
values ('hauptsalon', 'Perfectly Hair by Gabriel', 'Europe/Berlin', true);

create function private.default_location_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select l.id from public.locations l where l.is_default limit 1
$$;


-- -------------------------------------------------------------------------------------
-- 6. Permission catalogue & role defaults
-- -------------------------------------------------------------------------------------
create table public.permissions (
  key               text primary key check (key ~ '^[a-z_]+\.[a-z_]+$'),
  label             text not null,
  is_sensitive      boolean not null default false,  -- per-user grants of these require MFA
  super_admin_only  boolean not null default false,  -- can never be given to admin/staff
  sort_order        int not null default 0
);

insert into public.permissions (key, label, is_sensitive, super_admin_only, sort_order) values
  ('appointments.view_all',   'Alle Termine sehen',                                              false, false,  10),
  ('appointments.manage',     'Termine verwalten (bestätigen, ablehnen, zuweisen, stornieren)',  false, false,  20),
  ('appointments.view_own',   'Eigene Termine sehen',                                            false, false,  30),
  ('appointments.decide_own', 'Eigene Anfragen annehmen/ablehnen (laut Salonregel)',             false, false,  40),
  ('appointments.cancel_own', 'Eigene Termine stornieren (mit Begründung)',                      false, false,  50),
  ('employees.view',          'Mitarbeiterverzeichnis sehen',                                    true,  false,  60),
  ('employees.manage',        'Mitarbeiter anlegen und bearbeiten',                              true,  false,  70),
  ('attendance.view_all',     'Alle Zeiterfassungen sehen',                                      true,  false,  80),
  ('attendance.correct',      'Zeiterfassung korrigieren (mit Pflichtbegründung)',               true,  false,  90),
  ('attendance.track_own',    'Eigene Arbeitszeit erfassen',                                     false, false, 100),
  ('payroll.view',            'Lohnvorbereitung sehen',                                          true,  false, 110),
  ('payroll.manage',          'Anpassungen vorschlagen und freigeben',                           true,  false, 120),
  ('payroll.view_own',        'Eigene Vergütungsübersicht sehen',                                false, false, 130),
  ('leave.manage',            'Abwesenheiten genehmigen',                                        true,  false, 140),
  ('leave.request_own',       'Eigenen Urlaub beantragen',                                       false, false, 150),
  ('customers.view',          'Kundenprofile und Kontaktdaten sehen',                            true,  false, 160),
  ('customers.notes',         'Interne Kundennotizen lesen und schreiben',                       true,  false, 170),
  ('callbacks.manage',        'Terminanfragen (Rückrufwünsche) bearbeiten',                      true,  false, 180),
  ('applications.manage',     'Bewerbungen einsehen und bearbeiten (vertraulich)',               true,  false, 190),
  ('reports.view',            'Berichte und Statistiken sehen',                                  true,  false, 200),
  ('commission.manage',       'Provisionsregeln festlegen',                                      true,  true,  210),
  ('website.manage',          'Website-Inhalte verwalten',                                       false, false, 220),
  ('settings.manage',         'Salon-Einstellungen verwalten',                                   false, false, 230),
  ('roles.manage',            'Benutzer und Rollen verwalten',                                   true,  true,  240);

create table public.role_permissions (
  role        public.app_role not null,
  permission  text not null references public.permissions (key) on delete cascade,
  primary key (role, permission)
);

insert into public.role_permissions (role, permission)
select 'staff', unnest(array[
  'appointments.view_own', 'appointments.decide_own', 'appointments.cancel_own',
  'attendance.track_own', 'leave.request_own', 'payroll.view_own'
]);

insert into public.role_permissions (role, permission)
select r.role::public.app_role, p
from (values ('admin'), ('super_admin')) as r (role),
     unnest(array[
       'appointments.view_all', 'appointments.manage', 'employees.view', 'employees.manage',
       'attendance.view_all', 'attendance.correct', 'payroll.view', 'payroll.manage', 'leave.manage',
       'customers.view', 'customers.notes', 'callbacks.manage', 'applications.manage', 'reports.view',
       'website.manage', 'settings.manage'
     ]) as p;

insert into public.role_permissions (role, permission)
values ('super_admin', 'roles.manage'), ('super_admin', 'commission.manage');


-- -------------------------------------------------------------------------------------
-- 7. Employees, profiles, per-user permission overrides, invitations
-- -------------------------------------------------------------------------------------
create table public.employees (
  id                   uuid primary key default gen_random_uuid(),
  home_location_id     uuid not null default private.default_location_id() references public.locations (id),
  first_name           text not null check (length(trim(first_name)) between 1 and 60),
  last_name            text not null check (length(trim(last_name)) between 1 and 60),
  email                text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone                text check (phone is null or phone ~ '^[+0-9 ()/-]{6,20}$'),
  position             text check (position is null or length(position) <= 120),
  employment_type      text check (employment_type in ('vollzeit', 'teilzeit', 'minijob', 'aushilfe', 'ausbildung')),
  employment_start     date,
  employment_end       date,
  audiences            public.audience[] not null default '{}',
  contract_hours_week  numeric(4,1) check (contract_hours_week between 0 and 60),
  vacation_days_year   numeric(4,1) check (vacation_days_year between 0 and 60),
  is_active            boolean not null default true,
  created_by           uuid references auth.users (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint employees_dates check (employment_end is null or employment_start is null or employment_end >= employment_start)
);
create unique index employees_email_unique on public.employees (lower(email)) where email is not null;
create index employees_home_location on public.employees (home_location_id);

create trigger employees_created_by before insert on public.employees for each row execute function private.set_created_by();
create trigger employees_updated_at before update on public.employees for each row execute function private.set_updated_at();

create table public.profiles (
  id                  uuid primary key references auth.users (id) on delete cascade,
  role                public.app_role not null,
  employee_id         uuid unique references public.employees (id) on delete restrict,
  is_active           boolean not null default true,
  deactivated_at      timestamptz,
  deactivated_by      uuid references auth.users (id) on delete set null,
  deactivated_reason  text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint profiles_staff_has_employee check (role <> 'staff' or employee_id is not null),
  constraint profiles_deactivation_reason check (is_active or length(trim(coalesce(deactivated_reason, ''))) >= 3)
);

create table public.profile_permission_overrides (
  profile_id  uuid not null references public.profiles (id) on delete cascade,
  permission  text not null references public.permissions (key) on delete cascade,
  effect      text not null check (effect in ('grant', 'revoke')),
  reason      text not null check (length(trim(reason)) >= 5),
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  primary key (profile_id, permission)
);

create table public.account_invitations (
  id                uuid primary key default gen_random_uuid(),
  email             text not null check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  role              public.app_role not null,
  employee_id       uuid references public.employees (id) on delete cascade,
  invited_by        uuid references auth.users (id) on delete set null,
  created_at        timestamptz not null default now(),
  expires_at        timestamptz not null default now() + interval '7 days',
  accepted_at       timestamptz,
  accepted_user_id  uuid references auth.users (id) on delete set null,
  revoked_at        timestamptz,
  constraint invitations_staff_has_employee check (role <> 'staff' or employee_id is not null),
  constraint invitations_expiry check (expires_at > created_at)
);
create unique index account_invitations_one_open on public.account_invitations (email)
  where accepted_at is null and revoked_at is null;
create index account_invitations_employee on public.account_invitations (employee_id);


-- -------------------------------------------------------------------------------------
-- 8. Authorization helpers
--    Used by RLS policies as `(select private.fn())` so they run once per statement.
--    SECURITY DEFINER so they can read profiles regardless of the caller's RLS; they only
--    ever return facts about the caller (auth.uid()).
-- -------------------------------------------------------------------------------------
create function private.mfa_ok()
returns boolean language sql stable set search_path = '' as $$
  select coalesce((select auth.jwt() ->> 'aal') = 'aal2', false)
$$;

create function private.current_app_role()
returns public.app_role language sql stable security definer set search_path = '' as $$
  select p.role from public.profiles p where p.id = (select auth.uid()) and p.is_active
$$;

create function private.current_employee_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select p.employee_id from public.profiles p where p.id = (select auth.uid()) and p.is_active
$$;

-- Admin power requires MFA (D6). Without aal2 an admin has no admin rights at all.
create function private.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(private.current_app_role() in ('admin', 'super_admin'), false) and private.mfa_ok()
$$;

create function private.is_super_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(private.current_app_role() = 'super_admin', false) and private.mfa_ok()
$$;

-- Role default + per-user override. Rules:
--   * inactive or missing profile           → false
--   * admin/super_admin without MFA         → false
--   * override 'revoke'                     → false
--   * override 'grant' of a sensitive right → only with MFA
create function private.has_permission(p_permission text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case
      when p.role in ('admin', 'super_admin') and not private.mfa_ok() then false
      when o.effect = 'revoke' then false
      when o.effect = 'grant'  then (not pm.is_sensitive or private.mfa_ok())
      else exists (select 1 from public.role_permissions rp where rp.role = p.role and rp.permission = pm.key)
    end
    from public.profiles p
    join public.permissions pm on pm.key = p_permission
    left join public.profile_permission_overrides o on o.profile_id = p.id and o.permission = pm.key
    where p.id = (select auth.uid()) and p.is_active
  ), false)
$$;

-- True when the statement comes from an API user (PostgREST sets the role GUC), false for
-- migrations / the owner's SQL console.
create function private.is_end_user()
returns boolean language sql stable set search_path = '' as $$
  select coalesce(current_setting('role', true), '') in ('anon', 'authenticated', 'service_role')
$$;

-- Europe/Berlin date/time helpers (DST-correct via the IANA tz database).
create function private.local_date(p_ts timestamptz, p_tz text default 'Europe/Berlin')
returns date language sql stable set search_path = '' as $$
  select (p_ts at time zone p_tz)::date
$$;

create function private.local_to_utc(p_date date, p_time time, p_tz text default 'Europe/Berlin')
returns timestamptz language sql stable set search_path = '' as $$
  select (p_date + p_time) at time zone p_tz
$$;


-- -------------------------------------------------------------------------------------
-- 9. Guard triggers (business rules that RLS alone cannot express)
-- -------------------------------------------------------------------------------------

-- Super-admin-only permissions can never be attached to admin/staff; the super_admin role
-- can never lose roles.manage (lock-out protection).
create function private.guard_role_permissions()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.role <> 'super_admin'
       and exists (select 1 from public.permissions where key = new.permission and super_admin_only) then
      raise exception 'Diese Berechtigung ist Super-Admins vorbehalten.' using errcode = '42501';
    end if;
    return new;
  end if;
  if old.role = 'super_admin' and old.permission = 'roles.manage' then
    raise exception 'roles.manage kann der Rolle Super-Admin nicht entzogen werden.' using errcode = '42501';
  end if;
  return old;
end $$;

create trigger role_permissions_guard before insert or delete on public.role_permissions
  for each row execute function private.guard_role_permissions();

-- Per-user overrides: never grant super-admin-only rights, never change your own rights.
create function private.guard_permission_overrides()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if private.is_end_user() and new.profile_id = (select auth.uid()) then
    raise exception 'Eigene Berechtigungen können nicht geändert werden.' using errcode = '42501';
  end if;
  if new.effect = 'grant'
     and exists (select 1 from public.permissions where key = new.permission and super_admin_only) then
    raise exception 'Diese Berechtigung kann nicht einzeln vergeben werden.' using errcode = '42501';
  end if;
  new.created_by := (select auth.uid());
  new.created_at := now();
  return new;
end $$;

create trigger permission_overrides_guard before insert or update on public.profile_permission_overrides
  for each row execute function private.guard_permission_overrides();

-- Profiles: role changes only by super_admin, never your own; admins cannot touch admin
-- accounts; deactivation stamps who/when; the last active super_admin can never be removed.
create function private.guard_profiles()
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

  -- Last active super_admin (applies to everyone, including the SQL console).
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

create trigger profiles_guard      before update or delete on public.profiles for each row execute function private.guard_profiles();
create trigger profiles_updated_at before update           on public.profiles for each row execute function private.set_updated_at();

-- Invitations: admin/super_admin invitations only by super_admin; employee must be active and
-- not linked to an account yet.
create function private.guard_invitations()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if private.is_end_user() then
      if new.role in ('admin', 'super_admin') and not private.is_super_admin() then
        raise exception 'Nur Super-Admins dürfen Admins einladen.' using errcode = '42501';
      end if;
      new.invited_by := (select auth.uid());
      new.created_at := now();
      if new.expires_at > now() + interval '14 days' then
        raise exception 'Einladungen sind höchstens 14 Tage gültig.' using errcode = '23514';
      end if;
    end if;
    if new.employee_id is not null then
      if not exists (select 1 from public.employees e where e.id = new.employee_id and e.is_active) then
        raise exception 'Der Mitarbeiter ist nicht aktiv.' using errcode = '23514';
      end if;
      if exists (select 1 from public.profiles p where p.employee_id = new.employee_id) then
        raise exception 'Dieser Mitarbeiter hat bereits einen Zugang.' using errcode = '23505';
      end if;
    end if;
    return new;
  end if;

  -- UPDATE: only revoking an open invitation is possible for API users (column grant).
  if private.is_end_user() and (old.accepted_at is not null or old.revoked_at is not null) then
    raise exception 'Die Einladung ist bereits abgeschlossen.' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger invitations_guard before insert or update on public.account_invitations
  for each row execute function private.guard_invitations();

-- New auth user → profile, ONLY if an open invitation for that e-mail exists. Public sign-up is
-- disabled; without an invitation a user gets no profile and therefore no access.
-- Never raises: a failure must not break Supabase Auth; it is logged instead.
create function private.handle_new_auth_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_inv public.account_invitations;
begin
  begin
    select * into v_inv from public.account_invitations i
     where i.email = lower(new.email) and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
     order by i.created_at desc
     limit 1
     for update;

    if found then
      insert into public.profiles (id, role, employee_id) values (new.id, v_inv.role, v_inv.employee_id);
      update public.account_invitations set accepted_at = now(), accepted_user_id = new.id where id = v_inv.id;
    end if;
  exception when others then
    insert into audit.log (action, table_name, record_id, reason)
    values ('invitation_link_failed', 'auth.users', new.id::text, sqlerrm);
  end;
  return new;
end $$;


-- -------------------------------------------------------------------------------------
-- 10. Audit trail (append-only)
-- -------------------------------------------------------------------------------------
create table audit.log (
  id              bigint generated always as identity primary key,
  occurred_at     timestamptz not null default now(),
  actor_id        uuid,               -- auth.uid(); null = system / migration
  actor_role      public.app_role,
  db_role         text,               -- authenticated / service_role / none (console)
  action          text not null,      -- insert / update / delete / named action
  table_name      text not null,
  record_id       text,
  changed_fields  text[],
  old_data        jsonb,
  new_data        jsonb,
  reason          text                -- from set_config('app.audit_reason', …) inside RPCs
);
create index audit_log_table_record on audit.log (table_name, record_id);
create index audit_log_occurred     on audit.log (occurred_at desc);
create index audit_log_actor        on audit.log (actor_id);

-- Read access to sensitive data (CV opened, export downloaded, …). Used from later steps.
create table audit.access_log (
  id           bigint generated always as identity primary key,
  occurred_at  timestamptz not null default now(),
  actor_id     uuid,
  action       text not null,
  table_name   text not null,
  record_id    text,
  detail       jsonb
);
create index audit_access_log_occurred on audit.access_log (occurred_at desc);

alter table audit.log        enable row level security;   -- no policies: unreachable for API roles
alter table audit.access_log enable row level security;

-- Generic capture trigger. TG_ARGV = column names whose VALUES are replaced by '[redacted]'
-- (data minimisation: the log shows that the field changed, not the personal value).
create function audit.capture()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_old     jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new     jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  v_id      text  := coalesce(v_new ->> 'id', v_old ->> 'id');
  v_changed text[];
  v_key     text;
begin
  if tg_op = 'UPDATE' then
    select array_agg(n.key order by n.key) into v_changed
      from jsonb_each(v_new) n
     where n.key <> 'updated_at' and n.value is distinct from v_old -> n.key;
    if v_changed is null then
      return null;                                   -- no real change
    end if;
    select jsonb_object_agg(k, v_old -> k), jsonb_object_agg(k, v_new -> k)
      into v_old, v_new
      from unnest(v_changed) as k;
  end if;

  if tg_nargs > 0 then
    foreach v_key in array tg_argv loop
      if v_old ? v_key and v_old -> v_key <> 'null'::jsonb then v_old := jsonb_set(v_old, array[v_key], '"[redacted]"'); end if;
      if v_new ? v_key and v_new -> v_key <> 'null'::jsonb then v_new := jsonb_set(v_new, array[v_key], '"[redacted]"'); end if;
    end loop;
  end if;

  insert into audit.log (actor_id, actor_role, db_role, action, table_name, record_id, changed_fields, old_data, new_data, reason)
  values ((select auth.uid()), private.current_app_role(), current_setting('role', true), lower(tg_op),
          tg_table_schema || '.' || tg_table_name, v_id, v_changed, v_old, v_new,
          nullif(current_setting('app.audit_reason', true), ''));
  return null;
end $$;

-- Append-only, also for the owner: UPDATE/DELETE/TRUNCATE are rejected. The future retention
-- job (Step 12) deletes old entries only after the retention rules are approved, by setting
-- app.audit_purge = 'on' inside its own transaction.
create function audit.prevent_mutation()
returns trigger language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('app.audit_purge', true), '') = 'on' and tg_op = 'DELETE' then
    return old;
  end if;
  raise exception 'Das Audit-Protokoll ist unveränderlich.' using errcode = '42501';
end $$;

create trigger audit_log_immutable        before update or delete on audit.log        for each row       execute function audit.prevent_mutation();
create trigger audit_log_no_truncate      before truncate         on audit.log        for each statement execute function audit.prevent_mutation();
create trigger access_log_immutable       before update or delete on audit.access_log for each row       execute function audit.prevent_mutation();
create trigger access_log_no_truncate     before truncate         on audit.access_log for each statement execute function audit.prevent_mutation();

create trigger audit_locations            after insert or update or delete on public.locations                    for each row execute function audit.capture();
create trigger audit_role_permissions     after insert or update or delete on public.role_permissions             for each row execute function audit.capture();
create trigger audit_permission_overrides after insert or update or delete on public.profile_permission_overrides for each row execute function audit.capture();
create trigger audit_employees            after insert or update or delete on public.employees                    for each row execute function audit.capture('email', 'phone');
create trigger audit_profiles             after insert or update or delete on public.profiles                     for each row execute function audit.capture();
create trigger audit_invitations          after insert or update or delete on public.account_invitations          for each row execute function audit.capture('email');

-- Auth hook (created after audit.log exists, because the handler writes to it on failure).
create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_auth_user();

-- Admin read access to the audit trail (admin + MFA only).
create function public.admin_audit_feed(p_limit int default 100, p_before bigint default null, p_table text default null)
returns table (
  id bigint, occurred_at timestamptz, actor_id uuid, actor_role public.app_role, action text,
  table_name text, record_id text, changed_fields text[], old_data jsonb, new_data jsonb, reason text
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then
    raise exception 'Keine Berechtigung.' using errcode = '42501';
  end if;
  return query
    select l.id, l.occurred_at, l.actor_id, l.actor_role, l.action, l.table_name, l.record_id,
           l.changed_fields, l.old_data, l.new_data, l.reason
      from audit.log l
     where (p_before is null or l.id < p_before)
       and (p_table  is null or l.table_name = p_table)
     order by l.id desc
     limit least(greatest(coalesce(p_limit, 100), 1), 500);
end $$;


-- -------------------------------------------------------------------------------------
-- 11. Row Level Security
-- -------------------------------------------------------------------------------------
alter table public.locations                    enable row level security;
alter table public.permissions                  enable row level security;
alter table public.role_permissions             enable row level security;
alter table public.employees                    enable row level security;
alter table public.profiles                     enable row level security;
alter table public.profile_permission_overrides enable row level security;
alter table public.account_invitations          enable row level security;

-- locations: non-sensitive configuration, readable by every signed-in user.
create policy locations_select on public.locations for select to authenticated using (true);
create policy locations_update on public.locations for update to authenticated
  using ((select private.has_permission('settings.manage')))
  with check ((select private.has_permission('settings.manage')));

-- permission catalogue + role matrix: readable by every signed-in user (shown in Einstellungen).
create policy permissions_select      on public.permissions      for select to authenticated using (true);
create policy role_permissions_select on public.role_permissions for select to authenticated using (true);
create policy role_permissions_insert on public.role_permissions for insert to authenticated
  with check ((select private.has_permission('roles.manage')));
create policy role_permissions_delete on public.role_permissions for delete to authenticated
  using ((select private.has_permission('roles.manage')));

-- employees: own row, or directory permission. No delete (deactivate instead).
create policy employees_select on public.employees for select to authenticated
  using (id = (select private.current_employee_id()) or (select private.has_permission('employees.view')));
create policy employees_insert on public.employees for insert to authenticated
  with check ((select private.has_permission('employees.manage')));
create policy employees_update on public.employees for update to authenticated
  using ((select private.has_permission('employees.manage')))
  with check ((select private.has_permission('employees.manage')));

-- profiles: own row, or directory permission. Inserted only by the auth trigger.
create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select private.has_permission('employees.view')));
create policy profiles_update on public.profiles for update to authenticated
  using ((select private.has_permission('employees.manage')))
  with check ((select private.has_permission('employees.manage')));

-- per-user overrides: own list readable; managed only with roles.manage (super_admin).
create policy overrides_select on public.profile_permission_overrides for select to authenticated
  using (profile_id = (select auth.uid()) or (select private.has_permission('roles.manage')));
create policy overrides_insert on public.profile_permission_overrides for insert to authenticated
  with check ((select private.has_permission('roles.manage')));
create policy overrides_update on public.profile_permission_overrides for update to authenticated
  using ((select private.has_permission('roles.manage')))
  with check ((select private.has_permission('roles.manage')));
create policy overrides_delete on public.profile_permission_overrides for delete to authenticated
  using ((select private.has_permission('roles.manage')));

-- invitations: employee managers only.
create policy invitations_select on public.account_invitations for select to authenticated
  using ((select private.has_permission('employees.manage')));
create policy invitations_insert on public.account_invitations for insert to authenticated
  with check ((select private.has_permission('employees.manage')));
create policy invitations_update on public.account_invitations for update to authenticated
  using ((select private.has_permission('employees.manage')))
  with check ((select private.has_permission('employees.manage')));


-- -------------------------------------------------------------------------------------
-- 12. Explicit grants (allow-list; verified by supabase/tests/0001_foundation.test.sql)
--     anon:          nothing in this step
--     service_role:  nothing in this step (the secret key cannot read identity/HR data)
-- -------------------------------------------------------------------------------------
grant select                          on public.locations                    to authenticated;
grant update (name, timezone, is_active) on public.locations                 to authenticated;

grant select                          on public.permissions                  to authenticated;
grant select, insert, delete          on public.role_permissions             to authenticated;

grant select                          on public.employees                    to authenticated;
grant insert (home_location_id, first_name, last_name, email, phone, position, employment_type,
              employment_start, employment_end, audiences, contract_hours_week, vacation_days_year, is_active)
                                      on public.employees                    to authenticated;
grant update (home_location_id, first_name, last_name, email, phone, position, employment_type,
              employment_start, employment_end, audiences, contract_hours_week, vacation_days_year, is_active)
                                      on public.employees                    to authenticated;

grant select                          on public.profiles                     to authenticated;
grant update (role, employee_id, is_active, deactivated_reason)
                                      on public.profiles                     to authenticated;

grant select, delete                  on public.profile_permission_overrides to authenticated;
grant insert (profile_id, permission, effect, reason)
                                      on public.profile_permission_overrides to authenticated;
grant update (effect, reason)         on public.profile_permission_overrides to authenticated;

grant select                          on public.account_invitations          to authenticated;
grant insert (email, role, employee_id, expires_at)
                                      on public.account_invitations          to authenticated;
grant update (revoked_at)             on public.account_invitations          to authenticated;

-- Functions: revoke everything (including PUBLIC's built-in EXECUTE), then allow-list.
revoke execute on all functions in schema public  from public, anon, authenticated, service_role;
revoke execute on all functions in schema private from public, anon, authenticated, service_role;
revoke execute on all functions in schema audit   from public, anon, authenticated, service_role;

-- RLS policies and column defaults evaluate these helpers as the calling role.
grant usage on schema private to authenticated;
grant execute on function
  private.mfa_ok(),
  private.current_app_role(),
  private.current_employee_id(),
  private.is_admin(),
  private.is_super_admin(),
  private.has_permission(text),
  private.default_location_id()
to authenticated;

grant execute on function public.admin_audit_feed(int, bigint, text) to authenticated;
