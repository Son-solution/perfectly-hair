-- =====================================================================================
-- Phase 5B · Step 12.1 · Environment identification and production protection
-- See docs/PHASE_5B_ARCHITECTURE.md §26 and docs/DEV_ENVIRONMENT.md.
--
-- * private.environment: exactly one row naming the environment of THIS database
--   (development / production / restore) and its Supabase project id. Not reachable by any
--   API role; changes only from the owner's SQL console with an explicit confirmation flag.
--   A production database can never be re-declared as development, its project id is fixed
--   and its row cannot be deleted.
-- * private.test_run_authorizations: time-limited (≤ 4 h), explicit authorisations for the
--   final pre-production test runs while production is still empty (pre_launch).
-- * private.test_run_status / assert_test_run_allowed: the database-side gate used by every
--   destructive tool (pgTAP runner, migration trials, E2E, clean-up, seeds). Fail closed: no
--   marker, wrong project, production without authorisation, production with data → refused.
-- The marker row itself is written by supabase/scripts/environment-init.mjs (the project id
-- is not stored in the repository).
-- =====================================================================================

create table private.environment (
  id           boolean primary key default true check (id),
  environment  text not null check (environment in ('development', 'production', 'restore')),
  project_ref  text not null check (project_ref ~ '^[a-z0-9]{20}$'),
  pre_launch   boolean not null default false,
  note         text check (note is null or length(note) <= 300),
  changed_at   timestamptz not null default now(),
  constraint environment_pre_launch_only_production check (environment = 'production' or not pre_launch)
);

create table private.test_run_authorizations (
  id             bigint generated always as identity primary key,
  project_ref    text not null check (project_ref ~ '^[a-z0-9]{20}$'),
  reason         text not null check (length(trim(reason)) between 10 and 300),
  authorized_at  timestamptz not null default now(),
  expires_at     timestamptz not null,
  revoked_at     timestamptz,
  constraint test_run_window check (expires_at > authorized_at and expires_at <= authorized_at + interval '4 hours')
);

alter table private.environment enable row level security;              -- no policies: unreachable for API roles
alter table private.test_run_authorizations enable row level security;
revoke all on private.environment, private.test_run_authorizations from public, anon, authenticated, service_role;

-- Owner-console-only changes with an explicit confirmation; production is one-way.
create function private.guard_environment()
returns trigger language plpgsql set search_path = '' as $$
begin
  if private.is_end_user() then
    raise exception 'ENVIRONMENT_LOCKED: Die Umgebungskennung kann nicht über die Anwendung geändert werden.' using errcode = '42501';
  end if;
  if tg_op = 'TRUNCATE' then
    raise exception 'ENVIRONMENT_LOCKED: Die Umgebungskennung kann nicht geleert werden.' using errcode = '42501';
  end if;
  if tg_op in ('UPDATE', 'DELETE') and coalesce(current_setting('ph.environment_change', true), '') <> 'confirmed' then
    raise exception 'ENVIRONMENT_LOCKED: Änderung nur im SQL-Editor des Eigentümers mit set_config(''ph.environment_change'', ''confirmed'', true).' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    if old.environment = 'production' then
      raise exception 'ENVIRONMENT_LOCKED: Die Kennung einer Produktionsdatenbank kann nicht gelöscht werden.' using errcode = '42501';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    if new.project_ref <> old.project_ref then
      raise exception 'ENVIRONMENT_LOCKED: Die Projekt-ID ist unveränderlich.' using errcode = '42501';
    end if;
    if old.environment = 'production' and new.environment <> 'production' then
      raise exception 'ENVIRONMENT_LOCKED: Eine Produktionsdatenbank kann nicht umgewidmet werden.' using errcode = '42501';
    end if;
    if not old.pre_launch and new.pre_launch then
      raise exception 'ENVIRONMENT_LOCKED: Die Vor-Start-Phase kann nicht erneut eröffnet werden.' using errcode = '42501';
    end if;
  end if;
  new.changed_at := now();
  return new;
end $$;
create trigger environment_guard before insert or update or delete on private.environment
  for each row execute function private.guard_environment();
create trigger environment_no_truncate before truncate on private.environment
  for each statement execute function private.guard_environment();
create trigger audit_environment after insert or update or delete on private.environment
  for each row execute function audit.capture();
create trigger audit_test_run_authorizations after insert or update or delete on private.test_run_authorizations
  for each row execute function audit.capture();

-- Database side of every destructive tool. Text result: 'allowed:…' or 'refused:…'.
create function private.test_run_status(p_require_empty boolean default true)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  e private.environment;
begin
  if private.is_end_user() then return 'refused:api'; end if;
  select * into e from private.environment;
  if not found then return 'refused:unidentified'; end if;
  if e.environment = 'restore' then return 'refused:restore'; end if;
  if e.environment = 'development' then return 'allowed:development'; end if;
  if not e.pre_launch then return 'refused:production'; end if;
  if not exists (select 1 from private.test_run_authorizations a
                  where a.project_ref = e.project_ref and a.revoked_at is null and now() < a.expires_at) then
    return 'refused:production-not-authorized';
  end if;
  if p_require_empty and (exists (select 1 from auth.users) or exists (select 1 from public.customers)
                          or exists (select 1 from public.employees) or exists (select 1 from public.appointments)
                          or exists (select 1 from public.job_applications)) then
    return 'refused:production-has-data';
  end if;
  return 'allowed:preproduction-authorized';
end $$;

create function private.assert_test_run_allowed(p_tool text, p_require_empty boolean default true, p_expected_ref text default null)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  v_status text := private.test_run_status(p_require_empty);
  v_ref    text := (select project_ref from private.environment);
begin
  if p_expected_ref is not null and v_ref is distinct from p_expected_ref then
    raise exception 'PRODUCTION_GUARD (%): Projekt-ID passt nicht zur Zieldatenbank.', left(p_tool, 40) using errcode = 'P0001';
  end if;
  if v_status not like 'allowed:%' then
    raise exception 'PRODUCTION_GUARD (%): %', left(p_tool, 40), v_status using errcode = 'P0001';
  end if;
  return v_status;
end $$;

-- Explicit, time-limited authorisation (owner console / owner-approved tooling only).
create function private.authorize_test_run(p_reason text, p_minutes int default 60)
returns timestamptz language plpgsql volatile security definer set search_path = '' as $$
declare
  e private.environment;
  v_exp timestamptz;
begin
  if private.is_end_user() then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  select * into e from private.environment;
  if not found then raise exception 'PRODUCTION_GUARD: Umgebung nicht identifiziert.' using errcode = 'P0001'; end if;
  if e.environment <> 'production' or not e.pre_launch then
    raise exception 'PRODUCTION_GUARD: Freigaben gibt es nur für die leere Produktionsdatenbank vor dem Start.' using errcode = 'P0001';
  end if;
  if p_minutes is null or p_minutes not between 5 and 240 then raise exception 'Dauer 5–240 Minuten.' using errcode = '22023'; end if;
  v_exp := now() + make_interval(mins => p_minutes);
  insert into private.test_run_authorizations (project_ref, reason, expires_at) values (e.project_ref, trim(p_reason), v_exp);
  return v_exp;
end $$;

create function private.revoke_test_run_authorizations()
returns int language plpgsql volatile security definer set search_path = '' as $$
declare
  n int;
begin
  if private.is_end_user() then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  update private.test_run_authorizations set revoked_at = now() where revoked_at is null and now() < expires_at;
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function
  private.guard_environment(), private.test_run_status(boolean), private.assert_test_run_allowed(text, boolean, text),
  private.authorize_test_run(text, int), private.revoke_test_run_authorizations()
from public, anon, authenticated, service_role;
