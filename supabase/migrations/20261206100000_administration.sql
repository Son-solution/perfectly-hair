-- =====================================================================================
-- Phase 5B · Step 11 · Administration, configuration, planned breaks, documents, reports, CMS
-- See docs/PHASE_5B_ARCHITECTURE.md §25.
--
-- Additive. Changed existing objects (restored by the rollback script):
--   * private.appointment_issues / private.issue_message: planned breaks block confirmation
--   * public.set_work_schedule: + planned breaks per shift + explicit conflict resolution
-- No catalogue value, no business rule and no legal setting is changed or invented.
-- =====================================================================================

create function private.tmin(p time)
returns int language sql immutable set search_path = '' as $$
  select (extract(hour from p) * 60 + extract(minute from p))::int
$$;


-- -------------------------------------------------------------------------------------
-- 1. Locations: create further locations (the default location stays the default)
-- -------------------------------------------------------------------------------------
create policy locations_insert on public.locations for insert to authenticated
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()) and not is_default);
grant insert (slug, name, timezone, street, postal_code, city, country, phone_display, phone_e164, email,
              holiday_region, closed_on_public_holidays)
  on public.locations to authenticated;

-- every location gets its own booking settings (REQUEST_ONLY defaults) and audience rules
create function private.init_location()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.booking_settings (location_id) values (new.id) on conflict do nothing;
  insert into public.audience_booking_rules (location_id, audience)
  select new.id, a from unnest(enum_range(null::public.audience)) as a on conflict do nothing;
  return null;
end $$;
create trigger locations_init after insert on public.locations for each row execute function private.init_location();


-- -------------------------------------------------------------------------------------
-- 2. Retention settings (decisions only; report-only until the Step-12 deletion job)
--    NULL = not decided by the owner. Nothing is deleted automatically.
-- -------------------------------------------------------------------------------------
create table public.retention_settings (
  id                       boolean primary key default true check (id),
  customers_months         int check (customers_months between 1 and 240),
  attendance_years         int check (attendance_years between 1 and 30),
  payroll_years            int check (payroll_years between 1 and 30),
  documents_years          int check (documents_years between 1 and 30),
  content_versions_months  int check (content_versions_months between 1 and 240),
  note                     text check (note is null or length(note) <= 1000),
  approved_at              timestamptz,
  approved_by              uuid references auth.users (id) on delete set null,
  updated_at               timestamptz not null default now(),
  updated_by               uuid references auth.users (id) on delete set null
);
insert into public.retention_settings (id) values (true);
create trigger retention_settings_updated before update on public.retention_settings for each row execute function private.set_updated_by();
create trigger audit_retention_settings after insert or update or delete on public.retention_settings for each row execute function audit.capture();


-- -------------------------------------------------------------------------------------
-- 3. Privacy-notice versions (history). Activating a version requires the explicit
--    confirmation that the text was legally reviewed. Activation alone does not open any
--    public form (Turnstile etc. stay required).
-- -------------------------------------------------------------------------------------
create table public.privacy_notice_versions (
  id              uuid primary key default gen_random_uuid(),
  scope           text not null check (scope in ('anfrage', 'bewerbung')),
  version         text not null check (length(trim(version)) between 1 and 40),
  summary         text check (summary is null or length(summary) <= 500),
  legal_reviewed  boolean not null default false,
  created_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  activated_at    timestamptz,
  activated_by    uuid references auth.users (id) on delete set null,
  unique (scope, version)
);
create trigger privacy_notice_versions_created before insert on public.privacy_notice_versions for each row execute function private.set_created_by();
create trigger audit_privacy_notice_versions after insert or update or delete on public.privacy_notice_versions for each row execute function audit.capture();

create function public.activate_privacy_notice(p_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v public.privacy_notice_versions;
begin
  if not (private.has_permission('settings.manage') and private.mfa_ok()) then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  select * into v from public.privacy_notice_versions where id = p_id for update;
  if not found then raise exception 'Version nicht gefunden.' using errcode = '22023'; end if;
  if not v.legal_reviewed then
    raise exception 'NICHT_GEPRUEFT: Nur rechtlich geprüfte Versionen können aktiviert werden.' using errcode = 'P0001';
  end if;
  if v.scope = 'anfrage' then
    update public.booking_settings set privacy_notice_version = v.version;
  else
    update public.recruitment_settings set privacy_notice_version = v.version where id;
  end if;
  update public.privacy_notice_versions set activated_at = now(), activated_by = (select auth.uid()) where id = p_id;
end $$;


-- -------------------------------------------------------------------------------------
-- 4. Users, roles and per-user permissions
-- -------------------------------------------------------------------------------------
create function public.admin_user_overview()
returns table (user_id uuid, email text, role public.app_role, is_active boolean, deactivated_reason text,
               employee_id uuid, employee_name text, invitation_accepted boolean, last_sign_in_at timestamptz,
               mfa_enrolled boolean, overrides jsonb, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select p.id, u.email::text, p.role, p.is_active, p.deactivated_reason, p.employee_id,
         case when e.id is null then null else e.first_name || ' ' || e.last_name end,
         u.email_confirmed_at is not null, u.last_sign_in_at,
         exists (select 1 from auth.mfa_factors f where f.user_id = p.id and f.status::text = 'verified'),
         case when private.has_permission('roles.manage') then
           coalesce((select jsonb_agg(jsonb_build_object('permission', o.permission, 'effect', o.effect, 'reason', o.reason,
                                                         'created_at', o.created_at) order by o.permission)
                       from public.profile_permission_overrides o where o.profile_id = p.id), '[]'::jsonb)
         end,
         p.created_at
    from public.profiles p
    join auth.users u on u.id = p.id
    left join public.employees e on e.id = p.employee_id
   where private.has_permission('employees.manage') and private.mfa_ok()
   order by p.role, e.last_name nulls first, u.email
$$;

create function public.set_user_role(p_user uuid, p_role public.app_role, p_reason text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v public.profiles;
begin
  if not (private.has_permission('roles.manage') and private.mfa_ok()) then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'BEGRUENDUNG: Bitte eine Begründung (mind. 5 Zeichen) angeben.' using errcode = '22023'; end if;
  if p_user = (select auth.uid()) then raise exception 'NICHT_ERLAUBT: Die eigene Rolle kann nicht geändert werden.' using errcode = '42501'; end if;
  select * into v from public.profiles where id = p_user for update;
  if not found then raise exception 'Konto nicht gefunden.' using errcode = '22023'; end if;
  if p_role = 'staff' and v.employee_id is null then
    raise exception 'MITARBEITER_FEHLT: Mitarbeiterkonten brauchen einen Mitarbeiterdatensatz.' using errcode = 'P0001';
  end if;
  perform set_config('app.audit_reason', left(trim(p_reason), 300), true);
  update public.profiles set role = p_role where id = p_user;   -- guard_profiles: super admin, last super admin
end $$;

-- p_effect: 'grant' | 'revoke' | NULL (= back to the role default). Delete + insert so the
-- audit log always holds the complete row (profile_id) for the permission history.
create function public.set_permission_override(p_user uuid, p_permission text, p_effect text, p_reason text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if not (private.has_permission('roles.manage') and private.mfa_ok()) then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if p_user = (select auth.uid()) then raise exception 'NICHT_ERLAUBT: Eigene Berechtigungen können nicht geändert werden.' using errcode = '42501'; end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'BEGRUENDUNG: Bitte eine Begründung (mind. 5 Zeichen) angeben.' using errcode = '22023'; end if;
  if p_effect is not null and p_effect not in ('grant', 'revoke') then raise exception 'Ungültige Angabe.' using errcode = '22023'; end if;
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'Konto nicht gefunden.' using errcode = '22023'; end if;
  if not exists (select 1 from public.permissions where key = p_permission) then raise exception 'Unbekannte Berechtigung.' using errcode = '22023'; end if;
  perform set_config('app.audit_reason', left(trim(p_reason), 300), true);
  delete from public.profile_permission_overrides where profile_id = p_user and permission = p_permission;
  if p_effect is not null then
    insert into public.profile_permission_overrides (profile_id, permission, effect, reason)
    values (p_user, p_permission, p_effect, trim(p_reason));        -- guard: no super-admin-only grants
  end if;
end $$;

-- Role, status, permission and account events of one user (newest first).
create function public.account_history(p_user uuid, p_limit int default 50)
returns table (occurred_at timestamptz, actor text, action text, table_name text, changed_fields text[],
               old_data jsonb, new_data jsonb, reason text)
language sql stable security definer set search_path = '' as $$
  select l.occurred_at,
         coalesce((select e.first_name || ' ' || e.last_name from public.profiles ap join public.employees e on e.id = ap.employee_id
                    where ap.id = l.actor_id), case when l.actor_id is null then 'System' else 'Konto' end),
         l.action, l.table_name, l.changed_fields, l.old_data, l.new_data, l.reason
    from audit.log l
   where private.mfa_ok()
     and (private.has_permission('roles.manage') or private.has_permission('employees.manage'))
     and ((l.table_name = 'public.profiles' and l.record_id = p_user::text)
          or (l.table_name = 'public.profile_permission_overrides'
              and (l.new_data ->> 'profile_id' = p_user::text or l.old_data ->> 'profile_id' = p_user::text))
          or (l.table_name = 'auth.users' and l.record_id = p_user::text))
   order by l.id desc
   limit least(greatest(coalesce(p_limit, 50), 1), 200)
$$;


-- -------------------------------------------------------------------------------------
-- 5. Planned breaks (exact times, several per shift; weekly plan and date exceptions)
--    Planned breaks are part of the PLAN only. Actual attendance breaks stay separate and
--    nothing is deducted automatically.
-- -------------------------------------------------------------------------------------
create table public.work_schedule_breaks (
  id        uuid primary key default gen_random_uuid(),
  shift_id  uuid not null references public.work_schedule_shifts (id) on delete cascade,
  starts    time not null,
  ends      time not null,
  constraint planned_break_order check (ends > starts),
  constraint planned_break_no_overlap exclude using gist (
    shift_id with =, int4range(private.tmin(starts), private.tmin(ends)) with &&)
);
create index work_schedule_breaks_shift on public.work_schedule_breaks (shift_id);

create table public.schedule_exception_breaks (
  id                  uuid primary key default gen_random_uuid(),
  exception_shift_id  uuid not null references public.schedule_exception_shifts (id) on delete cascade,
  starts              time not null,
  ends                time not null,
  constraint exc_break_order check (ends > starts),
  constraint exc_break_no_overlap exclude using gist (
    exception_shift_id with =, int4range(private.tmin(starts), private.tmin(ends)) with &&)
);
create index schedule_exception_breaks_shift on public.schedule_exception_breaks (exception_shift_id);

create function private.guard_planned_break()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_s time;
  v_e time;
begin
  if tg_table_name = 'work_schedule_breaks' then
    select s.starts, s.ends into v_s, v_e from public.work_schedule_shifts s where s.id = new.shift_id;
  else
    select s.starts, s.ends into v_s, v_e from public.schedule_exception_shifts s where s.id = new.exception_shift_id;
  end if;
  if new.starts <= v_s or new.ends >= v_e then
    raise exception 'PAUSE_AUSSERHALB: Eine geplante Pause muss innerhalb der Schicht liegen.' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger work_schedule_breaks_guard before insert or update on public.work_schedule_breaks
  for each row execute function private.guard_planned_break();
create trigger schedule_exception_breaks_guard before insert or update on public.schedule_exception_breaks
  for each row execute function private.guard_planned_break();
create trigger audit_work_schedule_breaks after insert or update or delete on public.work_schedule_breaks for each row execute function audit.capture();
create trigger audit_schedule_exception_breaks after insert or update or delete on public.schedule_exception_breaks for each row execute function audit.capture();

-- Planned breaks of an employee on a date (same precedence as employee_shifts).
create function private.employee_breaks(p_employee uuid, p_date date)
returns table (starts time, ends time, location_id uuid)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_exc public.schedule_exceptions;
begin
  select * into v_exc from public.schedule_exceptions x where x.employee_id = p_employee and x.date = p_date;
  if found then
    if not v_exc.is_day_off then
      return query select b.starts, b.ends, s.location_id
                     from public.schedule_exception_shifts s
                     join public.schedule_exception_breaks b on b.exception_shift_id = s.id
                    where s.exception_id = v_exc.id order by b.starts;
    end if;
    return;
  end if;
  return query
    select b.starts, b.ends, s.location_id
      from public.work_schedules w
      join public.work_schedule_shifts s on s.schedule_id = w.id
      join public.work_schedule_breaks b on b.shift_id = s.id
     where w.employee_id = p_employee and p_date >= w.valid_from and (w.valid_to is null or p_date <= w.valid_to)
       and s.weekday = extract(isodow from p_date)::int
     order by b.starts;
end $$;

-- Does the plan cover this appointment? NULL = yes, else EMPLOYEE_NO_SHIFT / EMPLOYEE_BREAK.
create function private.plan_issue(p_employee uuid, p_location uuid, p_starts timestamptz, p_ends timestamptz)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz   text := coalesce(private.location_tz(p_location), 'Europe/Berlin');
  v_date date := (p_starts at time zone v_tz)::date;
  v_from int  := private.tmin((p_starts at time zone v_tz)::time);
  v_to   int  := private.tmin((p_ends at time zone v_tz)::time);
begin
  if v_to <= v_from then v_to := 1440; end if;
  if not exists (select 1 from private.employee_shifts(p_employee, v_date) sh
                  where sh.location_id = p_location
                    and v_from >= private.tmin(sh.starts) and v_to <= private.tmin(sh.ends)) then
    return 'EMPLOYEE_NO_SHIFT';
  end if;
  if exists (select 1 from private.employee_breaks(p_employee, v_date) b
              where v_from < private.tmin(b.ends) and v_to > private.tmin(b.starts)) then
    return 'EMPLOYEE_BREAK';
  end if;
  return null;
end $$;

-- Future confirmed appointments of an employee that the current plan no longer covers.
create function private.plan_conflicts(p_employee uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'starts_at', a.starts_at, 'ends_at', a.ends_at,
                                               'code', c.code, 'message', private.issue_message(c.code))
                            order by a.starts_at), '[]'::jsonb)
    from public.appointments a
    cross join lateral (select private.plan_issue(a.employee_id, a.location_id, a.starts_at, a.ends_at) as code) c
   where a.employee_id = p_employee and a.status = 'confirmed' and a.starts_at >= now() and c.code is not null
$$;

-- Explicit resolution: without 'termine_beibehalten' a conflicting change is rolled back and
-- the conflicts are returned (error DETAIL, JSON). Keeping them is a logged decision.
create function private.resolve_plan_conflicts(p_employee uuid, p_resolution text, p_context text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v jsonb := private.plan_conflicts(p_employee);
begin
  if jsonb_array_length(v) = 0 then return; end if;
  if p_resolution is distinct from 'termine_beibehalten' then
    raise exception 'KONFLIKT: % bestätigte Termine liegen außerhalb der Schicht oder in einer geplanten Pause.', jsonb_array_length(v)
      using errcode = 'P0001', detail = v::text;
  end if;
  insert into audit.access_log (actor_id, action, table_name, record_id, detail)
  values ((select auth.uid()), 'plan_conflict_kept', 'public.appointments', p_employee::text,
          jsonb_build_object('kontext', p_context, 'termine', v));
end $$;

create or replace function private.issue_message(p_code text)
returns text language sql immutable set search_path = '' as $$
  select case p_code
    when 'INVALID_TIME' then 'Ungültige Uhrzeit oder Dauer (muss am selben Tag enden).'
    when 'WALK_IN_ONLY' then 'An diesem Tag werden für diesen Bereich keine Termine vergeben (nur ohne Termin).'
    when 'WALK_IN_NOT_TODAY' then 'Laufkundschaft kann nur für heute erfasst werden.'
    when 'IN_THE_PAST' then 'Der Zeitpunkt liegt in der Vergangenheit.'
    when 'SALON_CLOSED' then 'Der Salon ist zu dieser Zeit geschlossen.'
    when 'EMPLOYEE_INACTIVE' then 'Der Mitarbeiter ist nicht aktiv.'
    when 'EMPLOYEE_OTHER_LOCATION' then 'Der Mitarbeiter ist diesem Standort nicht zugeordnet.'
    when 'EMPLOYEE_NOT_QUALIFIED' then 'Der Mitarbeiter führt mindestens eine der Leistungen nicht aus.'
    when 'EMPLOYEE_NO_SHIFT' then 'Der Termin liegt außerhalb der Schicht des Mitarbeiters.'
    when 'EMPLOYEE_BREAK' then 'Der Termin fällt in eine geplante Pause des Mitarbeiters.'
    when 'EMPLOYEE_ABSENT' then 'Der Mitarbeiter ist an diesem Tag abwesend.'
    when 'OVERLAP' then 'Der Mitarbeiter hat zu dieser Zeit bereits einen bestätigten Termin.'
    when 'NO_DURATION' then 'Für die Bestätigung wird eine Dauer benötigt.'
    when 'NO_EMPLOYEE' then 'Für die Bestätigung wird ein Mitarbeiter benötigt.'
    else p_code end
$$;

create or replace function private.appointment_issues(p_location uuid, p_audience public.audience, p_employee uuid,
                                           p_starts timestamptz, p_ends timestamptz, p_services text[],
                                           p_source public.appointment_source, p_ignore uuid default null)
returns text[] language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz     text := coalesce(private.location_tz(p_location), 'Europe/Berlin');
  v_date   date := (p_starts at time zone v_tz)::date;
  v_from   int  := (extract(hour from (p_starts at time zone v_tz)) * 60 + extract(minute from (p_starts at time zone v_tz)))::int;
  v_to     int;
  v_out    text[] := '{}';
  v_plan   text;
begin
  if p_ends <= p_starts or (p_ends at time zone v_tz)::date <> v_date then return array['INVALID_TIME']; end if;
  v_to := (extract(hour from (p_ends at time zone v_tz)) * 60 + extract(minute from (p_ends at time zone v_tz)))::int;

  if private.is_walk_in_only(p_location, p_audience, v_date) and p_source <> 'walk_in' then v_out := array_append(v_out, 'WALK_IN_ONLY'::text); end if;
  if p_source = 'walk_in' and v_date <> private.salon_today() then v_out := array_append(v_out, 'WALK_IN_NOT_TODAY'::text); end if;
  if p_source <> 'walk_in' and p_starts < now() then v_out := array_append(v_out, 'IN_THE_PAST'::text); end if;

  if not exists (select 1 from private.opening_intervals(p_location, v_date) i
                  where v_from >= (extract(hour from i.opens) * 60 + extract(minute from i.opens))::int
                    and v_to <= (extract(hour from i.closes) * 60 + extract(minute from i.closes))::int) then
    v_out := array_append(v_out, 'SALON_CLOSED'::text);
  end if;

  if p_employee is not null then
    if not exists (select 1 from public.employees e where e.id = p_employee and e.is_active and e.employment_status = 'active') then
      v_out := array_append(v_out, 'EMPLOYEE_INACTIVE'::text);
    end if;
    if not exists (select 1 from public.employee_locations l where l.employee_id = p_employee and l.location_id = p_location) then
      v_out := array_append(v_out, 'EMPLOYEE_OTHER_LOCATION'::text);
    end if;
    if exists (select 1 from unnest(p_services) s(id)
                where not exists (select 1 from public.employee_services es where es.employee_id = p_employee and es.service_id = s.id)) then
      v_out := array_append(v_out, 'EMPLOYEE_NOT_QUALIFIED'::text);
    end if;
    v_plan := private.plan_issue(p_employee, p_location, p_starts, p_ends);   -- shift + planned breaks
    if v_plan is not null then v_out := array_append(v_out, v_plan); end if;
    if exists (select 1 from public.leave_requests r where r.employee_id = p_employee and r.status = 'genehmigt'
                and v_date between r.starts_on and r.ends_on) then
      v_out := array_append(v_out, 'EMPLOYEE_ABSENT'::text);
    end if;
    if exists (select 1 from public.appointments a where a.employee_id = p_employee and a.status = 'confirmed'
                and a.id is distinct from p_ignore and a.slot && tstzrange(p_starts, p_ends, '[)')) then
      v_out := array_append(v_out, 'OVERLAP'::text);
    end if;
  end if;
  return v_out;
end $$;

-- Weekly schedule with planned breaks. p_shifts items:
--   {"weekday":2,"starts":"09:00","ends":"18:00","break_minutes":30,"location_id":null,
--    "breaks":[{"starts":"12:30","ends":"13:00"}]}
-- With breaks, break_minutes is their sum (planned value, never an attendance deduction).
drop function public.set_work_schedule(uuid, date, jsonb, text);
create function public.set_work_schedule(p_employee uuid, p_valid_from date, p_shifts jsonb, p_note text default null,
                                         p_resolution text default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_current public.work_schedules;
  v_id      uuid;
  v_shift   uuid;
  v_breaks  jsonb;
  s         jsonb;
  b         jsonb;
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
    v_breaks := coalesce(s -> 'breaks', '[]'::jsonb);
    if jsonb_typeof(v_breaks) <> 'array' or jsonb_array_length(v_breaks) > 6 then raise exception 'Ungültige Pausen.' using errcode = '22023'; end if;
    insert into public.work_schedule_shifts (schedule_id, weekday, starts, ends, break_minutes, location_id)
    values (v_id, (s ->> 'weekday')::smallint, (s ->> 'starts')::time, (s ->> 'ends')::time,
            case when jsonb_array_length(v_breaks) > 0
                 then (select sum(private.tmin((x ->> 'ends')::time) - private.tmin((x ->> 'starts')::time))::int from jsonb_array_elements(v_breaks) x)
                 else coalesce((s ->> 'break_minutes')::int, 0) end,
            coalesce(nullif(s ->> 'location_id', '')::uuid, private.default_location_id()))
    returning id into v_shift;
    for b in select * from jsonb_array_elements(v_breaks) loop
      insert into public.work_schedule_breaks (shift_id, starts, ends) values (v_shift, (b ->> 'starts')::time, (b ->> 'ends')::time);
    end loop;
  end loop;

  perform private.resolve_plan_conflicts(p_employee, p_resolution, 'dienstplan');
  return v_id;
exception when exclusion_violation then
  raise exception 'UEBERSCHNEIDUNG: Schichten oder Pausen dürfen sich nicht überschneiden.' using errcode = 'P0001';
end $$;

-- Date exception (day off or different shifts with planned breaks), same conflict rule.
create function public.set_schedule_exception(p_employee uuid, p_date date, p_is_day_off boolean, p_shifts jsonb default '[]'::jsonb,
                                              p_note text default null, p_resolution text default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id     uuid;
  v_shift  uuid;
  v_breaks jsonb;
  v_shifts jsonb := coalesce(p_shifts, '[]'::jsonb);
  s        jsonb;
  b        jsonb;
begin
  if not private.has_permission('employees.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if jsonb_typeof(v_shifts) <> 'array' or jsonb_array_length(v_shifts) > 6 then raise exception 'Ungültige Schichten.' using errcode = '22023'; end if;
  if not exists (select 1 from public.employees where id = p_employee) then raise exception 'Mitarbeiter nicht gefunden.' using errcode = '22023'; end if;
  if p_is_day_off and jsonb_array_length(v_shifts) > 0 then raise exception 'Ein freier Tag kann keine Schichten enthalten.' using errcode = '22023'; end if;
  if not p_is_day_off and jsonb_array_length(v_shifts) = 0 then raise exception 'Bitte mindestens eine Schicht angeben.' using errcode = '22023'; end if;
  if exists (select 1 from public.schedule_exceptions where employee_id = p_employee and date = p_date) then
    raise exception 'VORHANDEN: Für diesen Tag gibt es bereits eine Ausnahme.' using errcode = 'P0001';
  end if;
  insert into public.schedule_exceptions (employee_id, date, is_day_off, note, created_by)
  values (p_employee, p_date, p_is_day_off, nullif(trim(p_note), ''), (select auth.uid()))
  returning id into v_id;
  for s in select * from jsonb_array_elements(v_shifts) loop
    v_breaks := coalesce(s -> 'breaks', '[]'::jsonb);
    if jsonb_typeof(v_breaks) <> 'array' or jsonb_array_length(v_breaks) > 6 then raise exception 'Ungültige Pausen.' using errcode = '22023'; end if;
    insert into public.schedule_exception_shifts (exception_id, starts, ends, break_minutes, location_id)
    values (v_id, (s ->> 'starts')::time, (s ->> 'ends')::time,
            case when jsonb_array_length(v_breaks) > 0
                 then (select sum(private.tmin((x ->> 'ends')::time) - private.tmin((x ->> 'starts')::time))::int from jsonb_array_elements(v_breaks) x)
                 else coalesce((s ->> 'break_minutes')::int, 0) end,
            coalesce(nullif(s ->> 'location_id', '')::uuid, private.default_location_id()))
    returning id into v_shift;
    for b in select * from jsonb_array_elements(v_breaks) loop
      insert into public.schedule_exception_breaks (exception_shift_id, starts, ends) values (v_shift, (b ->> 'starts')::time, (b ->> 'ends')::time);
    end loop;
  end loop;
  perform private.resolve_plan_conflicts(p_employee, p_resolution, 'ausnahme');
  return v_id;
exception when exclusion_violation then
  raise exception 'UEBERSCHNEIDUNG: Schichten oder Pausen dürfen sich nicht überschneiden.' using errcode = 'P0001';
end $$;

create function public.delete_schedule_exception(p_id uuid, p_resolution text default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_emp uuid;
begin
  if not private.has_permission('employees.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  delete from public.schedule_exceptions where id = p_id returning employee_id into v_emp;
  if v_emp is null then raise exception 'Ausnahme nicht gefunden.' using errcode = '22023'; end if;
  perform private.resolve_plan_conflicts(v_emp, p_resolution, 'ausnahme_geloescht');
end $$;

create function public.employee_planned_breaks(p_employee uuid, p_from date, p_to date)
returns table (day date, starts time, ends time, location_id uuid)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  d date;
begin
  if not private.can_see_employee(p_employee) then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if p_to < p_from or p_to - p_from > 92 then raise exception 'Zeitraum ungültig (max. 93 Tage).' using errcode = '22023'; end if;
  for d in select generate_series(p_from, p_to, interval '1 day')::date loop
    return query select d, b.starts, b.ends, b.location_id from private.employee_breaks(p_employee, d) b;
  end loop;
end $$;

-- read access like the shifts; written only through the RPCs above
alter table public.work_schedule_breaks enable row level security;
alter table public.schedule_exception_breaks enable row level security;
create policy work_schedule_breaks_read on public.work_schedule_breaks for select to authenticated
  using (exists (select 1 from public.work_schedule_shifts s join public.work_schedules w on w.id = s.schedule_id
                  where s.id = shift_id
                    and (w.employee_id = (select private.current_employee_id()) or (select private.has_permission('employees.view')))));
create policy schedule_exception_breaks_read on public.schedule_exception_breaks for select to authenticated
  using (exists (select 1 from public.schedule_exception_shifts s join public.schedule_exceptions x on x.id = s.exception_id
                  where s.id = exception_shift_id
                    and (x.employee_id = (select private.current_employee_id()) or (select private.has_permission('employees.view')))));
grant select on public.work_schedule_breaks, public.schedule_exception_breaks to authenticated;


-- -------------------------------------------------------------------------------------
-- 6. Services: create/edit a service with all its prices in one transaction
-- -------------------------------------------------------------------------------------
create function private.slugify(p text)
returns text language sql immutable set search_path = '' as $$
  select trim(both '-' from regexp_replace(
           replace(replace(replace(replace(lower(coalesce(p, '')), 'ä', 'ae'), 'ö', 'oe'), 'ü', 'ue'), 'ß', 'ss'),
           '[^a-z0-9]+', '-', 'g'))
$$;

-- p: {id?, name, description, sort_order, status, is_visible, is_bookable, reason,
--     prices: [{audience, location_id, price_cents, price_is_from, kurz, mittel, lang, duration_min}]}
-- New services start hidden (publication is a separate, explicit step). Every price change
-- writes a price-history version; appointments keep their own price snapshots.
create function public.save_service(p jsonb)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id   text := nullif(trim(p ->> 'id'), '');
  v_base text;
  v_n    int := 1;
  v_keep uuid[] := '{}';
  v_pid  uuid;
  v_aud  public.audience;
  v_loc  uuid;
  r      jsonb;
begin
  if not (private.has_permission('website.manage') and private.mfa_ok()) then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if length(trim(coalesce(p ->> 'name', ''))) < 2 then raise exception 'Bitte einen Namen angeben.' using errcode = '22023'; end if;
  if p ? 'prices' and (jsonb_typeof(p -> 'prices') <> 'array' or jsonb_array_length(p -> 'prices') > 30) then
    raise exception 'Ungültige Preise.' using errcode = '22023';
  end if;
  perform set_config('app.audit_reason', left(coalesce(p ->> 'reason', ''), 300), true);

  if v_id is null then
    v_base := left(private.slugify(p ->> 'name'), 70);
    if v_base = '' then v_base := 'leistung'; end if;
    v_id := v_base;
    while exists (select 1 from public.services where id = v_id) loop
      v_n := v_n + 1; v_id := v_base || '-' || v_n;
    end loop;
    insert into public.services (id, name, description, source, sort_order, status, is_visible, is_bookable)
    values (v_id, trim(p ->> 'name'), nullif(trim(p ->> 'description'), ''), 'salon',
            coalesce((p ->> 'sort_order')::int, (select coalesce(max(sort_order), 0) + 1 from public.services)),
            coalesce((p ->> 'status')::public.service_status, 'active'),
            coalesce((p ->> 'is_visible')::boolean, false), coalesce((p ->> 'is_bookable')::boolean, true));
  else
    update public.services
       set name = trim(p ->> 'name'), description = nullif(trim(p ->> 'description'), ''),
           sort_order = coalesce((p ->> 'sort_order')::int, sort_order),
           status = coalesce((p ->> 'status')::public.service_status, status),
           is_visible = coalesce((p ->> 'is_visible')::boolean, is_visible),
           is_bookable = coalesce((p ->> 'is_bookable')::boolean, is_bookable)
     where id = v_id;
    if not found then raise exception 'Leistung nicht gefunden.' using errcode = '22023'; end if;
  end if;

  if p ? 'prices' then
    for r in select * from jsonb_array_elements(p -> 'prices') loop
      v_aud := (r ->> 'audience')::public.audience;
      v_loc := nullif(r ->> 'location_id', '')::uuid;
      v_pid := null;
      select sp.id into v_pid from public.service_prices sp
       where sp.service_id = v_id and sp.audience = v_aud and sp.location_id is not distinct from v_loc;
      if v_pid is not null then
        update public.service_prices
           set price_cents = (r ->> 'price_cents')::int, price_is_from = coalesce((r ->> 'price_is_from')::boolean, false),
               price_kurz_cents = (r ->> 'kurz')::int, price_mittel_cents = (r ->> 'mittel')::int, price_lang_cents = (r ->> 'lang')::int,
               duration_min = (r ->> 'duration_min')::int
         where id = v_pid;
      else
        insert into public.service_prices (service_id, audience, location_id, price_cents, price_is_from,
                                           price_kurz_cents, price_mittel_cents, price_lang_cents, duration_min)
        values (v_id, v_aud, v_loc, (r ->> 'price_cents')::int, coalesce((r ->> 'price_is_from')::boolean, false),
                (r ->> 'kurz')::int, (r ->> 'mittel')::int, (r ->> 'lang')::int, (r ->> 'duration_min')::int)
        returning id into v_pid;
      end if;
      v_keep := array_append(v_keep, v_pid);
    end loop;
    delete from public.service_prices where service_id = v_id and not (id = any (v_keep));
  end if;
  return v_id;
exception when unique_violation then
  raise exception 'DOPPELT: Eine Leistung mit diesem Namen oder Preis existiert bereits.' using errcode = 'P0001';
end $$;


-- -------------------------------------------------------------------------------------
-- 7. Employees: internal photo, document access log, retention, deletion, team consent
-- -------------------------------------------------------------------------------------
alter table public.employees
  add column photo_path text check (photo_path is null or photo_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.webp$');
grant update (photo_path) on public.employees to authenticated;

alter table public.employee_documents
  add column retain_until date;
grant update (retain_until) on public.employee_documents to authenticated;

-- Download: permission check + access log, then the server creates a short signed URL with
-- the user's own session (storage policies check again).
create function public.document_access(p_id uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v public.employee_documents;
begin
  select * into v from public.employee_documents where id = p_id;
  if not found then raise exception 'Dokument nicht gefunden.' using errcode = '22023'; end if;
  if not ((private.has_permission('employees.manage') and private.mfa_ok())
          or (v.employee_id = private.current_employee_id() and v.shared_with_employee and v.archived_at is null)) then
    raise exception 'Keine Berechtigung.' using errcode = '42501';
  end if;
  insert into audit.access_log (actor_id, action, table_name, record_id, detail)
  values ((select auth.uid()), 'document_download', 'public.employee_documents', p_id::text,
          jsonb_build_object('mitarbeiter', v.employee_id, 'titel', v.title));
  return v.storage_path;
end $$;

create function public.document_access_log(p_employee uuid)
returns table (occurred_at timestamptz, actor text, action text, title text, detail jsonb)
language sql stable security definer set search_path = '' as $$
  select l.occurred_at,
         coalesce((select e.first_name || ' ' || e.last_name from public.profiles ap join public.employees e on e.id = ap.employee_id
                    where ap.id = l.actor_id), 'Konto'),
         l.action, l.detail ->> 'titel', l.detail - 'mitarbeiter' - 'titel'
    from audit.access_log l
   where private.has_permission('employees.manage') and private.mfa_ok()
     and l.table_name = 'public.employee_documents' and l.detail ->> 'mitarbeiter' = p_employee::text
   order by l.id desc
   limit 200
$$;

-- Final deletion: only archived documents, never before retain_until, always with reason.
-- Returns the storage path; the server removes the file with the user's session.
create function public.delete_employee_document(p_id uuid, p_reason text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v public.employee_documents;
begin
  if not (private.has_permission('employees.manage') and private.mfa_ok()) then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'BEGRUENDUNG: Bitte eine Begründung (mind. 5 Zeichen) angeben.' using errcode = '22023'; end if;
  select * into v from public.employee_documents where id = p_id for update;
  if not found then raise exception 'Dokument nicht gefunden.' using errcode = '22023'; end if;
  if v.archived_at is null then raise exception 'ARCHIV: Bitte das Dokument zuerst archivieren.' using errcode = 'P0001'; end if;
  if v.retain_until is not null and v.retain_until > private.salon_today() then
    raise exception 'AUFBEWAHRUNG: Das Dokument ist bis % aufzubewahren.', to_char(v.retain_until, 'DD.MM.YYYY') using errcode = 'P0001';
  end if;
  insert into audit.access_log (actor_id, action, table_name, record_id, detail)
  values ((select auth.uid()), 'document_deleted', 'public.employee_documents', p_id::text,
          jsonb_build_object('mitarbeiter', v.employee_id, 'titel', v.title, 'grund', left(trim(p_reason), 300)));
  perform set_config('app.audit_reason', left(trim(p_reason), 300), true);
  delete from public.employee_documents where id = p_id;
  return v.storage_path;
end $$;

-- Team profiles: consent is recorded with who/when; withdrawing it unpublishes immediately.
alter table public.employee_public_profiles
  add column consent_note         text check (consent_note is null or length(consent_note) <= 300),
  add column consent_recorded_by  uuid references auth.users (id) on delete set null,
  add column consent_withdrawn_at timestamptz,
  add constraint public_profile_consent_not_future check (consent_at is null or consent_at <= now() + interval '1 day');
grant insert (consent_note), update (consent_note) on public.employee_public_profiles to authenticated;

create function private.guard_public_profile()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.consent_at is null and tg_op = 'UPDATE' and old.consent_at is not null then
    -- withdrawal: unpublish immediately (publishing without consent stays an error: constraint)
    new.is_visible := false;
    new.consent_withdrawn_at := now();
  elsif new.consent_at is not null and (tg_op = 'INSERT' or new.consent_at is distinct from old.consent_at) then
    new.consent_recorded_by := (select auth.uid());
    new.consent_withdrawn_at := null;
  end if;
  return new;
end $$;
create trigger public_profile_guard before insert or update on public.employee_public_profiles
  for each row execute function private.guard_public_profile();


-- -------------------------------------------------------------------------------------
-- 8. Reports (on demand, aggregated; estimated values are never revenue)
-- -------------------------------------------------------------------------------------
create function private.emp_name(p uuid)
returns text language sql stable security definer set search_path = '' as $$
  select e.first_name || ' ' || e.last_name from public.employees e where e.id = p
$$;

create function public.admin_report(p_kind text, p_from date, p_to date, p_location uuid default null, p_employee uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz   text := 'Europe/Berlin';
  v_from timestamptz;
  v_to   timestamptz;
  v      jsonb;
begin
  if not private.has_permission('reports.view') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'ZEITRAUM: Bitte einen Zeitraum von höchstens 12 Monaten wählen.' using errcode = '22023';
  end if;
  v_from := private.local_to_utc(p_from, '00:00'::time, v_tz);
  v_to   := private.local_to_utc(p_to + 1, '00:00'::time, v_tz);

  if p_kind in ('termine', 'leistungen', 'mitarbeiter', 'standorte') then
    with a as (
      select x.* from public.appointments x
       where coalesce(x.starts_at, x.created_at) >= v_from and coalesce(x.starts_at, x.created_at) < v_to
         and (p_location is null or x.location_id = p_location) and (p_employee is null or x.employee_id = p_employee)),
    s as (select sv.*, a.status, a.employee_id, a.location_id from public.appointment_services sv join a on a.id = sv.appointment_id)
    select case p_kind
      when 'termine' then jsonb_build_object(
        'gesamt', (select count(*) from a),
        'status', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select status::text k, count(*) n from a group by 1) q),
        'quelle', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select source::text k, count(*) n from a group by 1) q),
        'tage', (select coalesce(jsonb_agg(jsonb_build_object('tag', d, 'anfragen', r, 'bestaetigt', c, 'abgeschlossen', f,
                                                           'storniert', x, 'nicht_erschienen', ns) order by d), '[]'::jsonb)
                   from (select (coalesce(starts_at, created_at) at time zone v_tz)::date d,
                                count(*) filter (where status = 'requested') r, count(*) filter (where status = 'confirmed') c,
                                count(*) filter (where status = 'completed') f, count(*) filter (where status in ('cancelled', 'rejected')) x,
                                count(*) filter (where status = 'no_show') ns
                           from a group by 1) q),
        'geschaetzter_wert_cents', (select coalesce(sum(price_cents), 0) from s where status = 'completed'))
      when 'leistungen' then jsonb_build_object('zeilen', (select coalesce(jsonb_agg(jsonb_build_object(
          'leistung', n, 'gebucht', t, 'abgeschlossen', f, 'geschaetzter_wert_cents', w) order by f desc, t desc), '[]'::jsonb)
          from (select max(service_name) n, count(*) filter (where status in ('confirmed', 'completed')) t,
                       count(*) filter (where status = 'completed') f,
                       coalesce(sum(price_cents) filter (where status = 'completed'), 0) w
                  from s group by service_id) q))
      when 'mitarbeiter' then jsonb_build_object('zeilen', (select coalesce(jsonb_agg(jsonb_build_object(
          'mitarbeiter', coalesce(private.emp_name(e), 'Nicht zugewiesen'), 'bestaetigt', c, 'abgeschlossen', f,
          'storniert', x, 'nicht_erschienen', ns, 'minuten', m, 'geschaetzter_wert_cents', w) order by f desc), '[]'::jsonb)
          from (select a.employee_id e, count(*) filter (where status = 'confirmed') c, count(*) filter (where status = 'completed') f,
                       count(*) filter (where status in ('cancelled', 'rejected')) x, count(*) filter (where status = 'no_show') ns,
                       coalesce(sum(extract(epoch from (ends_at - starts_at)) / 60) filter (where status = 'completed'), 0)::int m,
                       coalesce((select sum(s.price_cents) from s where s.employee_id is not distinct from a.employee_id and s.status = 'completed'), 0) w
                  from a group by a.employee_id) q))
      else jsonb_build_object('zeilen', (select coalesce(jsonb_agg(jsonb_build_object(
          'standort', l.name, 'gesamt', q.t, 'abgeschlossen', q.f, 'storniert', q.x, 'nicht_erschienen', q.ns) order by l.name), '[]'::jsonb)
          from (select location_id, count(*) t, count(*) filter (where status = 'completed') f,
                       count(*) filter (where status in ('cancelled', 'rejected')) x, count(*) filter (where status = 'no_show') ns
                  from a group by location_id) q join public.locations l on l.id = q.location_id))
      end into v;

  elsif p_kind = 'kunden' then
    if not private.has_permission('customers.view') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
    select jsonb_build_object(
      'neu', (select count(*) from public.customers c where c.created_at >= v_from and c.created_at < v_to
               and c.merged_into is null and c.anonymized_at is null),
      'mit_termin', (select count(distinct a.customer_id) from public.appointments a where a.status = 'completed'
                      and a.starts_at >= v_from and a.starts_at < v_to and (p_location is null or a.location_id = p_location)),
      'wiederkehrend', (select count(distinct a.customer_id) from public.appointments a where a.status = 'completed'
                         and a.starts_at >= v_from and a.starts_at < v_to and (p_location is null or a.location_id = p_location)
                         and exists (select 1 from public.appointments b where b.customer_id = a.customer_id and b.status = 'completed' and b.starts_at < v_from)),
      'gesamt_aktiv', (select count(*) from public.customers c where c.merged_into is null and c.anonymized_at is null),
      'quelle', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select source::text k, count(*) n from public.customers c
                  where c.created_at >= v_from and c.created_at < v_to and c.merged_into is null group by 1) q)) into v;

  elsif p_kind = 'arbeitszeit' then
    if not private.has_permission('attendance.view_all') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
    with se as (
      select s.id, s.employee_id,
             extract(epoch from (coalesce(s.corrected_ended_at, s.ended_at) - coalesce(s.corrected_started_at, s.started_at))) sec
        from public.attendance_sessions s
       where s.voided_at is null and coalesce(s.corrected_ended_at, s.ended_at) is not null
         and coalesce(s.corrected_started_at, s.started_at) >= v_from and coalesce(s.corrected_started_at, s.started_at) < v_to
         and (p_employee is null or s.employee_id = p_employee) and (p_location is null or s.location_id = p_location)),
    br as (
      select b.session_id, sum(extract(epoch from (coalesce(b.corrected_ended_at, b.ended_at) - coalesce(b.corrected_started_at, b.started_at)))) sec
        from public.attendance_breaks b join se on se.id = b.session_id
       where b.voided_at is null and coalesce(b.corrected_ended_at, b.ended_at) is not null group by b.session_id),
    emp as (
      select e.id from public.employees e
       where (p_employee is null or e.id = p_employee)
         and (exists (select 1 from se where se.employee_id = e.id)
              or exists (select 1 from public.attendance_corrections c where c.employee_id = e.id and c.work_date between p_from and p_to)
              or exists (select 1 from public.working_time_adjustments w where w.employee_id = e.id and w.month between date_trunc('month', p_from)::date and p_to)))
    select jsonb_build_object('zeilen', coalesce(jsonb_agg(jsonb_build_object(
      'mitarbeiter', private.emp_name(emp.id),
      'arbeitstage', (select count(distinct (coalesce(s2.corrected_started_at, s2.started_at) at time zone v_tz)::date)
                        from public.attendance_sessions s2 where s2.id in (select se.id from se where se.employee_id = emp.id)),
      'gearbeitet_sek', (select coalesce(sum(se.sec - coalesce(br.sec, 0)), 0)::bigint from se left join br on br.session_id = se.id where se.employee_id = emp.id),
      'pausen_sek', (select coalesce(sum(br.sec), 0)::bigint from se join br on br.session_id = se.id where se.employee_id = emp.id),
      'ueberstunden_freigegeben_sek', (select coalesce(sum(w.seconds), 0) from public.working_time_adjustments w
                                         where w.employee_id = emp.id and w.kind = 'ueberstunden_freigabe'
                                           and w.month between date_trunc('month', p_from)::date and p_to),
      'freizeitausgleich_sek', (select coalesce(-sum(w.seconds), 0) from public.working_time_adjustments w
                                  where w.employee_id = emp.id and w.kind = 'freizeitausgleich'
                                    and w.month between date_trunc('month', p_from)::date and p_to),
      'korrekturen', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select c.status k, count(*) n from public.attendance_corrections c
                        where c.employee_id = emp.id and c.work_date between p_from and p_to group by 1) q)
      ) order by private.emp_name(emp.id)), '[]'::jsonb)) into v
      from emp;

  elsif p_kind = 'abwesenheiten' then
    if not private.has_permission('leave.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
    select jsonb_build_object('zeilen', coalesce(jsonb_agg(jsonb_build_object(
      'mitarbeiter', e.first_name || ' ' || e.last_name,
      'abwesenheiten', (select coalesce(jsonb_agg(jsonb_build_object('art', t.label, 'status', r.status, 'antraege', r.n, 'tage', r.d)), '[]'::jsonb)
                          from (select absence_type, status::text status, count(*) n, sum(days) d from public.leave_requests lr
                                 where lr.employee_id = e.id and lr.starts_on <= p_to and lr.ends_on >= p_from group by 1, 2) r
                          join public.absence_types t on t.key = r.absence_type),
      'urlaubskonto', public.leave_balance(e.id, extract(year from p_to)::int)
      ) order by e.last_name, e.first_name), '[]'::jsonb)) into v
      from public.employees e
     where e.archived_at is null and (p_employee is null or e.id = p_employee)
       and (p_location is null or exists (select 1 from public.employee_locations l where l.employee_id = e.id and l.location_id = p_location));

  elsif p_kind = 'bewerbungen' then
    if not private.has_permission('applications.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
    with j as (select * from public.job_applications x where x.intake = 'vollstaendig' and x.received_at >= v_from and x.received_at < v_to)
    select jsonb_build_object(
      'gesamt', (select count(*) from j),
      'status', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select status::text k, count(*) n from j group by 1) q),
      'stellen', (select coalesce(jsonb_agg(jsonb_build_object('stelle', k, 'anzahl', n) order by n desc), '[]'::jsonb)
                    from (select coalesce(vacancy_title, 'Initiativbewerbung') k, count(*) n from j group by 1) q),
      'eingestellt', (select count(*) from j where converted_at is not null)) into v;

  elsif p_kind = 'lohn' then
    if not private.has_permission('payroll.view') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
    with r as (select * from public.payroll_records x where x.superseded_at is null
                 and x.month between date_trunc('month', p_from)::date and p_to and (p_employee is null or x.employee_id = p_employee))
    select jsonb_build_object(
      'status', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select status::text k, count(*) n from r group by 1) q),
      'pruefung_erforderlich', (select count(*) from r where review_required),
      'vorlaeufiges_brutto_cents', (select coalesce(sum(preliminary_gross_cents), 0) from r),
      'zeilen', (select coalesce(jsonb_agg(jsonb_build_object('mitarbeiter', private.emp_name(employee_id), 'monat', month, 'version', version,
                                                           'status', status, 'bezahlte_stunden_sek', payable_sec,
                                                           'vorlaeufiges_brutto_cents', preliminary_gross_cents) order by month, private.emp_name(employee_id)), '[]'::jsonb)
                   from r)) into v;
  else
    raise exception 'Unbekannter Bericht.' using errcode = '22023';
  end if;

  return jsonb_build_object('art', p_kind, 'von', p_from, 'bis', p_to, 'standort', p_location, 'mitarbeiter', p_employee, 'daten', v);
end $$;

create function public.log_report_export(p_kind text, p_format text, p_from date, p_to date)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if not private.has_permission('reports.view') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if p_format not in ('csv', 'xlsx', 'pdf') then raise exception 'Ungültiges Format.' using errcode = '22023'; end if;
  insert into audit.access_log (actor_id, action, table_name, record_id, detail)
  values ((select auth.uid()), 'report_export', 'reports', left(p_kind, 40),
          jsonb_build_object('format', p_format, 'von', p_from, 'bis', p_to));
end $$;


-- -------------------------------------------------------------------------------------
-- 9. Compensation history for employees (released versions incl. corrected ones)
-- -------------------------------------------------------------------------------------
create function public.my_payroll_history()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'month', r.month, 'version', r.version, 'superseded', r.superseded_at is not null,
      'superseded_at', r.superseded_at, 'released_at', r.released_at, 'pay_type', r.pay_type,
      'worked_sec', r.worked_sec, 'credited_sec', r.credited_sec, 'payable_sec', r.payable_sec,
      'overtime_paid_sec', r.overtime_paid_sec, 'base_cents', r.base_cents, 'overtime_cents', r.overtime_cents,
      'gross_items_cents', r.gross_items_cents, 'preliminary_gross_cents', r.preliminary_gross_cents,
      'advances_cents', r.advances_cents, 'deductions_cents', r.deductions_cents)
      order by r.month desc, r.version desc), '[]'::jsonb)
    from public.payroll_records r
   where r.employee_id = private.current_employee_id() and private.has_permission('payroll.view_own')
     and r.released_at is not null
$$;


-- -------------------------------------------------------------------------------------
-- 10. Website CMS: structured documents (draft / published / versions) + public media
--     Content is JSON validated by the app's Zod schemas (no HTML, no scripts). Only the
--     published document is readable by anon.
-- -------------------------------------------------------------------------------------
create table public.site_content (
  key                text primary key check (key ~ '^(page:[a-z0-9-]{0,40}|site:settings|gallery)$'),
  draft              jsonb check (draft is null or (jsonb_typeof(draft) in ('object', 'array') and pg_column_size(draft) < 300000)),
  draft_updated_at   timestamptz,
  draft_updated_by   uuid references auth.users (id) on delete set null,
  published          jsonb check (published is null or (jsonb_typeof(published) in ('object', 'array') and pg_column_size(published) < 300000)),
  published_version  int,
  published_at       timestamptz,
  published_by       uuid references auth.users (id) on delete set null
);

create table public.site_content_versions (
  id               bigint generated always as identity primary key,
  key              text not null references public.site_content (key) on delete restrict,
  version          int not null check (version > 0),
  content          jsonb not null,
  legal_confirmed  boolean not null default false,
  note             text check (note is null or length(note) <= 300),
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  unique (key, version)
);
create trigger site_content_versions_immutable before update or delete on public.site_content_versions
  for each row execute function audit.prevent_mutation();
create trigger audit_site_content after insert or update or delete on public.site_content
  for each row execute function audit.capture('draft', 'published');

create function private.require_website()
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not (private.has_permission('website.manage') and private.mfa_ok()) then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
end $$;

create function public.save_content_draft(p_key text, p_content jsonb)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.require_website();
  insert into public.site_content (key, draft, draft_updated_at, draft_updated_by)
  values (p_key, p_content, now(), (select auth.uid()))
  on conflict (key) do update set draft = excluded.draft, draft_updated_at = excluded.draft_updated_at, draft_updated_by = excluded.draft_updated_by;
end $$;

create function public.discard_content_draft(p_key text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.require_website();
  update public.site_content set draft = null, draft_updated_at = now(), draft_updated_by = (select auth.uid()) where key = p_key;
end $$;

-- Legal pages (Impressum, Datenschutz) are published only with the explicit confirmation
-- that the text was legally reviewed.
create function public.publish_content(p_key text, p_note text default null, p_legal_confirmed boolean default false)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare
  v   public.site_content;
  v_n int;
begin
  perform private.require_website();
  select * into v from public.site_content where key = p_key for update;
  if not found or v.draft is null then raise exception 'KEIN_ENTWURF: Es gibt keinen Entwurf zum Veröffentlichen.' using errcode = 'P0001'; end if;
  if p_key in ('page:impressum', 'page:datenschutz') and not coalesce(p_legal_confirmed, false) then
    raise exception 'RECHTSTEXT: Rechtstexte werden nur nach bestätigter rechtlicher Prüfung veröffentlicht.' using errcode = 'P0001';
  end if;
  v_n := coalesce((select max(version) from public.site_content_versions where key = p_key), 0) + 1;
  insert into public.site_content_versions (key, version, content, legal_confirmed, note, created_by)
  values (p_key, v_n, v.draft, coalesce(p_legal_confirmed, false), nullif(trim(p_note), ''), (select auth.uid()));
  update public.site_content
     set published = v.draft, published_version = v_n, published_at = now(), published_by = (select auth.uid()),
         draft = null, draft_updated_at = now(), draft_updated_by = (select auth.uid())
   where key = p_key;
  return v_n;
end $$;

-- Rollback: a former version becomes the draft (preview, then publish as a new version).
create function public.restore_content_version(p_key text, p_version int)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_c jsonb;
begin
  perform private.require_website();
  select content into v_c from public.site_content_versions where key = p_key and version = p_version;
  if v_c is null then raise exception 'Version nicht gefunden.' using errcode = '22023'; end if;
  update public.site_content set draft = v_c, draft_updated_at = now(), draft_updated_by = (select auth.uid()) where key = p_key;
end $$;

-- Public website media (public bucket; private HR/recruitment buckets stay separate)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('website-media', 'website-media', true, 3145728, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do nothing;

create table public.media_assets (
  id              text primary key check (id ~ '^[a-z0-9][a-z0-9-]*$' and length(id) <= 80),
  storage_path    text not null unique check (storage_path ~ '^[a-z0-9-]+/[a-z0-9-]+\.(webp|jpg|png)$'),
  alt             text not null check (length(trim(alt)) between 3 and 200),
  width           int check (width between 1 and 10000),
  height          int check (height between 1 and 10000),
  size_bytes      int not null check (size_bytes between 1 and 3145728),
  mime_type       text not null check (mime_type in ('image/webp', 'image/jpeg', 'image/png')),
  position        text check (position is null or position ~ '^[0-9]{1,3}% [0-9]{1,3}%$'),
  sort_order      int not null default 0,
  created_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  updated_by      uuid references auth.users (id) on delete set null
);
create trigger media_assets_created before insert on public.media_assets for each row execute function private.set_created_by();
create trigger media_assets_updated before update on public.media_assets for each row execute function private.set_updated_by();
create trigger audit_media_assets after insert or update or delete on public.media_assets for each row execute function audit.capture();

-- Where is an asset used? (CMS documents, category images, team profiles)
create function private.media_usage(p_id text)
returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(u order by u), '{}') from (
    select distinct 'Inhalt ' || c.key as u from public.site_content c
     where position(('"' || p_id || '"') in coalesce(c.published::text, '') || coalesce(c.draft::text, '')) > 0
    union select 'Bereich ' || sc.label from public.service_categories sc where p_id in (sc.hero_image_id, sc.detail_image_id)
    union select 'Teamprofil ' || pp.display_name from public.employee_public_profiles pp where pp.photo_media_id = p_id
  ) x
$$;

create function public.media_overview()
returns table (id text, storage_path text, alt text, width int, height int, size_bytes int, mime_type text,
               focal text, sort_order int, created_at timestamptz, usage text[])
language sql stable security definer set search_path = '' as $$
  select m.id, m.storage_path, m.alt, m.width, m.height, m.size_bytes, m.mime_type, m.position, m.sort_order, m.created_at,
         private.media_usage(m.id)
    from public.media_assets m
   where private.has_permission('website.manage') and private.mfa_ok()
   order by m.sort_order, m.created_at desc
$$;

-- Safe replacement: same id (references stay valid), new file; returns the old path.
create function public.replace_media_file(p_id text, p_path text, p_width int, p_height int, p_size int, p_mime text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old text;
begin
  perform private.require_website();
  select storage_path into v_old from public.media_assets where id = p_id for update;
  if v_old is null then raise exception 'Bild nicht gefunden.' using errcode = '22023'; end if;
  update public.media_assets set storage_path = p_path, width = p_width, height = p_height, size_bytes = p_size, mime_type = p_mime where id = p_id;
  return v_old;
end $$;

-- Deleting an asset that is still referenced is refused. Returns the path to remove.
create function public.delete_media(p_id text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_path  text;
  v_usage text[];
begin
  perform private.require_website();
  v_usage := private.media_usage(p_id);
  if cardinality(v_usage) > 0 then
    raise exception 'IN_VERWENDUNG: Das Bild wird noch verwendet (%).', array_to_string(v_usage, ', ') using errcode = 'P0001';
  end if;
  delete from public.media_assets where id = p_id returning storage_path into v_path;
  if v_path is null then raise exception 'Bild nicht gefunden.' using errcode = '22023'; end if;
  return v_path;
end $$;

-- Storage overview (bytes per bucket) against the free-plan quota.
create function public.storage_usage()
returns table (bucket text, files bigint, bytes bigint)
language sql stable security definer set search_path = '' as $$
  select o.bucket_id, count(*), coalesce(sum((o.metadata ->> 'size')::bigint), 0)
    from storage.objects o
   where (private.has_permission('website.manage') or private.has_permission('settings.manage')) and private.mfa_ok()
   group by o.bucket_id
   order by 1
$$;

create policy website_media_write on storage.objects for insert to authenticated
  with check (bucket_id = 'website-media' and (select private.has_permission('website.manage')) and (select private.mfa_ok()));
create policy website_media_update on storage.objects for update to authenticated
  using (bucket_id = 'website-media' and (select private.has_permission('website.manage')) and (select private.mfa_ok()))
  with check (bucket_id = 'website-media' and (select private.has_permission('website.manage')) and (select private.mfa_ok()));
create policy website_media_delete on storage.objects for delete to authenticated
  using (bucket_id = 'website-media' and (select private.has_permission('website.manage')) and (select private.mfa_ok()));
create policy website_media_select on storage.objects for select to authenticated
  using (bucket_id = 'website-media' and (select private.has_permission('website.manage')));


-- -------------------------------------------------------------------------------------
-- 11. RLS + grants for the new tables
-- -------------------------------------------------------------------------------------
alter table public.retention_settings       enable row level security;
alter table public.privacy_notice_versions  enable row level security;
alter table public.site_content             enable row level security;
alter table public.site_content_versions    enable row level security;
alter table public.media_assets             enable row level security;

create policy retention_settings_read on public.retention_settings for select to authenticated
  using ((select private.has_permission('settings.manage')));
create policy retention_settings_update on public.retention_settings for update to authenticated
  using ((select private.has_permission('settings.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));

create policy privacy_notice_versions_read on public.privacy_notice_versions for select to authenticated
  using ((select private.has_permission('settings.manage')));
create policy privacy_notice_versions_insert on public.privacy_notice_versions for insert to authenticated
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));
create policy privacy_notice_versions_update on public.privacy_notice_versions for update to authenticated
  using ((select private.has_permission('settings.manage')) and (select private.mfa_ok()) and activated_at is null)
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));

create policy site_content_public on public.site_content for select to anon using (published is not null);
create policy site_content_read on public.site_content for select to authenticated
  using ((select private.has_permission('website.manage')));
create policy site_content_versions_read on public.site_content_versions for select to authenticated
  using ((select private.has_permission('website.manage')));

create policy media_assets_public on public.media_assets for select to anon using (true);
create policy media_assets_read on public.media_assets for select to authenticated using (true);
create policy media_assets_insert on public.media_assets for insert to authenticated
  with check ((select private.has_permission('website.manage')) and (select private.mfa_ok()));
create policy media_assets_update on public.media_assets for update to authenticated
  using ((select private.has_permission('website.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('website.manage')) and (select private.mfa_ok()));

grant select on public.retention_settings to authenticated;
grant update (customers_months, attendance_years, payroll_years, documents_years, content_versions_months, note,
              approved_at, approved_by) on public.retention_settings to authenticated;
grant select on public.privacy_notice_versions to authenticated;
grant insert (scope, version, summary, legal_reviewed), update (summary, legal_reviewed) on public.privacy_notice_versions to authenticated;
grant select (key, published, published_version, published_at) on public.site_content to anon;
grant select on public.site_content, public.site_content_versions to authenticated;
grant select (id, storage_path, alt, width, height, position, sort_order) on public.media_assets to anon;
grant select on public.media_assets to authenticated;
grant insert (id, storage_path, alt, width, height, size_bytes, mime_type, position, sort_order),
      update (alt, position, sort_order) on public.media_assets to authenticated;

revoke execute on function
  private.tmin(time), private.init_location(), private.guard_planned_break(), private.employee_breaks(uuid, date),
  private.plan_issue(uuid, uuid, timestamptz, timestamptz), private.plan_conflicts(uuid), private.resolve_plan_conflicts(uuid, text, text),
  private.slugify(text), private.guard_public_profile(), private.emp_name(uuid), private.require_website(), private.media_usage(text),
  public.activate_privacy_notice(uuid), public.admin_user_overview(), public.set_user_role(uuid, public.app_role, text),
  public.set_permission_override(uuid, text, text, text), public.account_history(uuid, int),
  public.set_work_schedule(uuid, date, jsonb, text, text), public.set_schedule_exception(uuid, date, boolean, jsonb, text, text),
  public.delete_schedule_exception(uuid, text), public.employee_planned_breaks(uuid, date, date), public.save_service(jsonb),
  public.document_access(uuid), public.document_access_log(uuid), public.delete_employee_document(uuid, text),
  public.admin_report(text, date, date, uuid, uuid), public.log_report_export(text, text, date, date), public.my_payroll_history(),
  public.save_content_draft(text, jsonb), public.discard_content_draft(text), public.publish_content(text, text, boolean),
  public.restore_content_version(text, int), public.media_overview(), public.replace_media_file(text, text, int, int, int, text),
  public.delete_media(text), public.storage_usage()
from public, anon, authenticated, service_role;

grant execute on function
  public.activate_privacy_notice(uuid), public.admin_user_overview(), public.set_user_role(uuid, public.app_role, text),
  public.set_permission_override(uuid, text, text, text), public.account_history(uuid, int),
  public.set_work_schedule(uuid, date, jsonb, text, text), public.set_schedule_exception(uuid, date, boolean, jsonb, text, text),
  public.delete_schedule_exception(uuid, text), public.employee_planned_breaks(uuid, date, date), public.save_service(jsonb),
  public.document_access(uuid), public.document_access_log(uuid), public.delete_employee_document(uuid, text),
  public.admin_report(text, date, date, uuid, uuid), public.log_report_export(text, text, date, date), public.my_payroll_history(),
  public.save_content_draft(text, jsonb), public.discard_content_draft(text), public.publish_content(text, text, boolean),
  public.restore_content_version(text, int), public.media_overview(), public.replace_media_file(text, text, int, int, int, text),
  public.delete_media(text), public.storage_usage()
to authenticated;
