-- =====================================================================================
-- Phase 5B · Step 8 · Attendance, working time, overtime accounts
-- See docs/PHASE_5B_ARCHITECTURE.md §22.
--
-- Principles
--  * Timestamps come ONLY from the database clock (now()). The browser timer is display only.
--  * Original stamps are never overwritten: approved corrections fill corrected_* / voided_*
--    columns (effective value = corrected value, else original) and keep a full history.
--  * One open session and one open break per employee, no overlaps (exclusion constraints on
--    the effective time ranges) — safe under concurrency and double submissions.
--  * Durations are integer SECONDS. A session belongs to the local (Europe/Berlin) calendar day
--    on which it starts (also across midnight). Display rounds down to whole minutes.
--  * Compliance checks (ArbZG) only produce warnings, they never change recorded times and
--    never deduct breaks that were not taken.
--  * Closed months are locked, reopening needs a reason and is audited.
--  * No payroll, no money: balances are time accounts only (Step 9 decides compensation).
-- =====================================================================================


-- -------------------------------------------------------------------------------------
-- 1. Settings (legal defaults from the ArbZG, every value configurable, see §22.6)
-- -------------------------------------------------------------------------------------
create table public.attendance_settings (
  id                       boolean primary key default true check (id),
  daily_limit_min          int not null default 480 check (daily_limit_min between 60 and 720),   -- § 3 S. 1: 8 h per working day
  daily_max_min            int not null default 600 check (daily_max_min between 60 and 720),     -- § 3 S. 2: up to 10 h ONLY with averaging
  averaging_weeks          int not null default 24 check (averaging_weeks between 1 and 52),      -- 6 calendar months / 24 weeks
  break_after_6h_min       int not null default 30 check (break_after_6h_min between 0 and 120),  -- § 4
  break_after_9h_min       int not null default 45 check (break_after_9h_min between 0 and 120),
  break_min_segment_min    int not null default 15 check (break_min_segment_min between 1 and 60),
  max_continuous_min       int not null default 360 check (max_continuous_min between 60 and 720), -- § 4 S. 3
  rest_period_min          int not null default 660 check (rest_period_min between 0 and 1440),    -- § 5: 11 h
  late_tolerance_min       int not null default 0 check (late_tolerance_min between 0 and 120),    -- owner decision
  early_tolerance_min      int not null default 0 check (early_tolerance_min between 0 and 120),
  open_session_alert_min   int not null default 720 check (open_session_alert_min between 60 and 1440), -- technical warning threshold
  credit_public_holidays   boolean not null default true,    -- EFZG § 2: scheduled time on a public holiday is credited
  credit_salon_closures    boolean not null default false,   -- company closure days: owner decision (not credited until decided)
  updated_at               timestamptz not null default now(),
  updated_by               uuid references auth.users (id) on delete set null
);
insert into public.attendance_settings (id) values (true);

-- which absence types credit their scheduled time (NULL = not decided → no credit)
alter table public.absence_types add column credits_working_time boolean;
update public.absence_types set credits_working_time = true where key in ('urlaub', 'krank');   -- BUrlG § 11 / EFZG § 3

-- special working-time rules per employee (data minimisation: only the rule, never the reason)
create table public.employee_time_profiles (
  employee_id  uuid primary key references public.employees (id) on delete cascade,
  profile      text not null check (profile in ('standard', 'jugendarbeitsschutz', 'individuell')),
  note         text check (note is null or length(note) <= 300),
  updated_at   timestamptz not null default now(),
  updated_by   uuid references auth.users (id) on delete set null
);


-- -------------------------------------------------------------------------------------
-- 2. Sessions, breaks, corrections
-- -------------------------------------------------------------------------------------
create table public.attendance_sessions (
  id                    uuid primary key default gen_random_uuid(),
  employee_id           uuid not null references public.employees (id) on delete cascade,
  location_id           uuid not null references public.locations (id),
  started_at            timestamptz not null default now(),
  ended_at              timestamptz,
  corrected_started_at  timestamptz,
  corrected_ended_at    timestamptz,
  voided_at             timestamptz,
  source                text not null default 'stempel' check (source in ('stempel', 'korrektur')),
  correction_id         uuid,
  created_by            uuid references auth.users (id) on delete set null,
  ended_by              uuid references auth.users (id) on delete set null,
  created_at            timestamptz not null default now(),
  eff_range             tstzrange generated always as
                          (tstzrange(coalesce(corrected_started_at, started_at), coalesce(corrected_ended_at, ended_at), '[)')) stored,
  constraint attendance_sessions_order check (ended_at is null or ended_at > started_at),
  constraint attendance_sessions_corr_order check (coalesce(corrected_ended_at, ended_at) is null
                                                   or coalesce(corrected_ended_at, ended_at) > coalesce(corrected_started_at, started_at)),
  constraint attendance_sessions_no_overlap exclude using gist (employee_id with =, eff_range with &&) where (voided_at is null)
);
create unique index attendance_sessions_one_open on public.attendance_sessions (employee_id)
  where ended_at is null and corrected_ended_at is null and voided_at is null;
create index attendance_sessions_employee on public.attendance_sessions (employee_id, started_at desc);

create table public.attendance_breaks (
  id                    uuid primary key default gen_random_uuid(),
  session_id            uuid not null references public.attendance_sessions (id) on delete cascade,
  employee_id           uuid not null references public.employees (id) on delete cascade,
  started_at            timestamptz not null default now(),
  ended_at              timestamptz,
  corrected_started_at  timestamptz,
  corrected_ended_at    timestamptz,
  voided_at             timestamptz,
  source                text not null default 'stempel' check (source in ('stempel', 'korrektur')),
  correction_id         uuid,
  created_at            timestamptz not null default now(),
  eff_range             tstzrange generated always as
                          (tstzrange(coalesce(corrected_started_at, started_at), coalesce(corrected_ended_at, ended_at), '[)')) stored,
  constraint attendance_breaks_order check (ended_at is null or ended_at > started_at),
  constraint attendance_breaks_corr_order check (coalesce(corrected_ended_at, ended_at) is null
                                                 or coalesce(corrected_ended_at, ended_at) > coalesce(corrected_started_at, started_at)),
  constraint attendance_breaks_no_overlap exclude using gist (employee_id with =, eff_range with &&) where (voided_at is null)
);
create unique index attendance_breaks_one_open on public.attendance_breaks (employee_id)
  where ended_at is null and corrected_ended_at is null and voided_at is null;
create index attendance_breaks_session on public.attendance_breaks (session_id);

create table public.attendance_corrections (
  id               uuid primary key default gen_random_uuid(),
  employee_id      uuid not null references public.employees (id) on delete cascade,
  kind             text not null check (kind in ('sitzung_aendern', 'sitzung_neu', 'sitzung_entfernen', 'pause_aendern', 'pause_neu', 'pause_entfernen')),
  session_id       uuid references public.attendance_sessions (id) on delete cascade,
  break_id         uuid references public.attendance_breaks (id) on delete cascade,
  work_date        date not null,
  proposed_start   timestamptz,
  proposed_end     timestamptz,
  reason           text not null check (length(trim(reason)) between 5 and 500),
  status           text not null default 'offen' check (status in ('offen', 'genehmigt', 'abgelehnt', 'zurueckgezogen')),
  requested_by     uuid references auth.users (id) on delete set null,
  requested_at     timestamptz not null default now(),
  decided_by       uuid references auth.users (id) on delete set null,
  decided_at       timestamptz,
  decision_note    text check (decision_note is null or length(decision_note) <= 500),
  before_values    jsonb,
  constraint attendance_corrections_reject_reason check (status <> 'abgelehnt' or length(trim(coalesce(decision_note, ''))) >= 3),
  constraint attendance_corrections_times check (proposed_end is null or proposed_start is null or proposed_end > proposed_start)
);
create index attendance_corrections_open on public.attendance_corrections (status, requested_at);
create index attendance_corrections_employee on public.attendance_corrections (employee_id, work_date);
alter table public.attendance_sessions add constraint attendance_sessions_correction foreign key (correction_id) references public.attendance_corrections (id) on delete set null;
alter table public.attendance_breaks add constraint attendance_breaks_correction foreign key (correction_id) references public.attendance_corrections (id) on delete set null;


-- -------------------------------------------------------------------------------------
-- 3. Monthly working-time accounts, adjustments
-- -------------------------------------------------------------------------------------
create table public.working_time_accounts (
  employee_id          uuid not null references public.employees (id) on delete cascade,
  month                date not null check (extract(day from month) = 1),
  status               text not null default 'offen' check (status in ('offen', 'abgeschlossen')),
  scheduled_sec        bigint not null default 0,
  worked_sec           bigint not null default 0,
  break_sec            bigint not null default 0,
  credited_sec         bigint not null default 0,
  adjustments_sec      bigint not null default 0,
  balance_sec          bigint not null default 0,      -- this month
  carried_in_sec       bigint not null default 0,      -- cumulative balance of the previous closed month
  cumulative_sec       bigint not null default 0,
  approved_overtime_sec bigint not null default 0,     -- recorded approvals (compensation: Step 9)
  warnings             text[] not null default '{}',
  closed_at            timestamptz,
  closed_by            uuid references auth.users (id) on delete set null,
  note                 text check (note is null or length(note) <= 500),
  primary key (employee_id, month)
);

create table public.working_time_account_events (
  id           bigint generated always as identity primary key,
  employee_id  uuid not null references public.employees (id) on delete cascade,
  month        date not null,
  action       text not null check (action in ('abgeschlossen', 'wieder_geoeffnet')),
  actor_id     uuid references auth.users (id) on delete set null,
  at           timestamptz not null default now(),
  note         text check (note is null or length(note) <= 500)
);

create table public.working_time_adjustments (
  id           uuid primary key default gen_random_uuid(),
  employee_id  uuid not null references public.employees (id) on delete cascade,
  month        date not null check (extract(day from month) = 1),
  kind         text not null check (kind in ('korrektur', 'freizeitausgleich', 'ueberstunden_freigabe')),
  seconds      int not null check (seconds <> 0 and abs(seconds) <= 200 * 3600),
  reason       text not null check (length(trim(reason)) between 5 and 500),
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  constraint working_time_adjustments_sign check (kind <> 'freizeitausgleich' or seconds < 0),
  constraint working_time_adjustments_overtime check (kind <> 'ueberstunden_freigabe' or seconds > 0)
);
create index working_time_adjustments_month on public.working_time_adjustments (employee_id, month);

-- notification events for corrections
alter table public.notification_events drop constraint notification_events_kind_check;
alter table public.notification_events
  add column attendance_correction_id uuid references public.attendance_corrections (id) on delete cascade,
  add constraint notification_events_kind_check check (kind in (
    'appointment_requested', 'appointment_confirmed', 'appointment_rejected', 'appointment_rescheduled',
    'appointment_cancelled', 'appointment_assigned', 'application_received', 'application_status_changed',
    'attendance_correction_requested', 'attendance_correction_decided'));


-- -------------------------------------------------------------------------------------
-- 4. Guards: originals immutable, closed months locked, breaks inside their session
-- -------------------------------------------------------------------------------------
create function private.local_day(p_ts timestamptz)
returns date language sql stable set search_path = '' as $$
  select (p_ts at time zone 'Europe/Berlin')::date
$$;

create function private.month_closed(p_employee uuid, p_day date)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.working_time_accounts a
                  where a.employee_id = p_employee and a.month = date_trunc('month', p_day)::date and a.status = 'abgeschlossen')
$$;

create function private.guard_attendance_row()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_clock boolean := coalesce(current_setting('app.attendance_clock', true), '') = 'on';
  v_corr  boolean := coalesce(current_setting('app.attendance_correction', true), '') = 'on';
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on' then return old; end if;
    raise exception 'Zeiterfassungseinträge können nicht gelöscht werden (nur über eine genehmigte Korrektur ungültig machen).' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if not (v_clock or v_corr) then raise exception 'Zeiterfassung nur über die Stempeluhr oder eine genehmigte Korrektur.' using errcode = '42501'; end if;
    if private.month_closed(new.employee_id, private.local_day(coalesce(new.corrected_started_at, new.started_at))) then
      raise exception 'ZEITRAUM_ABGESCHLOSSEN: Der Monat ist abgeschlossen.' using errcode = 'P0001';
    end if;
    return new;
  end if;
  -- UPDATE: the original start is never changed, the original end is set exactly once by the clock
  if new.started_at is distinct from old.started_at or new.employee_id is distinct from old.employee_id
     or new.created_at is distinct from old.created_at or new.source is distinct from old.source then
    raise exception 'Originalzeiten werden nie überschrieben.' using errcode = '42501';
  end if;
  if new.ended_at is distinct from old.ended_at and not (v_clock and old.ended_at is null) then
    raise exception 'Originalzeiten werden nie überschrieben.' using errcode = '42501';
  end if;
  if (new.corrected_started_at is distinct from old.corrected_started_at or new.corrected_ended_at is distinct from old.corrected_ended_at
      or new.voided_at is distinct from old.voided_at) and not v_corr then
    raise exception 'Änderungen nur über eine genehmigte Korrektur.' using errcode = '42501';
  end if;
  if private.month_closed(old.employee_id, private.local_day(coalesce(old.corrected_started_at, old.started_at)))
     or private.month_closed(new.employee_id, private.local_day(coalesce(new.corrected_started_at, new.started_at))) then
    raise exception 'ZEITRAUM_ABGESCHLOSSEN: Der Monat ist abgeschlossen.' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger attendance_sessions_guard before insert or update or delete on public.attendance_sessions
  for each row execute function private.guard_attendance_row();
create trigger attendance_breaks_guard before insert or update or delete on public.attendance_breaks
  for each row execute function private.guard_attendance_row();

-- breaks must lie inside their (effective) session
create function private.check_break_inside()
returns trigger language plpgsql set search_path = '' as $$
declare v_s public.attendance_sessions;
begin
  if new.voided_at is not null then return null; end if;
  select * into v_s from public.attendance_sessions where id = new.session_id;
  if v_s.voided_at is not null or v_s.employee_id <> new.employee_id
     or lower(new.eff_range) < lower(v_s.eff_range)
     or (upper(v_s.eff_range) is not null and (upper(new.eff_range) is null or upper(new.eff_range) > upper(v_s.eff_range))) then
    raise exception 'PAUSE_AUSSERHALB: Die Pause muss innerhalb der Arbeitszeit liegen.' using errcode = 'P0001';
  end if;
  return null;
end $$;
create trigger attendance_breaks_inside after insert or update on public.attendance_breaks
  for each row execute function private.check_break_inside();

-- a session change must not leave its breaks outside
create function private.check_session_breaks()
returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.attendance_breaks b
              where b.session_id = new.id and b.voided_at is null
                and (new.voided_at is not null or lower(b.eff_range) < lower(new.eff_range)
                     or (upper(new.eff_range) is not null and (upper(b.eff_range) is null or upper(b.eff_range) > upper(new.eff_range))))) then
    raise exception 'PAUSE_AUSSERHALB: Pausen lägen außerhalb der Arbeitszeit – bitte zuerst die Pausen korrigieren.' using errcode = 'P0001';
  end if;
  return null;
end $$;
create trigger attendance_sessions_breaks after update on public.attendance_sessions
  for each row execute function private.check_session_breaks();

create function private.guard_immutable_log()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on' then return old; end if;
  raise exception 'Dieser Verlauf kann nicht geändert werden.' using errcode = '42501';
end $$;
create trigger working_time_account_events_immutable before update or delete on public.working_time_account_events
  for each row execute function private.guard_immutable_log();
create trigger working_time_adjustments_immutable before update or delete on public.working_time_adjustments
  for each row execute function private.guard_immutable_log();

-- decided corrections are immutable
create function private.guard_correction()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on' then return old; end if;
    raise exception 'Korrekturanträge können nicht gelöscht werden.' using errcode = '42501';
  end if;
  if old.status <> 'offen' then raise exception 'Der Antrag ist bereits entschieden.' using errcode = 'P0001'; end if;
  if new.employee_id <> old.employee_id or new.kind <> old.kind or new.reason <> old.reason or new.requested_at <> old.requested_at
     or new.proposed_start is distinct from old.proposed_start or new.proposed_end is distinct from old.proposed_end then
    raise exception 'Der Antrag kann nicht geändert werden.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger attendance_corrections_guard before update or delete on public.attendance_corrections
  for each row execute function private.guard_correction();


-- -------------------------------------------------------------------------------------
-- 5. Stamping (staff, own record only, server time)
-- -------------------------------------------------------------------------------------
create function private.can_see_attendance(p_employee uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select (p_employee = private.current_employee_id() and private.has_permission('attendance.track_own'))
      or private.has_permission('attendance.view_all')
$$;

create function public.attendance_clock(p_action text, p_location uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_emp    uuid := private.current_employee_id();
  v_e      public.employees;
  v_open   public.attendance_sessions;
  v_break  public.attendance_breaks;
  v_loc    uuid;
  v_ts     timestamptz := clock_timestamp();   -- actual server time of this request
begin
  if v_emp is null or not private.has_permission('attendance.track_own') then
    raise exception 'Keine Berechtigung.' using errcode = '42501';
  end if;
  select * into v_e from public.employees where id = v_emp;
  if not v_e.is_active or v_e.employment_status <> 'active' then
    raise exception 'NICHT_AKTIV: Für ruhende oder beendete Beschäftigungen ist keine Zeiterfassung möglich.' using errcode = 'P0001';
  end if;
  -- one request per employee at a time (double clicks, parallel tabs)
  perform pg_advisory_xact_lock(hashtextextended('attendance:' || v_emp::text, 0));
  select * into v_open from public.attendance_sessions
   where employee_id = v_emp and voided_at is null and coalesce(corrected_ended_at, ended_at) is null;
  select * into v_break from public.attendance_breaks
   where employee_id = v_emp and voided_at is null and coalesce(corrected_ended_at, ended_at) is null;
  perform set_config('app.attendance_clock', 'on', true);

  case p_action
  when 'kommen' then
    if v_open.id is not null then raise exception 'BEREITS_EINGESTEMPELT: Du bist bereits eingestempelt.' using errcode = 'P0001'; end if;
    v_loc := coalesce(
      (select l.location_id from public.employee_locations l where l.employee_id = v_emp and l.location_id = p_location),
      (select s.location_id from private.employee_shifts(v_emp, private.salon_today()) s order by s.starts limit 1),
      v_e.home_location_id);
    insert into public.attendance_sessions (employee_id, location_id, started_at, created_by)
    values (v_emp, v_loc, v_ts, (select auth.uid()));
  when 'pause_start' then
    if v_open.id is null then raise exception 'NICHT_EINGESTEMPELT: Bitte zuerst einstempeln.' using errcode = 'P0001'; end if;
    if v_break.id is not null then raise exception 'PAUSE_LAEUFT: Die Pause läuft bereits.' using errcode = 'P0001'; end if;
    insert into public.attendance_breaks (session_id, employee_id, started_at) values (v_open.id, v_emp, v_ts);
  when 'pause_ende' then
    if v_break.id is null then raise exception 'KEINE_PAUSE: Es läuft keine Pause.' using errcode = 'P0001'; end if;
    update public.attendance_breaks set ended_at = v_ts where id = v_break.id;
  when 'gehen' then
    if v_open.id is null then raise exception 'NICHT_EINGESTEMPELT: Du bist nicht eingestempelt.' using errcode = 'P0001'; end if;
    if v_break.id is not null then raise exception 'PAUSE_LAEUFT: Bitte zuerst die Pause beenden.' using errcode = 'P0001'; end if;
    update public.attendance_sessions set ended_at = v_ts, ended_by = (select auth.uid()) where id = v_open.id;
  else
    raise exception 'Unbekannte Aktion.' using errcode = '22023';
  end case;
  perform set_config('app.attendance_clock', '', true);
  return public.attendance_state(v_emp);
end $$;

-- current state for one employee (own or with attendance.view_all)
create function public.attendance_state(p_employee uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_open  public.attendance_sessions;
  v_break public.attendance_breaks;
begin
  if not private.can_see_attendance(p_employee) then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  select * into v_open from public.attendance_sessions
   where employee_id = p_employee and voided_at is null and coalesce(corrected_ended_at, ended_at) is null;
  select * into v_break from public.attendance_breaks
   where employee_id = p_employee and voided_at is null and coalesce(corrected_ended_at, ended_at) is null;
  return jsonb_build_object(
    'state', case when v_break.id is not null then 'pause' when v_open.id is not null then 'arbeitet' else 'aus' end,
    'session_id', v_open.id, 'session_started_at', lower(v_open.eff_range),
    'break_started_at', lower(v_break.eff_range), 'server_now', clock_timestamp());
end $$;


-- -------------------------------------------------------------------------------------
-- 6. Corrections
-- -------------------------------------------------------------------------------------
create function private.apply_correction(p_c public.attendance_corrections)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_before jsonb;
  v_sess   public.attendance_sessions;
  v_new    uuid;
  v_loc    uuid;
begin
  perform set_config('app.attendance_correction', 'on', true);
  case p_c.kind
  when 'sitzung_aendern' then
    select * into v_sess from public.attendance_sessions where id = p_c.session_id;
    v_before := jsonb_build_object('start', lower(v_sess.eff_range), 'ende', upper(v_sess.eff_range));
    update public.attendance_sessions set corrected_started_at = coalesce(p_c.proposed_start, corrected_started_at),
           corrected_ended_at = coalesce(p_c.proposed_end, corrected_ended_at) where id = p_c.session_id;
  when 'sitzung_entfernen' then
    select * into v_sess from public.attendance_sessions where id = p_c.session_id;
    v_before := jsonb_build_object('start', lower(v_sess.eff_range), 'ende', upper(v_sess.eff_range));
    update public.attendance_breaks set voided_at = now() where session_id = p_c.session_id and voided_at is null;
    update public.attendance_sessions set voided_at = now() where id = p_c.session_id;
  when 'sitzung_neu' then
    select e.home_location_id into v_loc from public.employees e where e.id = p_c.employee_id;
    insert into public.attendance_sessions (employee_id, location_id, started_at, ended_at, source, correction_id, created_by)
    values (p_c.employee_id, v_loc, p_c.proposed_start, p_c.proposed_end, 'korrektur', p_c.id, (select auth.uid()))
    returning id into v_new;
    v_before := jsonb_build_object('neu', v_new);
  when 'pause_aendern' then
    select jsonb_build_object('start', lower(eff_range), 'ende', upper(eff_range)) into v_before from public.attendance_breaks where id = p_c.break_id;
    update public.attendance_breaks set corrected_started_at = coalesce(p_c.proposed_start, corrected_started_at),
           corrected_ended_at = coalesce(p_c.proposed_end, corrected_ended_at) where id = p_c.break_id;
  when 'pause_entfernen' then
    select jsonb_build_object('start', lower(eff_range), 'ende', upper(eff_range)) into v_before from public.attendance_breaks where id = p_c.break_id;
    update public.attendance_breaks set voided_at = now() where id = p_c.break_id;
  when 'pause_neu' then
    insert into public.attendance_breaks (session_id, employee_id, started_at, ended_at, source, correction_id)
    values (p_c.session_id, p_c.employee_id, p_c.proposed_start, p_c.proposed_end, 'korrektur', p_c.id)
    returning id into v_new;
    v_before := jsonb_build_object('neu', v_new);
  end case;
  perform set_config('app.attendance_correction', '', true);
  return v_before;
end $$;

-- p: {employee_id?, kind, session_id?, break_id?, date?, start?, end?, reason, apply?}
-- Staff: own records, status 'offen'. Admins (attendance.correct): for others, apply=true =
-- documented direct adjustment (approved immediately, never for their own record).
create function public.request_attendance_correction(p jsonb)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me     uuid := private.current_employee_id();
  v_emp    uuid := coalesce(nullif(p ->> 'employee_id', '')::uuid, v_me);
  v_kind   text := p ->> 'kind';
  v_sess   public.attendance_sessions;
  v_br     public.attendance_breaks;
  v_start  timestamptz := nullif(p ->> 'start', '')::timestamptz;
  v_end    timestamptz := nullif(p ->> 'end', '')::timestamptz;
  v_day    date;
  v_apply  boolean := coalesce((p ->> 'apply')::boolean, false);
  v_id     uuid;
  v_before jsonb;
begin
  if v_emp is null then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if v_emp = v_me then
    if not private.has_permission('attendance.track_own') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
    if v_apply then raise exception 'EIGENGENEHMIGUNG: Eigene Zeiten können nicht selbst genehmigt werden.' using errcode = 'P0001'; end if;
  elsif not private.has_permission('attendance.correct') then
    raise exception 'Keine Berechtigung.' using errcode = '42501';
  end if;
  if length(trim(coalesce(p ->> 'reason', ''))) < 5 then raise exception 'BEGRUENDUNG: Bitte eine Begründung angeben (mind. 5 Zeichen).' using errcode = 'P0001'; end if;
  if v_start is not null and v_start > now() or v_end is not null and v_end > now() then
    raise exception 'ZUKUNFT: Korrekturen in die Zukunft sind nicht möglich.' using errcode = 'P0001';
  end if;

  if v_kind in ('sitzung_aendern', 'sitzung_entfernen', 'pause_neu') then
    select * into v_sess from public.attendance_sessions where id = nullif(p ->> 'session_id', '')::uuid and employee_id = v_emp and voided_at is null;
    if not found then raise exception 'Eintrag nicht gefunden.' using errcode = '22023'; end if;
    v_day := private.local_day(lower(v_sess.eff_range));
  elsif v_kind in ('pause_aendern', 'pause_entfernen') then
    select * into v_br from public.attendance_breaks where id = nullif(p ->> 'break_id', '')::uuid and employee_id = v_emp and voided_at is null;
    if not found then raise exception 'Eintrag nicht gefunden.' using errcode = '22023'; end if;
    select * into v_sess from public.attendance_sessions where id = v_br.session_id;
    v_day := private.local_day(lower(v_sess.eff_range));
  elsif v_kind = 'sitzung_neu' then
    if v_start is null or v_end is null then raise exception 'ZEITEN: Bitte Beginn und Ende angeben.' using errcode = 'P0001'; end if;
    v_day := private.local_day(v_start);
  else
    raise exception 'Unbekannte Korrekturart.' using errcode = '22023';
  end if;
  if v_kind in ('sitzung_aendern', 'pause_aendern') and v_start is null and v_end is null then
    raise exception 'ZEITEN: Bitte die korrigierte Zeit angeben.' using errcode = 'P0001';
  end if;
  if v_kind = 'pause_neu' and (v_start is null or v_end is null) then raise exception 'ZEITEN: Bitte Beginn und Ende angeben.' using errcode = 'P0001'; end if;
  if private.month_closed(v_emp, v_day) then raise exception 'ZEITRAUM_ABGESCHLOSSEN: Der Monat ist abgeschlossen.' using errcode = 'P0001'; end if;

  insert into public.attendance_corrections (employee_id, kind, session_id, break_id, work_date, proposed_start, proposed_end, reason, requested_by)
  values (v_emp, v_kind, v_sess.id, v_br.id, v_day, v_start, v_end, trim(p ->> 'reason'), (select auth.uid()))
  returning id into v_id;

  if v_apply then
    v_before := private.apply_correction((select c from public.attendance_corrections c where c.id = v_id));
    update public.attendance_corrections set status = 'genehmigt', decided_by = (select auth.uid()), decided_at = now(),
           decision_note = 'Direkte Korrektur durch die Verwaltung', before_values = v_before where id = v_id;
    insert into public.notification_events (kind, attendance_correction_id, recipient_scope, recipient_employee_id, payload)
    values ('attendance_correction_decided', v_id, 'employee', v_emp, jsonb_build_object('date', v_day, 'result', 'genehmigt'));
  else
    insert into public.notification_events (kind, attendance_correction_id, recipient_scope, payload)
    values ('attendance_correction_requested', v_id, 'admins', jsonb_build_object('date', v_day));
  end if;
  return v_id;
end $$;

create function public.decide_attendance_correction(p_id uuid, p_approve boolean, p_note text default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_c      public.attendance_corrections;
  v_before jsonb;
begin
  if not private.has_permission('attendance.correct') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  select * into v_c from public.attendance_corrections where id = p_id for update;
  if not found or v_c.status <> 'offen' then raise exception 'Antrag nicht gefunden oder bereits entschieden.' using errcode = '22023'; end if;
  if v_c.employee_id = private.current_employee_id() or v_c.requested_by = (select auth.uid()) then
    raise exception 'EIGENGENEHMIGUNG: Eigene Anträge können nicht selbst entschieden werden.' using errcode = 'P0001';
  end if;
  if not p_approve and length(trim(coalesce(p_note, ''))) < 3 then
    raise exception 'BEGRUENDUNG: Bitte die Ablehnung begründen.' using errcode = 'P0001';
  end if;
  if p_approve then
    if private.month_closed(v_c.employee_id, v_c.work_date) then raise exception 'ZEITRAUM_ABGESCHLOSSEN: Der Monat ist abgeschlossen.' using errcode = 'P0001'; end if;
    v_before := private.apply_correction(v_c);
  end if;
  update public.attendance_corrections set status = case when p_approve then 'genehmigt' else 'abgelehnt' end,
         decided_by = (select auth.uid()), decided_at = now(), decision_note = nullif(trim(p_note), ''), before_values = v_before
   where id = p_id;
  insert into public.notification_events (kind, attendance_correction_id, recipient_scope, recipient_employee_id, payload)
  values ('attendance_correction_decided', p_id, 'employee', v_c.employee_id,
          jsonb_build_object('date', v_c.work_date, 'result', case when p_approve then 'genehmigt' else 'abgelehnt' end));
end $$;

create function public.withdraw_attendance_correction(p_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.attendance_corrections set status = 'zurueckgezogen', decided_at = now()
   where id = p_id and status = 'offen' and employee_id = private.current_employee_id() and requested_by = (select auth.uid());
  if not found then raise exception 'Antrag nicht gefunden oder bereits entschieden.' using errcode = '22023'; end if;
end $$;


-- -------------------------------------------------------------------------------------
-- 7. Calculations (seconds, day = local day of the session start)
-- -------------------------------------------------------------------------------------
create function public.attendance_days(p_employee uuid, p_from date, p_to date)
returns table (day date, scheduled_sec int, shift_start time, shift_end time, worked_gross_sec int, break_sec int, net_sec int,
               credited_sec int, credit_reason text, first_in timestamptz, last_out timestamptz, late_sec int, early_sec int,
               open_session boolean, warnings text[])
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  s         public.attendance_settings;
  v_prof    text;
  d         date;
  v_now     timestamptz := now();
  v_sched   int; v_fs time; v_le time;
  v_gross   int; v_brk int; v_net int; v_qbrk int;
  v_first   timestamptz; v_last timestamptz; v_open boolean; v_lastany timestamptz;
  v_credit  int; v_reason text;
  v_warn    text[];
  v_closed  boolean; v_holiday boolean;
  v_leave   record;
  v_prev    timestamptz;
  v_maxseg  int; v_cur timestamptz; iv record;
  v_lim int; v_b6 int; v_b9 int; v_b6_after int; v_b9_after int; v_rest int; v_cont int;
begin
  if not private.can_see_attendance(p_employee) then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if p_to < p_from or p_to - p_from > 92 then raise exception 'Zeitraum ungültig (max. 93 Tage).' using errcode = '22023'; end if;
  select * into s from public.attendance_settings;
  select profile into v_prof from public.employee_time_profiles where employee_id = p_employee;
  v_prof := coalesce(v_prof, 'standard');
  -- limits per profile (Jugendarbeitsschutz: JArbSchG §§ 8, 11, 13)
  v_lim := case v_prof when 'jugendarbeitsschutz' then 480 else s.daily_limit_min end;
  v_b6_after := case v_prof when 'jugendarbeitsschutz' then 270 else 360 end;
  v_b9_after := case v_prof when 'jugendarbeitsschutz' then 360 else 540 end;
  v_b6 := case v_prof when 'jugendarbeitsschutz' then 30 else s.break_after_6h_min end;
  v_b9 := case v_prof when 'jugendarbeitsschutz' then 60 else s.break_after_9h_min end;
  v_rest := case v_prof when 'jugendarbeitsschutz' then 720 else s.rest_period_min end;
  v_cont := case v_prof when 'jugendarbeitsschutz' then 270 else s.max_continuous_min end;

  for d in select generate_series(p_from, p_to, interval '1 day')::date loop
    select coalesce(sum(extract(epoch from (x.ends - x.starts))::int - x.break_minutes * 60), 0)::int, min(x.starts), max(x.ends)
      into v_sched, v_fs, v_le from private.employee_shifts(p_employee, d) x;

    -- sessions of the day (effective, not voided), open sessions count up to now
    with ss as (
      select x.id, lower(x.eff_range) st, coalesce(upper(x.eff_range), greatest(v_now, lower(x.eff_range))) en, upper(x.eff_range) is null op
        from public.attendance_sessions x
       where x.employee_id = p_employee and x.voided_at is null and private.local_day(lower(x.eff_range)) = d),
    bb as (
      select lower(b.eff_range) st, coalesce(upper(b.eff_range), greatest(v_now, lower(b.eff_range))) en
        from public.attendance_breaks b join ss on ss.id = b.session_id where b.voided_at is null)
    select coalesce((select sum(extract(epoch from (en - st)))::int from ss), 0),
           coalesce((select sum(extract(epoch from (en - st)))::int from bb), 0),
           coalesce((select sum(extract(epoch from (en - st)))::int from bb where en - st >= make_interval(mins => s.break_min_segment_min)), 0),
           (select min(st) from ss), (select max(en) from ss where not op), coalesce((select bool_or(op) from ss), false), (select max(en) from ss)
      into v_gross, v_brk, v_qbrk, v_first, v_last, v_open, v_lastany;
    v_net := greatest(v_gross - v_brk, 0);

    -- credits: approved absences of crediting types, public holidays / closures per settings
    v_credit := 0; v_reason := null;
    v_closed := private.salon_closed_on(p_employee, d);
    select exists (select 1 from public.employees e join public.locations l on l.id = e.home_location_id
                     join public.public_holidays h on h.region_code = l.holiday_region and h.date = d where e.id = p_employee) into v_holiday;
    if v_sched > 0 then
      select r.day_part, t.label, t.credits_working_time into v_leave
        from public.leave_requests r join public.absence_types t on t.key = r.absence_type
       where r.employee_id = p_employee and r.status = 'genehmigt' and d between r.starts_on and r.ends_on limit 1;
      if v_holiday and v_closed and s.credit_public_holidays then
        v_credit := v_sched; v_reason := 'Feiertag';
      elsif v_closed and not v_holiday and s.credit_salon_closures then
        v_credit := v_sched; v_reason := 'Betriebsschließung';
      elsif v_leave.label is not null and coalesce(v_leave.credits_working_time, false) then
        v_credit := case when v_leave.day_part = 'ganztags' then v_sched else v_sched / 2 end;
        v_reason := v_leave.label;
      end if;
    end if;

    -- warnings (never change data)
    v_warn := '{}';
    if v_net > v_lim * 60 then v_warn := array_append(v_warn, case when v_net > s.daily_max_min * 60 or v_prof = 'jugendarbeitsschutz' then 'HOECHSTGRENZE' else 'TAGESGRENZE' end); end if;
    if (v_net > v_b9_after * 60 and v_qbrk < v_b9 * 60) or (v_net > v_b6_after * 60 and v_qbrk < v_b6 * 60) then v_warn := array_append(v_warn, 'PAUSE_ZU_KURZ'); end if;
    -- longest continuous work (§ 4 S. 3): time between rest periods of at least break_min_segment_min
    -- (breaks and gaps between sessions), shorter interruptions do not end a stretch
    v_maxseg := 0; v_cur := v_first;
    if v_first is not null then
      for iv in
        with ss as (select x.id, lower(x.eff_range) st, coalesce(upper(x.eff_range), greatest(v_now, lower(x.eff_range))) en
                      from public.attendance_sessions x where x.employee_id = p_employee and x.voided_at is null and private.local_day(lower(x.eff_range)) = d),
        rests as (
          select lower(b.eff_range) rs, coalesce(upper(b.eff_range), greatest(v_now, lower(b.eff_range))) re
            from public.attendance_breaks b join ss on ss.id = b.session_id where b.voided_at is null
          union all
          select g.en, g.next_st from (select en, lead(st) over (order by st) next_st from ss) g where g.next_st is not null)
        select rs, re from rests where re - rs >= make_interval(mins => s.break_min_segment_min) order by rs
      loop
        if iv.rs > v_cur then v_maxseg := greatest(v_maxseg, extract(epoch from (iv.rs - v_cur))::int); end if;
        v_cur := greatest(v_cur, iv.re);
      end loop;
      if v_lastany > v_cur then v_maxseg := greatest(v_maxseg, extract(epoch from (v_lastany - v_cur))::int); end if;
    end if;
    if v_maxseg > v_cont * 60 and v_prof <> 'individuell' then
      v_warn := array_append(v_warn, 'OHNE_PAUSE_ZU_LANG');
    end if;
    -- rest period before the first start
    if v_first is not null then
      select max(coalesce(upper(x.eff_range), v_now)) into v_prev from public.attendance_sessions x
       where x.employee_id = p_employee and x.voided_at is null and upper(x.eff_range) <= v_first;
      if v_prev is not null and v_first - v_prev < make_interval(mins => v_rest) then v_warn := array_append(v_warn, 'RUHEZEIT'); end if;
    end if;
    if v_net > 0 and extract(isodow from d) = 7 then v_warn := array_append(v_warn, 'SONNTAG'); end if;
    if v_net > 0 and v_holiday then v_warn := array_append(v_warn, 'FEIERTAG'); end if;
    if v_open and exists (select 1 from public.attendance_sessions x where x.employee_id = p_employee and x.voided_at is null
                            and upper(x.eff_range) is null and private.local_day(lower(x.eff_range)) = d
                            and v_now - lower(x.eff_range) > make_interval(mins => s.open_session_alert_min)) then
      v_warn := array_append(v_warn, 'AUSSTEMPELN_FEHLT');
    end if;
    if v_prof = 'individuell' then v_warn := array_append(v_warn, 'INDIVIDUELLE_REGELUNG'); end if;

    return query select d, v_sched, v_fs, v_le, v_gross, v_brk, v_net, v_credit, v_reason, v_first, v_last,
      case when v_first is not null and v_fs is not null and (v_first at time zone 'Europe/Berlin')::time > v_fs + make_interval(mins => s.late_tolerance_min)
           then extract(epoch from ((v_first at time zone 'Europe/Berlin')::time - v_fs))::int else 0 end,
      case when v_last is not null and not v_open and v_le is not null and (v_last at time zone 'Europe/Berlin')::date = d
                and (v_last at time zone 'Europe/Berlin')::time < v_le - make_interval(mins => s.early_tolerance_min)
           then extract(epoch from (v_le - (v_last at time zone 'Europe/Berlin')::time))::int else 0 end,
      v_open, v_warn;
  end loop;
end $$;

-- month totals (live) incl. carried balance of the previous closed month
create function public.working_time_month(p_employee uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_m      date := date_trunc('month', p_month)::date;
  v_end    date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  t        record;
  v_adj    bigint; v_ot bigint;
  v_prev   public.working_time_accounts;
  v_acc    public.working_time_accounts;
  v_warn   text[];
  s        public.attendance_settings;
  v_avg_from date; v_tot bigint; v_wd int;
begin
  if not private.can_see_attendance(p_employee) then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  select * into s from public.attendance_settings;
  with dd as (select * from public.attendance_days(p_employee, v_m, v_end))
  select coalesce(sum(scheduled_sec), 0) sched, coalesce(sum(net_sec), 0) net, coalesce(sum(break_sec), 0) brk,
         coalesce(sum(credited_sec), 0) cred, count(*) filter (where late_sec > 0) late, count(*) filter (where open_session) open_cnt,
         coalesce((select array_agg(distinct w) from dd, unnest(dd.warnings) w), '{}') warns
    into t from dd;
  select coalesce(sum(seconds) filter (where kind in ('korrektur', 'freizeitausgleich')), 0),
         coalesce(sum(seconds) filter (where kind = 'ueberstunden_freigabe'), 0)
    into v_adj, v_ot from public.working_time_adjustments where employee_id = p_employee and month = v_m;
  select * into v_prev from public.working_time_accounts
   where employee_id = p_employee and month < v_m and status = 'abgeschlossen' order by month desc limit 1;
  select * into v_acc from public.working_time_accounts where employee_id = p_employee and month = v_m;
  -- averaging check (§ 3 S. 2): net time over the last N weeks / working days (Mon–Sat, not holidays)
  v_avg_from := v_end - (s.averaging_weeks * 7 - 1);
  select coalesce(sum(extract(epoch from (coalesce(upper(x.eff_range), now()) - lower(x.eff_range))))::bigint, 0)
         - coalesce((select sum(extract(epoch from (coalesce(upper(b.eff_range), now()) - lower(b.eff_range))))::bigint
                       from public.attendance_breaks b join public.attendance_sessions x2 on x2.id = b.session_id
                      where b.voided_at is null and x2.voided_at is null and x2.employee_id = p_employee
                        and private.local_day(lower(x2.eff_range)) between v_avg_from and v_end), 0)
    into v_tot from public.attendance_sessions x
   where x.employee_id = p_employee and x.voided_at is null and private.local_day(lower(x.eff_range)) between v_avg_from and v_end;
  select count(*) into v_wd from generate_series(v_avg_from, v_end, interval '1 day') g(day)
   where extract(isodow from g.day) < 7;
  v_warn := t.warns;
  if v_wd > 0 and v_tot / v_wd > s.daily_limit_min * 60 then v_warn := array_append(v_warn, 'DURCHSCHNITT'); end if;
  return jsonb_build_object(
    'month', v_m, 'status', coalesce(v_acc.status, 'offen'),
    'scheduled_sec', t.sched, 'worked_sec', t.net, 'break_sec', t.brk, 'credited_sec', t.cred,
    'adjustments_sec', v_adj, 'approved_overtime_sec', v_ot,
    'balance_sec', t.net + t.cred + v_adj - t.sched,
    'carried_in_sec', coalesce(v_prev.cumulative_sec, 0),
    'cumulative_sec', coalesce(v_prev.cumulative_sec, 0) + t.net + t.cred + v_adj - t.sched,
    'payable_basis_sec', t.net + t.cred,
    'late_days', t.late, 'open_sessions', t.open_cnt, 'warnings', to_jsonb(v_warn),
    'closed', case when v_acc.status = 'abgeschlossen' then jsonb_build_object('at', v_acc.closed_at, 'balance_sec', v_acc.balance_sec,
                                                                               'cumulative_sec', v_acc.cumulative_sec) end);
end $$;


-- -------------------------------------------------------------------------------------
-- 8. Monthly review: close / reopen / adjustments
-- -------------------------------------------------------------------------------------
create function public.close_working_time_month(p_employee uuid, p_month date, p_note text default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_m   date := date_trunc('month', p_month)::date;
  v_end date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  j     jsonb;
begin
  if not private.has_permission('attendance.correct') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if p_employee = private.current_employee_id() then
    raise exception 'EIGENGENEHMIGUNG: Den eigenen Monat schließt eine andere berechtigte Person ab.' using errcode = 'P0001';
  end if;
  if v_end >= private.salon_today() then raise exception 'MONAT_LAEUFT: Ein Monat kann erst nach seinem Ende abgeschlossen werden.' using errcode = 'P0001'; end if;
  if private.month_closed(p_employee, v_m) then raise exception 'Der Monat ist bereits abgeschlossen.' using errcode = '22023'; end if;
  if exists (select 1 from public.attendance_sessions x where x.employee_id = p_employee and x.voided_at is null and upper(x.eff_range) is null
               and private.local_day(lower(x.eff_range)) <= v_end) then
    raise exception 'OFFENE_SITZUNG: Es gibt eine nicht ausgestempelte Arbeitszeit – bitte zuerst korrigieren.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.attendance_corrections c where c.employee_id = p_employee and c.status = 'offen' and c.work_date between v_m and v_end) then
    raise exception 'OFFENE_KORREKTUR: Es gibt offene Korrekturanträge für diesen Monat.' using errcode = 'P0001';
  end if;
  j := public.working_time_month(p_employee, v_m);
  insert into public.working_time_accounts (employee_id, month, status, scheduled_sec, worked_sec, break_sec, credited_sec, adjustments_sec,
                                            balance_sec, carried_in_sec, cumulative_sec, approved_overtime_sec, warnings, closed_at, closed_by, note)
  values (p_employee, v_m, 'abgeschlossen', (j ->> 'scheduled_sec')::bigint, (j ->> 'worked_sec')::bigint, (j ->> 'break_sec')::bigint,
          (j ->> 'credited_sec')::bigint, (j ->> 'adjustments_sec')::bigint, (j ->> 'balance_sec')::bigint, (j ->> 'carried_in_sec')::bigint,
          (j ->> 'cumulative_sec')::bigint, (j ->> 'approved_overtime_sec')::bigint,
          array(select jsonb_array_elements_text(j -> 'warnings')), now(), (select auth.uid()), nullif(trim(p_note), ''))
  on conflict (employee_id, month) do update set status = 'abgeschlossen', scheduled_sec = excluded.scheduled_sec, worked_sec = excluded.worked_sec,
     break_sec = excluded.break_sec, credited_sec = excluded.credited_sec, adjustments_sec = excluded.adjustments_sec, balance_sec = excluded.balance_sec,
     carried_in_sec = excluded.carried_in_sec, cumulative_sec = excluded.cumulative_sec, approved_overtime_sec = excluded.approved_overtime_sec,
     warnings = excluded.warnings, closed_at = excluded.closed_at, closed_by = excluded.closed_by, note = excluded.note;
  insert into public.working_time_account_events (employee_id, month, action, actor_id, note)
  values (p_employee, v_m, 'abgeschlossen', (select auth.uid()), nullif(trim(p_note), ''));
end $$;

create function public.reopen_working_time_month(p_employee uuid, p_month date, p_reason text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_m date := date_trunc('month', p_month)::date;
begin
  if not private.has_permission('attendance.correct') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if p_employee = private.current_employee_id() then
    raise exception 'EIGENGENEHMIGUNG: Den eigenen Monat öffnet eine andere berechtigte Person.' using errcode = 'P0001';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'BEGRUENDUNG: Bitte eine Begründung angeben (mind. 5 Zeichen).' using errcode = 'P0001'; end if;
  if exists (select 1 from public.working_time_accounts a where a.employee_id = p_employee and a.month > v_m and a.status = 'abgeschlossen') then
    raise exception 'SPAETERER_MONAT: Bitte zuerst die späteren abgeschlossenen Monate öffnen.' using errcode = 'P0001';
  end if;
  perform set_config('app.audit_reason', trim(p_reason), true);
  update public.working_time_accounts set status = 'offen' where employee_id = p_employee and month = v_m and status = 'abgeschlossen';
  if not found then raise exception 'Der Monat ist nicht abgeschlossen.' using errcode = '22023'; end if;
  insert into public.working_time_account_events (employee_id, month, action, actor_id, note)
  values (p_employee, v_m, 'wieder_geoeffnet', (select auth.uid()), trim(p_reason));
end $$;

create function public.add_working_time_adjustment(p_employee uuid, p_month date, p_kind text, p_minutes int, p_reason text)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_m  date := date_trunc('month', p_month)::date;
  v_id uuid;
begin
  if not private.has_permission('attendance.correct') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if p_employee = private.current_employee_id() then
    raise exception 'EIGENGENEHMIGUNG: Buchungen auf das eigene Zeitkonto nimmt eine andere berechtigte Person vor.' using errcode = 'P0001';
  end if;
  if private.month_closed(p_employee, v_m) then raise exception 'ZEITRAUM_ABGESCHLOSSEN: Der Monat ist abgeschlossen.' using errcode = 'P0001'; end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'BEGRUENDUNG: Bitte eine Begründung angeben (mind. 5 Zeichen).' using errcode = 'P0001'; end if;
  insert into public.working_time_adjustments (employee_id, month, kind, seconds, reason, created_by)
  values (p_employee, v_m, p_kind, p_minutes * 60, trim(p_reason), (select auth.uid())) returning id into v_id;
  return v_id;
end $$;


-- -------------------------------------------------------------------------------------
-- 9. Admin board + retention report
-- -------------------------------------------------------------------------------------
create function public.attendance_board(p_day date default null)
returns table (employee_id uuid, name text, state text, session_started_at timestamptz, break_started_at timestamptz,
               shift_start time, late boolean, missing_checkout boolean, worked_today_sec int, location_id uuid)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_day date := coalesce(p_day, private.salon_today());
  s public.attendance_settings;
  e record; st jsonb; dd record;
begin
  if not private.has_permission('attendance.view_all') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  select * into s from public.attendance_settings;
  for e in select x.id, x.first_name || ' ' || x.last_name nm, x.home_location_id from public.employees x
            where x.is_active and x.employment_status = 'active' order by x.last_name, x.first_name loop
    st := public.attendance_state(e.id);
    select * into dd from public.attendance_days(e.id, v_day, v_day);
    return query select e.id, e.nm, st ->> 'state', (st ->> 'session_started_at')::timestamptz, (st ->> 'break_started_at')::timestamptz,
      dd.shift_start, dd.late_sec > 0 or (dd.first_in is null and dd.shift_start is not null and v_day = private.salon_today()
                                           and (now() at time zone 'Europe/Berlin')::time > dd.shift_start + make_interval(mins => s.late_tolerance_min)),
      exists (select 1 from public.attendance_sessions x where x.employee_id = e.id and x.voided_at is null and upper(x.eff_range) is null
                and now() - lower(x.eff_range) > make_interval(mins => s.open_session_alert_min)),
      dd.net_sec, e.home_location_id;
  end loop;
end $$;

-- REPORT only: closed months older than p_years (no deletion, periods are legal decisions)
create function public.attendance_retention_candidates(p_years int default 2)
returns table (employee_id uuid, month date, sessions bigint)
language sql stable security definer set search_path = '' as $$
  select a.employee_id, a.month, (select count(*) from public.attendance_sessions x where x.employee_id = a.employee_id
                                    and date_trunc('month', private.local_day(lower(x.eff_range)))::date = a.month)
    from public.working_time_accounts a
   where a.status = 'abgeschlossen' and a.month < (date_trunc('year', private.salon_today()) - make_interval(years => greatest(p_years, 1)))::date
     and private.has_permission('attendance.view_all')
   order by a.month
$$;


-- -------------------------------------------------------------------------------------
-- 10. Audit, RLS, grants
-- -------------------------------------------------------------------------------------
create trigger audit_attendance_settings after insert or update or delete on public.attendance_settings for each row execute function audit.capture();
create trigger attendance_settings_updated before update on public.attendance_settings for each row execute function private.set_updated_by();
create trigger audit_time_profiles after insert or update or delete on public.employee_time_profiles for each row execute function audit.capture('note');
create trigger time_profiles_updated before insert or update on public.employee_time_profiles for each row execute function private.set_updated_by();
create trigger audit_attendance_sessions after insert or update or delete on public.attendance_sessions for each row execute function audit.capture();
create trigger audit_attendance_breaks after insert or update or delete on public.attendance_breaks for each row execute function audit.capture();
create trigger audit_attendance_corrections after insert or update or delete on public.attendance_corrections for each row execute function audit.capture('reason', 'decision_note');
create trigger audit_working_time_accounts after insert or update or delete on public.working_time_accounts for each row execute function audit.capture('note');
create trigger audit_working_time_adjustments after insert or update or delete on public.working_time_adjustments for each row execute function audit.capture('reason');

alter table public.attendance_settings          enable row level security;
alter table public.employee_time_profiles       enable row level security;
alter table public.attendance_sessions          enable row level security;
alter table public.attendance_breaks            enable row level security;
alter table public.attendance_corrections       enable row level security;
alter table public.working_time_accounts        enable row level security;
alter table public.working_time_account_events  enable row level security;
alter table public.working_time_adjustments     enable row level security;

create policy attendance_settings_read on public.attendance_settings for select to authenticated using (true);
create policy attendance_settings_update on public.attendance_settings for update to authenticated
  using ((select private.has_permission('attendance.correct'))) with check ((select private.has_permission('attendance.correct')));
create policy time_profiles_read on public.employee_time_profiles for select to authenticated
  using (employee_id = (select private.current_employee_id()) or (select private.has_permission('attendance.view_all')) or (select private.has_permission('employees.manage')));
create policy time_profiles_write on public.employee_time_profiles for all to authenticated
  using ((select private.has_permission('employees.manage'))) with check ((select private.has_permission('employees.manage')));
create policy attendance_sessions_read on public.attendance_sessions for select to authenticated
  using ((employee_id = (select private.current_employee_id()) and (select private.has_permission('attendance.track_own')))
         or (select private.has_permission('attendance.view_all')));
create policy attendance_breaks_read on public.attendance_breaks for select to authenticated
  using ((employee_id = (select private.current_employee_id()) and (select private.has_permission('attendance.track_own')))
         or (select private.has_permission('attendance.view_all')));
create policy attendance_corrections_read on public.attendance_corrections for select to authenticated
  using (employee_id = (select private.current_employee_id()) or (select private.has_permission('attendance.view_all')));
create policy working_time_accounts_read on public.working_time_accounts for select to authenticated
  using (employee_id = (select private.current_employee_id()) or (select private.has_permission('attendance.view_all')));
create policy working_time_account_events_read on public.working_time_account_events for select to authenticated
  using (employee_id = (select private.current_employee_id()) or (select private.has_permission('attendance.view_all')));
create policy working_time_adjustments_read on public.working_time_adjustments for select to authenticated
  using (employee_id = (select private.current_employee_id()) or (select private.has_permission('attendance.view_all')));

drop policy notification_events_read on public.notification_events;
create policy notification_events_read on public.notification_events for select to authenticated
  using (case when application_id is not null then (select private.has_permission('applications.manage'))
              when attendance_correction_id is not null then (select private.has_permission('attendance.view_all'))
                   or recipient_employee_id = (select private.current_employee_id())
              else (select private.has_permission('appointments.view_all'))
                   or recipient_employee_id = (select private.current_employee_id()) end);

grant select on public.attendance_settings, public.employee_time_profiles, public.attendance_sessions, public.attendance_breaks,
  public.attendance_corrections, public.working_time_accounts, public.working_time_account_events, public.working_time_adjustments to authenticated;
grant update (daily_limit_min, daily_max_min, averaging_weeks, break_after_6h_min, break_after_9h_min, break_min_segment_min,
              max_continuous_min, rest_period_min, late_tolerance_min, early_tolerance_min, open_session_alert_min,
              credit_public_holidays, credit_salon_closures) on public.attendance_settings to authenticated;
grant insert (employee_id, profile, note), update (profile, note), delete on public.employee_time_profiles to authenticated;
grant update (credits_working_time) on public.absence_types to authenticated;

revoke execute on function
  private.local_day(timestamptz), private.month_closed(uuid, date), private.guard_attendance_row(), private.check_break_inside(),
  private.check_session_breaks(), private.guard_immutable_log(), private.guard_correction(), private.can_see_attendance(uuid),
  private.apply_correction(public.attendance_corrections),
  public.attendance_clock(text, uuid), public.attendance_state(uuid), public.request_attendance_correction(jsonb),
  public.decide_attendance_correction(uuid, boolean, text), public.withdraw_attendance_correction(uuid),
  public.attendance_days(uuid, date, date), public.working_time_month(uuid, date), public.close_working_time_month(uuid, date, text),
  public.reopen_working_time_month(uuid, date, text), public.add_working_time_adjustment(uuid, date, text, int, text),
  public.attendance_board(date), public.attendance_retention_candidates(int)
from public, anon, authenticated, service_role;

grant execute on function
  public.attendance_clock(text, uuid), public.attendance_state(uuid), public.request_attendance_correction(jsonb),
  public.decide_attendance_correction(uuid, boolean, text), public.withdraw_attendance_correction(uuid),
  public.attendance_days(uuid, date, date), public.working_time_month(uuid, date), public.close_working_time_month(uuid, date, text),
  public.reopen_working_time_month(uuid, date, text), public.add_working_time_adjustment(uuid, date, text, int, text),
  public.attendance_board(date), public.attendance_retention_candidates(int)
to authenticated;
