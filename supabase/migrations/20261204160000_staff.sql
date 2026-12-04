-- =====================================================================================
-- Phase 5B · Step 5 · Employee management, work schedules, leave & absences
-- See docs/PHASE_5B_ARCHITECTURE.md §19.
--
-- Extends public.employees (Step 1) — no second employee table. Seeds ONLY configuration that
-- already exists in the code (employment types of the Step-1 check constraint, absence types
-- of src/features/dashboard/domain.ts). No employee, hours, entitlement or pay is seeded.
-- Leave entitlement is NEVER a hardcoded statutory value: it is set per employee and year.
-- =====================================================================================


-- -------------------------------------------------------------------------------------
-- 1. Types
-- -------------------------------------------------------------------------------------
create type public.employment_status as enum ('active', 'suspended', 'terminated');   -- UI: Aktiv / Ruhend / Beendet
create type public.leave_status      as enum ('beantragt', 'genehmigt', 'abgelehnt', 'storniert');
create type public.day_part          as enum ('ganztags', 'vormittags', 'nachmittags');
create type public.pay_type          as enum ('stundenlohn', 'festgehalt');
create type public.document_kind     as enum ('vertrag', 'vereinbarung', 'bescheinigung', 'sonstiges');


-- -------------------------------------------------------------------------------------
-- 2. Employment types (configurable; seed = Step-1 check-constraint values)
-- -------------------------------------------------------------------------------------
create table public.employment_types (
  key         text primary key check (key ~ '^[a-z][a-z0-9_]{1,30}$'),
  label       text not null check (length(trim(label)) between 2 and 60),
  sort_order  int not null default 0,
  is_active   boolean not null default true
);
insert into public.employment_types (key, label, sort_order) values
  ('vollzeit', 'Vollzeit', 10), ('teilzeit', 'Teilzeit', 20), ('minijob', 'Minijob', 30),
  ('ausbildung', 'Ausbildung', 40), ('aushilfe', 'Aushilfe', 50);

alter table public.employees drop constraint if exists employees_employment_type_check;
alter table public.employees
  add constraint employees_employment_type_fk foreign key (employment_type) references public.employment_types (key),
  add column employment_status  public.employment_status not null default 'active',
  add column termination_reason text check (termination_reason is null or length(termination_reason) <= 300),
  add column archived_at        timestamptz,
  add column archived_by        uuid references auth.users (id) on delete set null,
  add constraint employees_terminated_has_end check (employment_status <> 'terminated' or employment_end is not null),
  add constraint employees_archive_only_terminated check (archived_at is null or employment_status = 'terminated');


-- -------------------------------------------------------------------------------------
-- 3. Employment lifecycle: is_active sync, termination closes the account, history
-- -------------------------------------------------------------------------------------
create function private.sync_employee_state()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.is_active := new.employment_status <> 'terminated' and new.archived_at is null;
  if new.archived_at is not null and (tg_op = 'INSERT' or old.archived_at is null) then
    new.archived_by := (select auth.uid());
  end if;
  return new;
end $$;
create trigger employees_sync_state before insert or update on public.employees
  for each row execute function private.sync_employee_state();

-- Terminated employment → linked login deactivated (sessions revoked by the Step-4 trigger).
create function private.close_account_on_termination()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.employment_status = 'terminated' and old.employment_status <> 'terminated' then
    update public.profiles set is_active = false, deactivated_reason = 'Beschäftigung beendet'
     where employee_id = new.id and is_active;
  end if;
  return null;
end $$;
create trigger employees_close_account after update of employment_status on public.employees
  for each row execute function private.close_account_on_termination();

create table public.employment_history (
  id            bigint generated always as identity primary key,
  employee_id   uuid not null references public.employees (id) on delete cascade,
  changed_at    timestamptz not null default now(),
  changed_by    uuid,
  changes       jsonb not null,                 -- {field: {"von": …, "zu": …}}
  reason        text
);
create index employment_history_employee on public.employment_history (employee_id, changed_at desc);

create function private.record_employment_history()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_fields text[] := array['employment_type', 'employment_status', 'employment_start', 'employment_end',
                           'contract_hours_week', 'vacation_days_year', 'position', 'home_location_id', 'archived_at'];
  v_new    jsonb := to_jsonb(new);
  v_old    jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end;
  v_change jsonb := '{}'::jsonb;
  f        text;
begin
  foreach f in array v_fields loop
    if (v_new -> f) is distinct from (v_old -> f) and not (tg_op = 'INSERT' and v_new -> f = 'null'::jsonb) then
      v_change := v_change || jsonb_build_object(f, jsonb_build_object('von', v_old -> f, 'zu', v_new -> f));
    end if;
  end loop;
  if v_change <> '{}'::jsonb then
    insert into public.employment_history (employee_id, changed_by, changes, reason)
    values (new.id, (select auth.uid()), v_change, nullif(current_setting('app.change_reason', true), ''));
  end if;
  return null;
end $$;
create trigger employees_history after insert or update on public.employees
  for each row execute function private.record_employment_history();

create function private.prevent_history_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'Die Beschäftigungshistorie ist unveränderlich.' using errcode = '42501';
end $$;
create trigger employment_history_immutable before update or delete on public.employment_history
  for each row execute function private.prevent_history_change();


-- -------------------------------------------------------------------------------------
-- 4. Locations per employee (home location always included)
-- -------------------------------------------------------------------------------------
create table public.employee_locations (
  employee_id  uuid not null references public.employees (id) on delete cascade,
  location_id  uuid not null references public.locations (id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (employee_id, location_id)
);

create function private.ensure_home_location()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.employee_locations (employee_id, location_id)
  values (new.id, new.home_location_id) on conflict do nothing;
  return null;
end $$;
create trigger employees_home_location after insert or update of home_location_id on public.employees
  for each row execute function private.ensure_home_location();

create function private.guard_employee_locations()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.employees e where e.id = old.employee_id and e.home_location_id = old.location_id) then
    raise exception 'Der Stammstandort kann nicht entfernt werden.' using errcode = '23514';
  end if;
  return old;
end $$;
create trigger employee_locations_guard before delete on public.employee_locations
  for each row execute function private.guard_employee_locations();


-- -------------------------------------------------------------------------------------
-- 5. Admin notes, public team profiles, compensation (prepared), documents
-- -------------------------------------------------------------------------------------
create table public.employee_notes (
  id           uuid primary key default gen_random_uuid(),
  employee_id  uuid not null references public.employees (id) on delete cascade,
  text         text not null check (length(trim(text)) between 2 and 2000),
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now()
);
create index employee_notes_employee on public.employee_notes (employee_id, created_at desc);

-- Website team page. Never published automatically: is_visible defaults to false and needs
-- the documented consent of the employee.
create table public.employee_public_profiles (
  employee_id      uuid primary key references public.employees (id) on delete cascade,
  slug             text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,60}$'),
  display_name     text not null check (length(trim(display_name)) between 2 and 60),
  role_label       text check (role_label is null or length(role_label) <= 80),
  bio              text check (bio is null or length(bio) <= 1200),
  photo_media_id   text check (photo_media_id is null or photo_media_id ~ '^[a-z0-9][a-z0-9-]*$'),
  specializations  text[] not null default '{}',
  sort_order       int not null default 0,
  is_visible       boolean not null default false,
  is_bookable      boolean not null default false,
  consent_at       timestamptz,
  updated_at       timestamptz not null default now(),
  updated_by       uuid references auth.users (id) on delete set null,
  constraint public_profile_consent check (not is_visible or consent_at is not null)
);

-- Prepared for payroll (Step 9). Versioned; nothing is calculated here.
create table public.employee_compensation (
  id                    uuid primary key default gen_random_uuid(),
  employee_id           uuid not null references public.employees (id) on delete cascade,
  valid_from            date not null,
  valid_to              date,
  pay_type              public.pay_type not null,
  hourly_rate_cents     int check (hourly_rate_cents between 0 and 100000),
  monthly_salary_cents  int check (monthly_salary_cents between 0 and 5000000),
  note                  text check (note is null or length(note) <= 500),
  created_by            uuid references auth.users (id) on delete set null,
  created_at            timestamptz not null default now(),
  constraint compensation_period check (valid_to is null or valid_to >= valid_from),
  constraint compensation_amount check (
    (pay_type = 'stundenlohn' and hourly_rate_cents is not null and monthly_salary_cents is null)
    or (pay_type = 'festgehalt' and monthly_salary_cents is not null and hourly_rate_cents is null)),
  constraint compensation_no_overlap exclude using gist (
    employee_id with =, daterange(valid_from, coalesce(valid_to, 'infinity'::date), '[]') with &&)
);

create table public.employee_documents (
  id                    uuid primary key default gen_random_uuid(),
  employee_id           uuid not null references public.employees (id) on delete cascade,
  kind                  public.document_kind not null,
  title                 text not null check (length(trim(title)) between 2 and 120),
  storage_path          text not null unique,
  mime_type             text not null check (mime_type in ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes            int not null check (size_bytes between 1 and 10485760),
  shared_with_employee  boolean not null default false,
  uploaded_by           uuid references auth.users (id) on delete set null,
  created_at            timestamptz not null default now(),
  archived_at           timestamptz,
  constraint documents_path_prefix check (storage_path like employee_id::text || '/%')
);


-- -------------------------------------------------------------------------------------
-- 6. Work schedules: versioned weekly plans, several shifts per day, exceptions
-- -------------------------------------------------------------------------------------
create table public.work_schedules (
  id           uuid primary key default gen_random_uuid(),
  employee_id  uuid not null references public.employees (id) on delete cascade,
  valid_from   date not null,
  valid_to     date,
  note         text check (note is null or length(note) <= 300),
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  constraint work_schedules_period check (valid_to is null or valid_to >= valid_from),
  constraint work_schedules_no_overlap exclude using gist (
    employee_id with =, daterange(valid_from, coalesce(valid_to, 'infinity'::date), '[]') with &&)
);

create table public.work_schedule_shifts (
  id             uuid primary key default gen_random_uuid(),
  schedule_id    uuid not null references public.work_schedules (id) on delete cascade,
  weekday        smallint not null check (weekday between 1 and 7),
  starts         time not null,
  ends           time not null,
  break_minutes  int not null default 0 check (break_minutes between 0 and 180),
  location_id    uuid not null default private.default_location_id() references public.locations (id),
  constraint shift_order check (ends > starts),
  constraint shift_break_fits check (break_minutes * 60 < extract(epoch from (ends - starts))),
  constraint shift_no_overlap exclude using gist (
    schedule_id with =, weekday with =,
    int4range((extract(hour from starts) * 60 + extract(minute from starts))::int,
              (extract(hour from ends) * 60 + extract(minute from ends))::int) with &&)
);

create table public.schedule_exceptions (
  id           uuid primary key default gen_random_uuid(),
  employee_id  uuid not null references public.employees (id) on delete cascade,
  date         date not null,
  is_day_off   boolean not null,
  note         text check (note is null or length(note) <= 300),
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  unique (employee_id, date)
);

create table public.schedule_exception_shifts (
  id             uuid primary key default gen_random_uuid(),
  exception_id   uuid not null references public.schedule_exceptions (id) on delete cascade,
  starts         time not null,
  ends           time not null,
  break_minutes  int not null default 0 check (break_minutes between 0 and 180),
  location_id    uuid not null default private.default_location_id() references public.locations (id),
  constraint exc_shift_order check (ends > starts),
  constraint exc_shift_break_fits check (break_minutes * 60 < extract(epoch from (ends - starts))),
  constraint exc_shift_no_overlap exclude using gist (
    exception_id with =,
    int4range((extract(hour from starts) * 60 + extract(minute from starts))::int,
              (extract(hour from ends) * 60 + extract(minute from ends))::int) with &&)
);

create function private.guard_exception_shift()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.schedule_exceptions x where x.id = new.exception_id and x.is_day_off) then
    raise exception 'Ein freier Tag kann keine Schichten enthalten.' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger schedule_exception_shift_guard before insert or update on public.schedule_exception_shifts
  for each row execute function private.guard_exception_shift();


-- -------------------------------------------------------------------------------------
-- 7. Leave: absence types, entitlements, adjustments, requests
-- -------------------------------------------------------------------------------------
create table public.absence_types (
  key                text primary key check (key ~ '^[a-z][a-z0-9_]{1,30}$'),
  label              text not null check (length(trim(label)) between 2 and 60),
  deducts_vacation   boolean not null default false,
  requires_approval  boolean not null default true,
  is_sick            boolean not null default false,   -- never stores a diagnosis or note
  allows_partial     boolean not null default true,
  sort_order         int not null default 0,
  is_active          boolean not null default true,
  constraint absence_sick_no_vacation check (not (is_sick and deducts_vacation))
);
insert into public.absence_types (key, label, deducts_vacation, requires_approval, is_sick, allows_partial, sort_order) values
  ('urlaub',    'Urlaub',               true,  true,  false, true,  10),
  ('krank',     'Krankheit',            false, false, true,  true,  20),
  ('sonstiges', 'Sonstige Abwesenheit', false, true,  false, true,  30);

create table public.leave_entitlements (
  employee_id           uuid not null references public.employees (id) on delete cascade,
  year                  int not null check (year between 2020 and 2100),
  base_days             numeric(4,1) not null check (base_days between 0 and 60),
  carried_over_days     numeric(4,1) not null default 0 check (carried_over_days between 0 and 60),
  carryover_expires_on  date,
  note                  text check (note is null or length(note) <= 300),
  updated_by            uuid references auth.users (id) on delete set null,
  updated_at            timestamptz not null default now(),
  primary key (employee_id, year)
);

create table public.leave_adjustments (
  id           uuid primary key default gen_random_uuid(),
  employee_id  uuid not null references public.employees (id) on delete cascade,
  year         int not null check (year between 2020 and 2100),
  days         numeric(4,1) not null check (days <> 0 and days between -60 and 60),
  reason       text not null check (length(trim(reason)) >= 5),
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now()
);

create table public.leave_requests (
  id                    uuid primary key default gen_random_uuid(),
  employee_id           uuid not null references public.employees (id) on delete cascade,
  absence_type          text not null references public.absence_types (key),
  starts_on             date not null,
  ends_on               date not null,
  day_part              public.day_part not null default 'ganztags',
  days                  numeric(5,1) not null check (days > 0),   -- working days per the employee's schedule
  status                public.leave_status not null default 'beantragt',
  note                  text check (note is null or length(note) <= 500),
  certificate_received  boolean,                                   -- sick leave only
  requested_by          uuid references auth.users (id) on delete set null,
  decided_by            uuid references auth.users (id) on delete set null,
  decided_at            timestamptz,
  decision_note         text check (decision_note is null or length(decision_note) <= 500),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint leave_dates check (ends_on >= starts_on and ends_on - starts_on <= 366),
  constraint leave_partial_single_day check (day_part = 'ganztags' or starts_on = ends_on),
  constraint leave_rejection_reason check (status <> 'abgelehnt' or length(trim(coalesce(decision_note, ''))) >= 3),
  constraint leave_no_overlap exclude using gist (
    employee_id with =, daterange(starts_on, ends_on, '[]') with &&) where (status in ('beantragt', 'genehmigt'))
);
create index leave_requests_employee on public.leave_requests (employee_id, starts_on desc);
create index leave_requests_status on public.leave_requests (status, starts_on);


-- -------------------------------------------------------------------------------------
-- 8. Schedule + working-day functions (dates are local salon dates)
-- -------------------------------------------------------------------------------------
-- Planned shifts of an employee on a date: exception > valid schedule version.
create function private.employee_shifts(p_employee uuid, p_date date)
returns table (starts time, ends time, break_minutes int, location_id uuid, source text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_exc public.schedule_exceptions;
begin
  select * into v_exc from public.schedule_exceptions x where x.employee_id = p_employee and x.date = p_date;
  if found then
    if not v_exc.is_day_off then
      return query select s.starts, s.ends, s.break_minutes, s.location_id, 'ausnahme'::text
                     from public.schedule_exception_shifts s where s.exception_id = v_exc.id order by s.starts;
    end if;
    return;
  end if;
  return query
    select s.starts, s.ends, s.break_minutes, s.location_id, 'plan'::text
      from public.work_schedules w
      join public.work_schedule_shifts s on s.schedule_id = w.id
     where w.employee_id = p_employee and p_date >= w.valid_from and (w.valid_to is null or p_date <= w.valid_to)
       and s.weekday = extract(isodow from p_date)::int
     order by s.starts;
end $$;

-- Salon-wide day off for the employee's home location (closure or public holiday that the
-- location closes on; unconfirmed holiday closing counts as closed, same rule as Step 2).
create function private.salon_closed_on(p_employee uuid, p_date date)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.employees e
                   join public.opening_exceptions x on x.location_id = e.home_location_id
                  where e.id = p_employee and x.kind = 'closed' and p_date between x.starts_on and x.ends_on)
      or exists (select 1 from public.employees e
                   join public.locations l on l.id = e.home_location_id
                   join public.public_holidays h on h.region_code = l.holiday_region and h.date = p_date
                  where e.id = p_employee and coalesce(l.closed_on_public_holidays, true))
$$;

create function private.is_working_day(p_employee uuid, p_date date)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.employee_shifts(p_employee, p_date)) and not private.salon_closed_on(p_employee, p_date)
$$;

-- Leave days for a period: planned working days (half day = 0.5). Holidays and salon closures
-- are not deducted. NULL when the employee has no schedule at all (no guessing).
create function private.leave_days(p_employee uuid, p_from date, p_to date, p_part public.day_part)
returns numeric language plpgsql stable security definer set search_path = '' as $$
declare
  v_days numeric := 0;
  d      date;
begin
  if not exists (select 1 from public.work_schedules w where w.employee_id = p_employee) then
    return null;
  end if;
  for d in select generate_series(p_from, p_to, interval '1 day')::date loop
    if private.is_working_day(p_employee, d) then v_days := v_days + 1; end if;
  end loop;
  if p_part <> 'ganztags' and v_days > 0 then v_days := 0.5; end if;
  return v_days;
end $$;

create function private.salon_today()
returns date language sql stable set search_path = '' as $$
  select (now() at time zone coalesce(private.location_tz(private.default_location_id()), 'Europe/Berlin'))::date
$$;


-- -------------------------------------------------------------------------------------
-- 9. RPCs (each authorizes itself; tables have no direct client writes where noted)
-- -------------------------------------------------------------------------------------
create function private.can_see_employee(p_employee uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_employee = private.current_employee_id() or private.has_permission('employees.view')
$$;

-- Balance per employee and year (own or leave.manage).
create function public.leave_balance(p_employee uuid, p_year int)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_ent public.leave_entitlements;
  v_adj numeric;
  v_app numeric;
  v_pen numeric;
begin
  if not (p_employee = private.current_employee_id() or private.has_permission('leave.manage')) then
    raise exception 'Keine Berechtigung.' using errcode = '42501';
  end if;
  select * into v_ent from public.leave_entitlements where employee_id = p_employee and year = p_year;
  select coalesce(sum(days), 0) into v_adj from public.leave_adjustments where employee_id = p_employee and year = p_year;
  select coalesce(sum(r.days) filter (where r.status = 'genehmigt'), 0), coalesce(sum(r.days) filter (where r.status = 'beantragt'), 0)
    into v_app, v_pen
    from public.leave_requests r join public.absence_types t on t.key = r.absence_type
   where r.employee_id = p_employee and t.deducts_vacation and extract(year from r.starts_on) = p_year;
  return jsonb_build_object(
    'year', p_year,
    'has_entitlement', v_ent.employee_id is not null,
    'base_days', v_ent.base_days,
    'carried_over_days', coalesce(v_ent.carried_over_days, 0),
    'carryover_expires_on', v_ent.carryover_expires_on,
    'adjustment_days', v_adj,
    'approved_days', v_app,
    'pending_days', v_pen,
    'remaining_days', case when v_ent.employee_id is null then null
                           else v_ent.base_days + v_ent.carried_over_days + v_adj - v_app - v_pen end);
end $$;

-- Shared validation + insert for requests and admin-recorded absences.
create function private.insert_leave(p_employee uuid, p_type text, p_from date, p_to date, p_part public.day_part,
                                     p_note text, p_status public.leave_status, p_certificate boolean)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_type public.absence_types;
  v_days numeric;
  v_bal  jsonb;
  v_id   uuid;
begin
  select * into v_type from public.absence_types where key = p_type and is_active;
  if not found then raise exception 'Unbekannte Abwesenheitsart.' using errcode = '22023'; end if;
  if p_part <> 'ganztags' and not v_type.allows_partial then
    raise exception 'Für diese Abwesenheitsart sind keine halben Tage möglich.' using errcode = '22023';
  end if;
  if v_type.is_sick and p_note is not null then
    raise exception 'Bei Krankheit werden keine Angaben zur Erkrankung gespeichert.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.employees e where e.id = p_employee and e.is_active) then
    raise exception 'Der Mitarbeiter ist nicht aktiv.' using errcode = '22023';
  end if;
  v_days := private.leave_days(p_employee, p_from, p_to, p_part);
  if v_days is null then raise exception 'KEIN_DIENSTPLAN: Für diesen Mitarbeiter ist noch kein Dienstplan hinterlegt.' using errcode = 'P0001'; end if;
  if v_days = 0 then raise exception 'KEINE_ARBEITSTAGE: Im gewählten Zeitraum liegen keine Arbeitstage.' using errcode = 'P0001'; end if;
  if v_type.deducts_vacation then
    if extract(year from p_from) <> extract(year from p_to) then
      raise exception 'JAHRESWECHSEL: Bitte Urlaub über den Jahreswechsel in zwei Anträgen stellen.' using errcode = 'P0001';
    end if;
    v_bal := public.leave_balance(p_employee, extract(year from p_from)::int);
    if not (v_bal ->> 'has_entitlement')::boolean then
      raise exception 'KEIN_ANSPRUCH: Für dieses Jahr ist noch kein Urlaubsanspruch hinterlegt.' using errcode = 'P0001';
    end if;
    if (v_bal ->> 'remaining_days')::numeric < v_days then
      raise exception 'NICHT_GENUG_URLAUB: Der verbleibende Urlaubsanspruch reicht nicht aus.' using errcode = 'P0001';
    end if;
  end if;
  insert into public.leave_requests (employee_id, absence_type, starts_on, ends_on, day_part, days, status, note,
                                     certificate_received, requested_by, decided_by, decided_at)
  values (p_employee, p_type, p_from, p_to, p_part, v_days, p_status, p_note,
          case when v_type.is_sick then coalesce(p_certificate, false) end, (select auth.uid()),
          case when p_status = 'genehmigt' then (select auth.uid()) end, case when p_status = 'genehmigt' then now() end)
  returning id into v_id;
  return v_id;
exception when exclusion_violation then
  raise exception 'UEBERSCHNEIDUNG: Für diesen Zeitraum besteht bereits eine Abwesenheit.' using errcode = 'P0001';
end $$;

-- Employee: own request. Sick reports need no approval; vacation must not start in the past.
create function public.request_leave(p_type text, p_from date, p_to date, p_part public.day_part default 'ganztags', p_note text default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_emp  uuid := private.current_employee_id();
  v_type public.absence_types;
begin
  if v_emp is null or not private.has_permission('leave.request_own') then
    raise exception 'Keine Berechtigung.' using errcode = '42501';
  end if;
  select * into v_type from public.absence_types where key = p_type and is_active;
  if found and not v_type.is_sick and p_from < private.salon_today() then
    raise exception 'VERGANGENHEIT: Der Zeitraum liegt in der Vergangenheit.' using errcode = 'P0001';
  end if;
  return private.insert_leave(v_emp, p_type, p_from, p_to, p_part, nullif(trim(p_note), ''),
                              case when found and not v_type.requires_approval then 'genehmigt'::public.leave_status else 'beantragt' end, null);
end $$;

-- Admin: record an absence directly (e.g. sick day reported by phone), approved.
create function public.record_absence(p_employee uuid, p_type text, p_from date, p_to date,
                                      p_part public.day_part default 'ganztags', p_note text default null, p_certificate boolean default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
begin
  if not private.has_permission('leave.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  return private.insert_leave(p_employee, p_type, p_from, p_to, p_part, nullif(trim(p_note), ''), 'genehmigt', p_certificate);
end $$;

-- Employee: cancel own pending request. Admin (leave.manage): cancel any open/approved one.
create function public.cancel_leave(p_id uuid, p_reason text default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_req public.leave_requests;
  v_admin boolean := private.has_permission('leave.manage');
begin
  select * into v_req from public.leave_requests where id = p_id for update;
  if not found then raise exception 'Antrag nicht gefunden.' using errcode = '42501'; end if;
  if v_admin then
    if v_req.status not in ('beantragt', 'genehmigt') then raise exception 'Dieser Antrag kann nicht storniert werden.' using errcode = 'P0001'; end if;
  elsif v_req.employee_id = private.current_employee_id() and private.has_permission('leave.request_own') then
    if v_req.status <> 'beantragt' then raise exception 'Nur offene Anträge können storniert werden.' using errcode = 'P0001'; end if;
  else
    raise exception 'Antrag nicht gefunden.' using errcode = '42501';
  end if;
  update public.leave_requests
     set status = 'storniert', decision_note = coalesce(nullif(trim(p_reason), ''), decision_note),
         decided_by = (select auth.uid()), decided_at = now(), updated_at = now()
   where id = p_id;
end $$;

-- Admin decision. Overlap and balance are re-checked at approval time.
create function public.decide_leave(p_id uuid, p_approve boolean, p_note text default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_req  public.leave_requests;
  v_type public.absence_types;
  v_bal  jsonb;
begin
  if not private.has_permission('leave.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  select * into v_req from public.leave_requests where id = p_id for update;
  if not found or v_req.status <> 'beantragt' then raise exception 'Nur offene Anträge können entschieden werden.' using errcode = 'P0001'; end if;
  if v_req.employee_id = private.current_employee_id() then
    raise exception 'Eigene Anträge können nicht selbst entschieden werden.' using errcode = '42501';
  end if;
  if not p_approve and length(trim(coalesce(p_note, ''))) < 3 then
    raise exception 'Bitte eine Begründung für die Ablehnung angeben.' using errcode = '22023';
  end if;
  select * into v_type from public.absence_types where key = v_req.absence_type;
  if p_approve and v_type.deducts_vacation then
    v_bal := public.leave_balance(v_req.employee_id, extract(year from v_req.starts_on)::int);
    -- pending includes this request already
    if (v_bal ->> 'remaining_days')::numeric < 0 then
      raise exception 'NICHT_GENUG_URLAUB: Der verbleibende Urlaubsanspruch reicht nicht aus.' using errcode = 'P0001';
    end if;
  end if;
  update public.leave_requests
     set status = case when p_approve then 'genehmigt'::public.leave_status else 'abgelehnt' end,
         decision_note = nullif(trim(p_note), ''), decided_by = (select auth.uid()), decided_at = now(), updated_at = now()
   where id = p_id;
end $$;

-- Admin: set (new version from a date) or correct (same start date) the weekly schedule.
-- p_shifts: [{"weekday":2,"starts":"09:00","ends":"18:00","break_minutes":30,"location_id":null}, …]
create function public.set_work_schedule(p_employee uuid, p_valid_from date, p_shifts jsonb, p_note text default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_current public.work_schedules;
  v_id      uuid;
  s         jsonb;
begin
  if not private.has_permission('employees.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if jsonb_typeof(p_shifts) <> 'array' or jsonb_array_length(p_shifts) > 50 then raise exception 'Ungültige Schichten.' using errcode = '22023'; end if;
  if not exists (select 1 from public.employees where id = p_employee) then raise exception 'Mitarbeiter nicht gefunden.' using errcode = '22023'; end if;
  if exists (select 1 from public.work_schedules where employee_id = p_employee and valid_from > p_valid_from) then
    raise exception 'Es gibt bereits einen späteren Dienstplan. Bitte diesen anpassen.' using errcode = 'P0001';
  end if;
  perform set_config('app.change_reason', coalesce(p_note, ''), true);

  select * into v_current from public.work_schedules
   where employee_id = p_employee and valid_from <= p_valid_from and (valid_to is null or valid_to >= p_valid_from)
   for update;
  if found and v_current.valid_from = p_valid_from then
    -- correction of this version (audited: deleted + inserted shift rows)
    delete from public.work_schedule_shifts where schedule_id = v_current.id;
    update public.work_schedules set note = nullif(trim(p_note), '') where id = v_current.id;
    v_id := v_current.id;
  else
    if found then
      update public.work_schedules set valid_to = p_valid_from - 1 where id = v_current.id;
    end if;
    insert into public.work_schedules (employee_id, valid_from, note, created_by)
    values (p_employee, p_valid_from, nullif(trim(p_note), ''), (select auth.uid()))
    returning id into v_id;
  end if;

  for s in select * from jsonb_array_elements(p_shifts) loop
    insert into public.work_schedule_shifts (schedule_id, weekday, starts, ends, break_minutes, location_id)
    values (v_id, (s ->> 'weekday')::smallint, (s ->> 'starts')::time, (s ->> 'ends')::time,
            coalesce((s ->> 'break_minutes')::int, 0),
            coalesce(nullif(s ->> 'location_id', '')::uuid, private.default_location_id()));
  end loop;
  return v_id;
exception when exclusion_violation then
  raise exception 'UEBERSCHNEIDUNG: Schichten dürfen sich nicht überschneiden.' using errcode = 'P0001';
end $$;

-- Planned days (own or employees.view): shifts, salon closure, approved/pending absence.
create function public.employee_schedule(p_employee uuid, p_from date, p_to date)
returns table (day date, starts time, ends time, break_minutes int, location_id uuid, source text,
               salon_closed boolean, absence text, absence_status public.leave_status)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  d date;
begin
  if not private.can_see_employee(p_employee) then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if p_to < p_from or p_to - p_from > 92 then raise exception 'Zeitraum ungültig (max. 93 Tage).' using errcode = '22023'; end if;
  for d in select generate_series(p_from, p_to, interval '1 day')::date loop
    return query
      with a as (
        select t.label, r.status from public.leave_requests r join public.absence_types t on t.key = r.absence_type
         where r.employee_id = p_employee and d between r.starts_on and r.ends_on and r.status in ('beantragt', 'genehmigt')
         order by r.status desc limit 1)
      select d, s.starts, s.ends, s.break_minutes, s.location_id, s.source, private.salon_closed_on(p_employee, d),
             (select label from a), (select status from a)
        from (select * from private.employee_shifts(p_employee, d)
              union all select null::time, null::time, null::int, null::uuid, null::text
               where not exists (select 1 from private.employee_shifts(p_employee, d))) s;
  end loop;
end $$;

-- Account status per employee for admins (no secret key needed): login linked, active, signed in.
create function public.employee_accounts()
returns table (employee_id uuid, user_id uuid, role public.app_role, account_active boolean,
               invitation_accepted boolean, last_sign_in_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select p.employee_id, p.id, p.role, p.is_active, u.email_confirmed_at is not null, u.last_sign_in_at
    from public.profiles p join auth.users u on u.id = p.id
   where p.employee_id is not null and private.has_permission('employees.view')
$$;


-- -------------------------------------------------------------------------------------
-- 10. Private storage: contracts/documents and internal profile photos
-- -------------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('hr-documents',    'hr-documents',    false, 10485760, array['application/pdf', 'image/jpeg', 'image/png']),
  ('employee-photos', 'employee-photos', false, 2097152,  array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create function private.storage_employee_id(p_name text)
returns uuid language plpgsql immutable set search_path = '' as $$
begin
  return split_part(p_name, '/', 1)::uuid;
exception when others then
  return null;
end $$;

create policy hr_documents_admin_all on storage.objects for all to authenticated
  using (bucket_id = 'hr-documents' and (select private.has_permission('employees.manage')) and (select private.mfa_ok()))
  with check (bucket_id = 'hr-documents' and (select private.has_permission('employees.manage')) and (select private.mfa_ok()));
create policy hr_documents_own_shared on storage.objects for select to authenticated
  using (bucket_id = 'hr-documents'
         and private.storage_employee_id(name) = (select private.current_employee_id())
         and exists (select 1 from public.employee_documents d
                      where d.storage_path = name and d.shared_with_employee and d.archived_at is null));
create policy employee_photos_admin_all on storage.objects for all to authenticated
  using (bucket_id = 'employee-photos' and (select private.has_permission('employees.manage')) and (select private.mfa_ok()))
  with check (bucket_id = 'employee-photos' and (select private.has_permission('employees.manage')) and (select private.mfa_ok()));
create policy employee_photos_read on storage.objects for select to authenticated
  using (bucket_id = 'employee-photos'
         and (private.storage_employee_id(name) = (select private.current_employee_id())
              or (select private.has_permission('employees.view'))));


-- -------------------------------------------------------------------------------------
-- 11. updated_by / created_by / audit
-- -------------------------------------------------------------------------------------
create trigger employee_notes_created     before insert on public.employee_notes           for each row execute function private.set_created_by();
create trigger public_profiles_updated    before insert or update on public.employee_public_profiles for each row execute function private.set_updated_by();
create trigger compensation_created       before insert on public.employee_compensation    for each row execute function private.set_created_by();
create trigger schedule_exceptions_created before insert on public.schedule_exceptions     for each row execute function private.set_created_by();
create trigger leave_entitlements_updated before insert or update on public.leave_entitlements for each row execute function private.set_updated_by();
create trigger leave_adjustments_created  before insert on public.leave_adjustments        for each row execute function private.set_created_by();

create function private.set_uploaded_by()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.uploaded_by := (select auth.uid());
  return new;
end $$;
create trigger employee_documents_uploaded before insert on public.employee_documents for each row execute function private.set_uploaded_by();

create trigger audit_employment_types     after insert or update or delete on public.employment_types         for each row execute function audit.capture();
create trigger audit_employee_locations   after insert or update or delete on public.employee_locations       for each row execute function audit.capture();
create trigger audit_employee_notes       after insert or update or delete on public.employee_notes           for each row execute function audit.capture('text');
create trigger audit_public_profiles      after insert or update or delete on public.employee_public_profiles for each row execute function audit.capture();
create trigger audit_compensation         after insert or update or delete on public.employee_compensation    for each row execute function audit.capture('hourly_rate_cents', 'monthly_salary_cents', 'note');
create trigger audit_documents            after insert or update or delete on public.employee_documents       for each row execute function audit.capture('title');
create trigger audit_work_schedules       after insert or update or delete on public.work_schedules           for each row execute function audit.capture();
create trigger audit_work_schedule_shifts after insert or update or delete on public.work_schedule_shifts     for each row execute function audit.capture();
create trigger audit_schedule_exceptions  after insert or update or delete on public.schedule_exceptions      for each row execute function audit.capture('note');
create trigger audit_exception_shifts     after insert or update or delete on public.schedule_exception_shifts for each row execute function audit.capture();
create trigger audit_absence_types        after insert or update or delete on public.absence_types            for each row execute function audit.capture();
create trigger audit_leave_entitlements   after insert or update or delete on public.leave_entitlements       for each row execute function audit.capture('note');
create trigger audit_leave_adjustments    after insert or update or delete on public.leave_adjustments        for each row execute function audit.capture('reason');
create trigger audit_leave_requests       after insert or update or delete on public.leave_requests           for each row execute function audit.capture('note', 'decision_note');


-- -------------------------------------------------------------------------------------
-- 12. Row Level Security
-- -------------------------------------------------------------------------------------
alter table public.employment_types           enable row level security;
alter table public.employment_history         enable row level security;
alter table public.employee_locations         enable row level security;
alter table public.employee_notes             enable row level security;
alter table public.employee_public_profiles   enable row level security;
alter table public.employee_compensation      enable row level security;
alter table public.employee_documents         enable row level security;
alter table public.work_schedules             enable row level security;
alter table public.work_schedule_shifts       enable row level security;
alter table public.schedule_exceptions        enable row level security;
alter table public.schedule_exception_shifts  enable row level security;
alter table public.absence_types              enable row level security;
alter table public.leave_entitlements         enable row level security;
alter table public.leave_adjustments          enable row level security;
alter table public.leave_requests             enable row level security;

-- configuration (all signed-in users read; managed with permission + MFA)
create policy employment_types_read  on public.employment_types for select to authenticated using (true);
create policy employment_types_write on public.employment_types for all to authenticated
  using ((select private.has_permission('employees.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('employees.manage')) and (select private.mfa_ok()));
create policy absence_types_read  on public.absence_types for select to authenticated using (true);
create policy absence_types_write on public.absence_types for all to authenticated
  using ((select private.has_permission('leave.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('leave.manage')) and (select private.mfa_ok()));

-- own or directory permission
create policy employment_history_read on public.employment_history for select to authenticated
  using (employee_id = (select private.current_employee_id()) or (select private.has_permission('employees.view')));
create policy employee_locations_read on public.employee_locations for select to authenticated
  using (employee_id = (select private.current_employee_id()) or (select private.has_permission('employees.view')));
create policy employee_locations_write on public.employee_locations for all to authenticated
  using ((select private.has_permission('employees.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('employees.manage')) and (select private.mfa_ok()));

-- admin notes: never visible to the employee
create policy employee_notes_read on public.employee_notes for select to authenticated
  using ((select private.has_permission('employees.manage')));
create policy employee_notes_insert on public.employee_notes for insert to authenticated
  with check ((select private.has_permission('employees.manage')) and (select private.mfa_ok()));

-- public team profiles: anon sees published ones only; staff see their own
create policy public_profiles_anon on public.employee_public_profiles for select to anon using (is_visible);
create policy public_profiles_read on public.employee_public_profiles for select to authenticated
  using (is_visible or employee_id = (select private.current_employee_id()) or (select private.has_permission('employees.view')));
create policy public_profiles_write on public.employee_public_profiles for all to authenticated
  using ((select private.has_permission('employees.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('employees.manage')) and (select private.mfa_ok()));

-- compensation: payroll roles (MFA via has_permission) or own with payroll.view_own
create policy compensation_read on public.employee_compensation for select to authenticated
  using ((select private.has_permission('payroll.view'))
         or (employee_id = (select private.current_employee_id()) and (select private.has_permission('payroll.view_own'))));
create policy compensation_write on public.employee_compensation for all to authenticated
  using ((select private.has_permission('payroll.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('payroll.manage')) and (select private.mfa_ok()));

-- documents: managers (MFA) or own documents explicitly shared
create policy documents_read on public.employee_documents for select to authenticated
  using (((select private.has_permission('employees.manage')) and (select private.mfa_ok()))
         or (employee_id = (select private.current_employee_id()) and shared_with_employee and archived_at is null));
create policy documents_insert on public.employee_documents for insert to authenticated
  with check ((select private.has_permission('employees.manage')) and (select private.mfa_ok()));
create policy documents_update on public.employee_documents for update to authenticated
  using ((select private.has_permission('employees.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('employees.manage')) and (select private.mfa_ok()));

-- schedules: own or directory; versions/shifts written only through set_work_schedule
create policy work_schedules_read on public.work_schedules for select to authenticated
  using (employee_id = (select private.current_employee_id()) or (select private.has_permission('employees.view')));
create policy work_schedule_shifts_read on public.work_schedule_shifts for select to authenticated
  using (exists (select 1 from public.work_schedules w where w.id = schedule_id
                  and (w.employee_id = (select private.current_employee_id()) or (select private.has_permission('employees.view')))));
create policy schedule_exceptions_read on public.schedule_exceptions for select to authenticated
  using (employee_id = (select private.current_employee_id()) or (select private.has_permission('employees.view')));
create policy schedule_exceptions_write on public.schedule_exceptions for all to authenticated
  using ((select private.has_permission('employees.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('employees.manage')) and (select private.mfa_ok()));
create policy exception_shifts_read on public.schedule_exception_shifts for select to authenticated
  using (exists (select 1 from public.schedule_exceptions x where x.id = exception_id
                  and (x.employee_id = (select private.current_employee_id()) or (select private.has_permission('employees.view')))));
create policy exception_shifts_write on public.schedule_exception_shifts for all to authenticated
  using ((select private.has_permission('employees.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('employees.manage')) and (select private.mfa_ok()));

-- leave: own or leave.manage; requests written only through RPCs
create policy leave_entitlements_read on public.leave_entitlements for select to authenticated
  using (employee_id = (select private.current_employee_id()) or (select private.has_permission('leave.manage')));
create policy leave_entitlements_write on public.leave_entitlements for all to authenticated
  using ((select private.has_permission('leave.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('leave.manage')) and (select private.mfa_ok()));
create policy leave_adjustments_read on public.leave_adjustments for select to authenticated
  using (employee_id = (select private.current_employee_id()) or (select private.has_permission('leave.manage')));
create policy leave_adjustments_insert on public.leave_adjustments for insert to authenticated
  with check ((select private.has_permission('leave.manage')) and (select private.mfa_ok()));
create policy leave_requests_read on public.leave_requests for select to authenticated
  using (employee_id = (select private.current_employee_id()) or (select private.has_permission('leave.manage')));


-- -------------------------------------------------------------------------------------
-- 13. Grants (service_role: nothing; anon: published team profiles only)
-- -------------------------------------------------------------------------------------
grant update (employment_status, termination_reason, archived_at) on public.employees to authenticated;

grant select on public.employment_types to authenticated;
grant insert (key, label, sort_order, is_active) on public.employment_types to authenticated;
grant update (label, sort_order, is_active) on public.employment_types to authenticated;

grant select on public.employment_history to authenticated;

grant select, delete on public.employee_locations to authenticated;
grant insert (employee_id, location_id) on public.employee_locations to authenticated;

grant select on public.employee_notes to authenticated;
grant insert (employee_id, text) on public.employee_notes to authenticated;

grant select (slug, display_name, role_label, bio, photo_media_id, specializations, sort_order, is_bookable)
  on public.employee_public_profiles to anon;
grant select on public.employee_public_profiles to authenticated;
grant insert (employee_id, slug, display_name, role_label, bio, photo_media_id, specializations, sort_order, is_visible, is_bookable, consent_at)
  on public.employee_public_profiles to authenticated;
grant update (slug, display_name, role_label, bio, photo_media_id, specializations, sort_order, is_visible, is_bookable, consent_at)
  on public.employee_public_profiles to authenticated;

grant select on public.employee_compensation to authenticated;
grant insert (employee_id, valid_from, valid_to, pay_type, hourly_rate_cents, monthly_salary_cents, note)
  on public.employee_compensation to authenticated;
grant update (valid_to, note) on public.employee_compensation to authenticated;

grant select on public.employee_documents to authenticated;
grant insert (employee_id, kind, title, storage_path, mime_type, size_bytes, shared_with_employee)
  on public.employee_documents to authenticated;
grant update (title, shared_with_employee, archived_at) on public.employee_documents to authenticated;

grant select on public.work_schedules, public.work_schedule_shifts to authenticated;
grant select, delete on public.schedule_exceptions, public.schedule_exception_shifts to authenticated;
grant insert (employee_id, date, is_day_off, note) on public.schedule_exceptions to authenticated;
grant insert (exception_id, starts, ends, break_minutes, location_id) on public.schedule_exception_shifts to authenticated;

grant select on public.absence_types to authenticated;
grant insert (key, label, deducts_vacation, requires_approval, is_sick, allows_partial, sort_order, is_active) on public.absence_types to authenticated;
grant update (label, requires_approval, allows_partial, sort_order, is_active) on public.absence_types to authenticated;

grant select on public.leave_entitlements to authenticated;
grant insert (employee_id, year, base_days, carried_over_days, carryover_expires_on, note) on public.leave_entitlements to authenticated;
grant update (base_days, carried_over_days, carryover_expires_on, note) on public.leave_entitlements to authenticated;

grant select on public.leave_adjustments to authenticated;
grant insert (employee_id, year, days, reason) on public.leave_adjustments to authenticated;

grant select on public.leave_requests to authenticated;

revoke execute on function
  private.sync_employee_state(), private.close_account_on_termination(), private.record_employment_history(),
  private.prevent_history_change(), private.ensure_home_location(), private.guard_employee_locations(),
  private.guard_exception_shift(), private.employee_shifts(uuid, date), private.salon_closed_on(uuid, date),
  private.is_working_day(uuid, date), private.leave_days(uuid, date, date, public.day_part), private.salon_today(),
  private.can_see_employee(uuid), private.insert_leave(uuid, text, date, date, public.day_part, text, public.leave_status, boolean),
  private.storage_employee_id(text), private.set_uploaded_by(),
  public.leave_balance(uuid, int), public.request_leave(text, date, date, public.day_part, text),
  public.record_absence(uuid, text, date, date, public.day_part, text, boolean), public.cancel_leave(uuid, text),
  public.decide_leave(uuid, boolean, text), public.set_work_schedule(uuid, date, jsonb, text),
  public.employee_schedule(uuid, date, date), public.employee_accounts()
from public, anon, authenticated, service_role;

grant execute on function
  public.leave_balance(uuid, int), public.request_leave(text, date, date, public.day_part, text),
  public.record_absence(uuid, text, date, date, public.day_part, text, boolean), public.cancel_leave(uuid, text),
  public.decide_leave(uuid, boolean, text), public.set_work_schedule(uuid, date, jsonb, text),
  public.employee_schedule(uuid, date, date), public.employee_accounts(),
  private.storage_employee_id(text)          -- used inside storage policies (caller's rights)
to authenticated;
