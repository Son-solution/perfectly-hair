-- =====================================================================================
-- Phase 5B · Step 9 · Payroll PREPARATION (Lohnvorbereitung), compensation, bonuses,
-- advances and deductions. See docs/PHASE_5B_ARCHITECTURE.md §23.
--
-- This is NOT certified payroll accounting: no income tax, no social insurance, no net pay,
-- no submissions, no official payslips. Output = "vorläufiges Bruttoentgelt" for review by
-- the payroll office / tax advisor.
--
-- Money: integer cents (bigint). Time: integer seconds. Rounding: half a cent rounds up, once
-- per calculation line (rate group / pro-rata share / overtime line). No floating point.
-- Payroll is generated ONLY from closed working-time accounts (Step 8).
-- =====================================================================================


-- -------------------------------------------------------------------------------------
-- 1. Compensation (reuses Step-5 employee_compensation) + minimum wage + commissions
-- -------------------------------------------------------------------------------------
alter table public.employee_compensation
  add column contract_seconds_month int check (contract_seconds_month between 0 and 300 * 3600),   -- contractual hours (information)
  add column overtime_rate_cents int check (overtime_rate_cents between 0 and 100000),             -- per paid overtime hour; NULL = no agreement
  add column agreement_reference text check (agreement_reference is null or length(agreement_reference) <= 200);
grant insert (contract_seconds_month, overtime_rate_cents, agreement_reference) on public.employee_compensation to authenticated;

-- statutory minimum wage (MiLoG) with effective dates; values to be verified before use
create table public.minimum_wage_rates (
  valid_from    date primary key,
  hourly_cents  int not null check (hourly_cents between 100 and 10000),
  source_note   text not null check (length(source_note) <= 300)
);
insert into public.minimum_wage_rates (valid_from, hourly_cents, source_note) values
  ('2025-01-01', 1282, 'Vierte Mindestlohnanpassungsverordnung (12,82 €) – vor Nutzung prüfen'),
  ('2026-01-01', 1390, 'Fünfte Mindestlohnanpassungsverordnung (13,90 €) – vor Nutzung prüfen'),
  ('2027-01-01', 1460, 'Fünfte Mindestlohnanpassungsverordnung (14,60 €) – vor Nutzung prüfen');

-- service-based commissions: prepared; only a preview, never added automatically
create table public.commission_agreements (
  id           uuid primary key default gen_random_uuid(),
  employee_id  uuid not null references public.employees (id) on delete cascade,
  valid_from   date not null,
  valid_to     date,
  basis        text not null default 'leistungen_katalogpreis' check (basis in ('leistungen_katalogpreis')),
  rate_bp      int not null check (rate_bp between 1 and 10000),         -- basis points of the basis (100 = 1 %)
  note         text check (note is null or length(note) <= 500),
  approved_by  uuid references auth.users (id) on delete set null,
  approved_at  timestamptz,
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  constraint commission_period check (valid_to is null or valid_to >= valid_from),
  constraint commission_no_overlap exclude using gist (employee_id with =, daterange(valid_from, coalesce(valid_to, 'infinity'::date), '[]') with &&)
);

create table public.payroll_settings (
  id                         boolean primary key default true check (id),
  dual_approval_required     boolean not null default true,
  single_admin_mode          boolean not null default false,
  single_admin_reason        text check (single_admin_reason is null or length(trim(single_admin_reason)) >= 10),
  single_admin_enabled_by    uuid references auth.users (id) on delete set null,
  single_admin_enabled_at    timestamptz,
  prorate_method             text not null default 'kalendertage' check (prorate_method in ('kalendertage')),
  hourly_pay_credited        boolean not null default true,   -- hourly: paid absences (Step-8 credits) are payable hours
  csv_mapping                jsonb not null default '[
    {"spalte":"Personalnummer","feld":"employee_ref"},{"spalte":"Name","feld":"name"},{"spalte":"Monat","feld":"month"},
    {"spalte":"Verguetungsart","feld":"pay_type"},{"spalte":"Stunden_Ist","feld":"worked_hours"},{"spalte":"Stunden_Gutschrift","feld":"credited_hours"},
    {"spalte":"Stunden_bezahlt","feld":"payable_hours"},{"spalte":"Grundverguetung","feld":"base_eur"},{"spalte":"Ueberstunden_Verguetung","feld":"overtime_eur"},
    {"spalte":"Zulagen_Brutto","feld":"gross_items_eur"},{"spalte":"Vorlaeufiges_Brutto","feld":"preliminary_gross_eur"},
    {"spalte":"Vorschuesse_netto","feld":"advances_eur"},{"spalte":"Abzuege_netto","feld":"deductions_eur"},{"spalte":"Hinweise","feld":"warnings"}]'::jsonb,
  constraint payroll_single_admin check (not single_admin_mode or single_admin_reason is not null),
  updated_at                 timestamptz not null default now(),
  updated_by                 uuid references auth.users (id) on delete set null
);
insert into public.payroll_settings (id) values (true);


-- -------------------------------------------------------------------------------------
-- 2. Payroll records (versioned), items, history
-- -------------------------------------------------------------------------------------
create type public.payroll_status as enum ('entwurf', 'in_pruefung', 'freigegeben', 'abgeschlossen', 'exportiert');
create type public.payroll_item_kind as enum (
  'leistungsbonus', 'provision', 'sonderzahlung', 'sonstige_zulage', 'korrektur_vorperiode',   -- gross side
  'vorschuss', 'abzug', 'sonstige_netto');                                                       -- net side (outside gross)

create table public.payroll_records (
  id                      uuid primary key default gen_random_uuid(),
  employee_id             uuid not null references public.employees (id) on delete cascade,
  month                   date not null check (extract(day from month) = 1),
  version                 int not null default 1,
  previous_id             uuid references public.payroll_records (id) on delete set null,
  status                  public.payroll_status not null default 'entwurf',
  pay_type                public.pay_type,
  compensation_ids        uuid[] not null default '{}',
  hourly_rate_cents       int,
  monthly_salary_cents    int,
  overtime_rate_cents     int,
  contract_seconds_month  int,
  scheduled_sec           bigint not null default 0,
  worked_sec              bigint not null default 0,
  credited_sec            bigint not null default 0,
  payable_sec             bigint not null default 0,
  approved_overtime_sec   bigint not null default 0,
  overtime_paid_sec       bigint not null default 0,
  balance_sec             bigint not null default 0,
  base_cents              bigint not null default 0,
  overtime_cents          bigint not null default 0,
  gross_items_cents       bigint not null default 0,
  preliminary_gross_cents bigint not null default 0,
  advances_cents          bigint not null default 0,
  deductions_cents        bigint not null default 0,
  other_net_cents         bigint not null default 0,
  calc_detail             jsonb not null default '{}'::jsonb,
  warnings                text[] not null default '{}',
  review_required         boolean not null default false,
  review_reason           text,
  account_closed_at       timestamptz,
  calculated_at           timestamptz,
  prepared_by             uuid references auth.users (id) on delete set null,
  submitted_by            uuid references auth.users (id) on delete set null,
  approved_by             uuid references auth.users (id) on delete set null,
  approved_at             timestamptz,
  second_approved_by      uuid references auth.users (id) on delete set null,
  second_approved_at      timestamptz,
  approval_note           text check (approval_note is null or length(approval_note) <= 500),
  finalized_by            uuid references auth.users (id) on delete set null,
  finalized_at            timestamptz,
  exported_by             uuid references auth.users (id) on delete set null,
  exported_at             timestamptz,
  released_by             uuid references auth.users (id) on delete set null,
  released_at             timestamptz,
  superseded_at           timestamptz,
  reopen_reason           text check (reopen_reason is null or length(reopen_reason) <= 500),
  created_at              timestamptz not null default now(),
  unique (employee_id, month, version)
);
create unique index payroll_records_current on public.payroll_records (employee_id, month) where superseded_at is null;

create table public.payroll_items (
  id                         uuid primary key default gen_random_uuid(),
  employee_id                uuid not null references public.employees (id) on delete cascade,
  month                      date not null check (extract(day from month) = 1),
  kind                       public.payroll_item_kind not null,
  amount_cents               bigint not null check (amount_cents <> 0 and abs(amount_cents) <= 10000000),
  reason                     text not null check (length(trim(reason)) between 5 and 500),
  legal_basis                text check (legal_basis is null or length(legal_basis) <= 500),
  needs_professional_review  boolean not null default false,
  visible_to_employee        boolean not null default true,
  internal_note              text check (internal_note is null or length(internal_note) <= 500),
  created_by                 uuid references auth.users (id) on delete set null,
  created_at                 timestamptz not null default now(),
  approved_by                uuid references auth.users (id) on delete set null,
  approved_at                timestamptz,
  approval_note              text check (approval_note is null or length(approval_note) <= 500),
  voided_at                  timestamptz,
  voided_by                  uuid references auth.users (id) on delete set null,
  void_reason                text check (void_reason is null or length(void_reason) <= 500),
  constraint payroll_items_sign check (kind not in ('leistungsbonus', 'provision', 'sonderzahlung', 'sonstige_zulage', 'vorschuss', 'abzug') or amount_cents > 0),
  constraint payroll_items_deduction_basis check (kind <> 'abzug' or length(trim(coalesce(legal_basis, ''))) >= 10)
);
create index payroll_items_month on public.payroll_items (employee_id, month);

create table public.payroll_events (
  id         bigint generated always as identity primary key,
  record_id  uuid references public.payroll_records (id) on delete cascade,
  item_id    uuid references public.payroll_items (id) on delete cascade,
  actor_id   uuid references auth.users (id) on delete set null,
  at         timestamptz not null default now(),
  action     text not null check (length(action) <= 40),
  note       text check (note is null or length(note) <= 500)
);

-- paid overtime is booked out of the time account (no double counting), see finalize_payroll
alter table public.working_time_adjustments drop constraint working_time_adjustments_kind_check;
alter table public.working_time_adjustments add constraint working_time_adjustments_kind_check
  check (kind in ('korrektur', 'freizeitausgleich', 'ueberstunden_freigabe', 'ueberstunden_ausgezahlt'));
alter table public.working_time_adjustments add constraint working_time_adjustments_payout check (kind <> 'ueberstunden_ausgezahlt' or seconds < 0);
create or replace function public.working_time_month(p_employee uuid, p_month date)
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
  select coalesce(sum(seconds) filter (where kind in ('korrektur', 'freizeitausgleich', 'ueberstunden_ausgezahlt')), 0),
         coalesce(sum(seconds) filter (where kind = 'ueberstunden_freigabe'), 0)
    into v_adj, v_ot from public.working_time_adjustments where employee_id = p_employee and month = v_m;
  select * into v_prev from public.working_time_accounts
   where employee_id = p_employee and month < v_m and status = 'abgeschlossen' order by month desc limit 1;
  select * into v_acc from public.working_time_accounts where employee_id = p_employee and month = v_m;
  v_avg_from := v_end - (s.averaging_weeks * 7 - 1);
  select coalesce(sum(extract(epoch from (coalesce(upper(x.eff_range), now()) - lower(x.eff_range))))::bigint, 0)
         - coalesce((select sum(extract(epoch from (coalesce(upper(b.eff_range), now()) - lower(b.eff_range))))::bigint
                       from public.attendance_breaks b join public.attendance_sessions x2 on x2.id = b.session_id
                      where b.voided_at is null and x2.voided_at is null and x2.employee_id = p_employee
                        and private.local_day(lower(x2.eff_range)) between v_avg_from and v_end), 0)
    into v_tot from public.attendance_sessions x
   where x.employee_id = p_employee and x.voided_at is null and private.local_day(lower(x.eff_range)) between v_avg_from and v_end;
  select count(*) into v_wd from generate_series(v_avg_from, v_end, interval '1 day') g(day) where extract(isodow from g.day) < 7;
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
-- 3. Guards
-- -------------------------------------------------------------------------------------
create function private.payroll_locked(p_employee uuid, p_month date)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.payroll_records r where r.employee_id = p_employee and r.month = p_month
                   and r.superseded_at is null and r.status <> 'entwurf')
$$;

-- finalized records: only export/release/supersede/review flags/person-reference nulling
create function private.guard_payroll_record()
returns trigger language plpgsql set search_path = '' as $$
declare v_free text[] := array['status', 'exported_by', 'exported_at', 'released_by', 'released_at', 'superseded_at', 'review_required', 'review_reason'];
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on' then return old; end if;
    raise exception 'Lohnvorbereitungen werden nie gelöscht.' using errcode = '42501';
  end if;
  if private.only_actor_nulled(to_jsonb(old), to_jsonb(new), array['prepared_by', 'submitted_by', 'approved_by', 'second_approved_by', 'finalized_by', 'exported_by', 'released_by']) then
    return new;
  end if;
  if coalesce(current_setting('app.payroll_write', true), '') <> 'on' then
    raise exception 'Änderungen nur über die Lohnvorbereitungs-Funktionen.' using errcode = '42501';
  end if;
  if old.status in ('abgeschlossen', 'exportiert') or old.superseded_at is not null then
    if (to_jsonb(new) - v_free) <> (to_jsonb(old) - v_free)
       or (new.status is distinct from old.status and not (old.status = 'abgeschlossen' and new.status = 'exportiert'))
       or (old.superseded_at is not null and new.superseded_at is distinct from old.superseded_at) then
      raise exception 'ABGESCHLOSSEN: Abgeschlossene Lohnvorbereitungen sind unveränderlich – bitte eine neue Version öffnen.' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
create trigger payroll_records_guard before update or delete on public.payroll_records for each row execute function private.guard_payroll_record();

-- items: change only while the month is in draft (or not prepared yet); never deleted
create function private.guard_payroll_item()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on' then return old; end if;
    raise exception 'Posten werden nicht gelöscht, sondern storniert.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and private.only_actor_nulled(to_jsonb(old), to_jsonb(new), array['created_by', 'approved_by', 'voided_by']) then
    return new;
  end if;
  if coalesce(current_setting('app.payroll_write', true), '') <> 'on' then
    raise exception 'Änderungen nur über die Lohnvorbereitungs-Funktionen.' using errcode = '42501';
  end if;
  if private.payroll_locked(new.employee_id, new.month) then
    raise exception 'GESPERRT: Die Lohnvorbereitung dieses Monats ist nicht mehr im Entwurf.' using errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' and (old.amount_cents <> new.amount_cents or old.kind <> new.kind or old.employee_id <> new.employee_id
                           or old.month <> new.month or old.reason <> new.reason or old.voided_at is not null) then
    raise exception 'Posten können nicht geändert werden – bitte stornieren und neu erfassen.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger payroll_items_guard before insert or update or delete on public.payroll_items for each row execute function private.guard_payroll_item();

create trigger payroll_events_immutable before update or delete on public.payroll_events
  for each row execute function private.guard_immutable_log();

-- finalized compensation used by payroll is never changed retroactively
create function private.guard_compensation_history()
returns trigger language plpgsql set search_path = '' as $$
declare v_last date;
begin
  if tg_op = 'UPDATE' and private.only_actor_nulled(to_jsonb(old), to_jsonb(new), array['created_by']) then return new; end if;
  select max(r.month) into v_last from public.payroll_records r
   where r.employee_id = old.employee_id and r.status in ('freigegeben', 'abgeschlossen', 'exportiert') and old.id = any(r.compensation_ids);
  if v_last is null then return case when tg_op = 'DELETE' then old else new end; end if;
  if tg_op = 'DELETE' then
    if coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on' then return old; end if;
    raise exception 'VERGUETUNG_VERWENDET: Diese Vergütung ist Grundlage abgeschlossener Lohnvorbereitungen.' using errcode = 'P0001';
  end if;
  if new.valid_to is not null and new.valid_to < (v_last + interval '1 month - 1 day')::date then
    raise exception 'VERGUETUNG_VERWENDET: Das Ende darf nicht vor einem bereits abgeschlossenen Monat liegen.' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger compensation_history_guard before update or delete on public.employee_compensation
  for each row execute function private.guard_compensation_history();

-- a reopened working-time account flags its payroll record for review
create function private.flag_payroll_on_reopen()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'abgeschlossen' and new.status = 'offen' then
    perform set_config('app.payroll_write', 'on', true);
    update public.payroll_records set review_required = true, review_reason = 'Zeitkonto wurde wieder geöffnet – Lohnvorbereitung prüfen'
     where employee_id = new.employee_id and month = new.month and superseded_at is null;
    perform set_config('app.payroll_write', '', true);
  end if;
  return null;
end $$;
create trigger working_time_accounts_payroll after update on public.working_time_accounts
  for each row execute function private.flag_payroll_on_reopen();


-- -------------------------------------------------------------------------------------
-- 4. Calculation
-- -------------------------------------------------------------------------------------
-- integer division with half-up rounding (non-negative numerators; signs handled by callers)
create function private.div_round(p_num bigint, p_den bigint)
returns bigint language sql immutable set search_path = '' as $$
  select case when p_num >= 0 then (p_num + p_den / 2) / p_den else -((-p_num + p_den / 2) / p_den) end
$$;

create function private.payroll_calc(p_employee uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_m      date := date_trunc('month', p_month)::date;
  v_end    date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_days   int  := extract(day from (date_trunc('month', p_month) + interval '1 month - 1 day'))::int;
  e        public.employees;
  acc      public.working_time_accounts;
  st       public.payroll_settings;
  c        record; d record;
  v_comp   uuid[] := '{}';
  v_type   public.pay_type; v_mixed boolean := false;
  v_base   bigint := 0; v_payable bigint := 0; v_uncovered int := 0;
  v_rate   int; v_salary int; v_ot_rate int; v_contract int;
  v_groups jsonb := '[]'::jsonb; v_sec bigint; v_cents bigint; v_cov int;
  v_min    int; v_minfail boolean := false;
  v_items  record; v_warn text[] := '{}';
begin
  select * into e from public.employees where id = p_employee;
  select * into acc from public.working_time_accounts where employee_id = p_employee and month = v_m;
  select * into st from public.payroll_settings;
  if acc.status is distinct from 'abgeschlossen' then v_warn := array_append(v_warn, 'ZEITKONTO_NICHT_ABGESCHLOSSEN'); end if;

  -- compensation versions overlapping the month, clipped to the employment period
  for c in
    select x.*, greatest(x.valid_from, v_m, coalesce(e.employment_start, v_m)) f,
           least(coalesce(x.valid_to, v_end), v_end, coalesce(e.employment_end, v_end)) t
      from public.employee_compensation x
     where x.employee_id = p_employee and x.valid_from <= v_end and coalesce(x.valid_to, v_end) >= v_m
     order by x.valid_from
  loop
    continue when c.t < c.f;
    v_comp := array_append(v_comp, c.id);
    if v_type is not null and v_type <> c.pay_type then v_mixed := true; end if;
    v_type := c.pay_type; v_ot_rate := c.overtime_rate_cents; v_contract := c.contract_seconds_month;
    v_cov := c.t - c.f + 1;
    if c.pay_type = 'festgehalt' then
      v_salary := c.monthly_salary_cents;
      -- calendar-day pro-rata (assumption, §23.5); full month = full salary
      v_cents := case when v_cov = v_days then c.monthly_salary_cents::bigint
                      else private.div_round(c.monthly_salary_cents::bigint * v_cov, v_days) end;
      if v_cov <> v_days then v_warn := array_append(v_warn, 'ANTEILIG'); end if;
      select coalesce(sum(x.net_sec + x.credited_sec), 0) into v_sec
        from public.attendance_days(p_employee, c.f, c.t) x;
      v_payable := v_payable + v_sec;
      v_base := v_base + v_cents;
      v_groups := v_groups || jsonb_build_object('von', c.f, 'bis', c.t, 'art', 'festgehalt', 'monatsgehalt_cents', c.monthly_salary_cents,
                                                 'tage', v_cov, 'monatstage', v_days, 'betrag_cents', v_cents);
      -- minimum-wage plausibility for fixed salaries: salary share / payable hours
      select m.hourly_cents into v_min from public.minimum_wage_rates m where m.valid_from <= c.t order by m.valid_from desc limit 1;
      if v_min is not null and v_sec > 0 and v_cents * 3600 < v_min::bigint * v_sec then v_minfail := true; end if;
    else
      v_rate := c.hourly_rate_cents;
      select coalesce(sum(x.net_sec + case when st.hourly_pay_credited then x.credited_sec else 0 end), 0) into v_sec
        from public.attendance_days(p_employee, c.f, c.t) x;
      v_cents := private.div_round(v_sec * c.hourly_rate_cents, 3600);
      v_payable := v_payable + v_sec;
      v_base := v_base + v_cents;
      v_groups := v_groups || jsonb_build_object('von', c.f, 'bis', c.t, 'art', 'stundenlohn', 'stundensatz_cents', c.hourly_rate_cents,
                                                 'sekunden', v_sec, 'betrag_cents', v_cents);
      select m.hourly_cents into v_min from public.minimum_wage_rates m where m.valid_from <= c.t order by m.valid_from desc limit 1;
      if v_min is not null and c.hourly_rate_cents < v_min then v_minfail := true; end if;
    end if;
  end loop;

  -- days of the employment in the month without any compensation
  select count(*) into v_uncovered from generate_series(greatest(v_m, coalesce(e.employment_start, v_m)), least(v_end, coalesce(e.employment_end, v_end)), interval '1 day') g(day)
   where not exists (select 1 from public.employee_compensation x where x.employee_id = p_employee and g.day::date between x.valid_from and coalesce(x.valid_to, 'infinity'::date));
  if array_length(v_comp, 1) is null then v_warn := array_append(v_warn, 'KEINE_VERGUETUNG');
  elsif v_uncovered > 0 then v_warn := array_append(v_warn, 'VERGUETUNG_UNVOLLSTAENDIG'); end if;
  if v_mixed then v_warn := array_append(v_warn, 'VERGUETUNGSART_GEWECHSELT'); end if;
  -- hourly: the paid seconds must equal the closed account (actual + credits per rule)
  if v_type = 'stundenlohn' and not v_mixed and v_uncovered = 0 and acc.status = 'abgeschlossen'
     and v_payable <> acc.worked_sec + (case when st.hourly_pay_credited then acc.credited_sec else 0 end) then
    v_warn := array_append(v_warn, 'ABWEICHUNG_ZEITKONTO');
  end if;
  if v_minfail then
    v_warn := array_append(v_warn, case when e.employment_type = 'ausbildung' then 'MINDESTLOHN_AUSNAHME_PRUEFEN' else 'MINDESTLOHN_UNTERSCHRITTEN' end);
  end if;
  if coalesce(acc.balance_sec, 0) < 0 and v_type = 'festgehalt' then v_warn := array_append(v_warn, 'NEGATIVER_SALDO_KEINE_KUERZUNG'); end if;
  if coalesce(acc.approved_overtime_sec, 0) > 0 and v_ot_rate is null then v_warn := array_append(v_warn, 'UEBERSTUNDEN_OHNE_VEREINBARUNG'); end if;

  select coalesce(sum(amount_cents) filter (where kind in ('leistungsbonus', 'provision', 'sonderzahlung', 'sonstige_zulage', 'korrektur_vorperiode')), 0) gross,
         coalesce(sum(amount_cents) filter (where kind = 'vorschuss'), 0) adv,
         coalesce(sum(amount_cents) filter (where kind = 'abzug'), 0) ded,
         coalesce(sum(amount_cents) filter (where kind = 'sonstige_netto'), 0) oth,
         count(*) filter (where approved_at is null) unapproved,
         bool_or(needs_professional_review) review
    into v_items from public.payroll_items where employee_id = p_employee and month = v_m and voided_at is null;
  if v_items.unapproved > 0 then v_warn := array_append(v_warn, 'POSTEN_UNGENEHMIGT'); end if;
  if coalesce(v_items.review, false) then v_warn := array_append(v_warn, 'FACHLICHE_PRUEFUNG'); end if;

  return jsonb_build_object(
    'pay_type', v_type, 'compensation_ids', to_jsonb(v_comp), 'hourly_rate_cents', v_rate, 'monthly_salary_cents', v_salary,
    'overtime_rate_cents', v_ot_rate, 'contract_seconds_month', v_contract,
    'scheduled_sec', coalesce(acc.scheduled_sec, 0), 'worked_sec', coalesce(acc.worked_sec, 0), 'credited_sec', coalesce(acc.credited_sec, 0),
    'payable_sec', v_payable, 'approved_overtime_sec', coalesce(acc.approved_overtime_sec, 0), 'balance_sec', coalesce(acc.balance_sec, 0),
    'account_closed_at', acc.closed_at,
    'base_cents', v_base, 'gross_items_cents', v_items.gross, 'advances_cents', v_items.adv, 'deductions_cents', v_items.ded,
    'other_net_cents', v_items.oth, 'groups', v_groups, 'warnings', to_jsonb(v_warn));
end $$;


-- -------------------------------------------------------------------------------------
-- 5. Workflow RPCs (payroll.manage; admins need MFA through has_permission)
-- -------------------------------------------------------------------------------------
create function private.require_payroll()
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_permission('payroll.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
end $$;

create function private.payroll_event(p_record uuid, p_item uuid, p_action text, p_note text default null)
returns void language sql volatile security definer set search_path = '' as $$
  insert into public.payroll_events (record_id, item_id, actor_id, action, note) values (p_record, p_item, (select auth.uid()), p_action, left(p_note, 500));
$$;

-- (re)calculate the current draft of one employee/month (creates it if missing)
create function public.prepare_payroll(p_employee uuid, p_month date)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_m   date := date_trunc('month', p_month)::date;
  v_r   public.payroll_records;
  j     jsonb;
  v_ot  bigint; v_otc bigint;
  v_id  uuid;
begin
  perform private.require_payroll();
  if p_employee = private.current_employee_id() then
    raise exception 'EIGENE_LOHNVORBEREITUNG: Die eigene Lohnvorbereitung erstellt eine andere berechtigte Person.' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('payroll:' || p_employee::text || ':' || v_m::text, 0));
  if not private.month_closed(p_employee, v_m) then
    raise exception 'ZEITKONTO_OFFEN: Lohnvorbereitung nur aus einem abgeschlossenen Arbeitszeitkonto.' using errcode = 'P0001';
  end if;
  select * into v_r from public.payroll_records where employee_id = p_employee and month = v_m and superseded_at is null for update;
  if found and v_r.status <> 'entwurf' then
    raise exception 'NICHT_IM_ENTWURF: Die Lohnvorbereitung ist bereits in Prüfung oder freigegeben.' using errcode = 'P0001';
  end if;
  j := private.payroll_calc(p_employee, v_m);
  -- paid overtime: keep the admin's choice, never more than the approved overtime of the month
  v_ot := least(coalesce(v_r.overtime_paid_sec, 0), (j ->> 'approved_overtime_sec')::bigint);
  if (j ->> 'overtime_rate_cents') is null then v_ot := 0; end if;
  v_otc := case when v_ot > 0 then private.div_round(v_ot * (j ->> 'overtime_rate_cents')::bigint, 3600) else 0 end;
  perform set_config('app.payroll_write', 'on', true);
  if v_r.id is null then
    insert into public.payroll_records (employee_id, month, prepared_by) values (p_employee, v_m, (select auth.uid())) returning id into v_id;
  else
    v_id := v_r.id;
  end if;
  update public.payroll_records set
    pay_type = (j ->> 'pay_type')::public.pay_type, compensation_ids = array(select jsonb_array_elements_text(j -> 'compensation_ids'))::uuid[],
    hourly_rate_cents = (j ->> 'hourly_rate_cents')::int, monthly_salary_cents = (j ->> 'monthly_salary_cents')::int,
    overtime_rate_cents = (j ->> 'overtime_rate_cents')::int, contract_seconds_month = (j ->> 'contract_seconds_month')::int,
    scheduled_sec = (j ->> 'scheduled_sec')::bigint, worked_sec = (j ->> 'worked_sec')::bigint, credited_sec = (j ->> 'credited_sec')::bigint,
    payable_sec = (j ->> 'payable_sec')::bigint, approved_overtime_sec = (j ->> 'approved_overtime_sec')::bigint, overtime_paid_sec = v_ot,
    balance_sec = (j ->> 'balance_sec')::bigint, base_cents = (j ->> 'base_cents')::bigint, overtime_cents = v_otc,
    gross_items_cents = (j ->> 'gross_items_cents')::bigint,
    preliminary_gross_cents = (j ->> 'base_cents')::bigint + v_otc + (j ->> 'gross_items_cents')::bigint,
    advances_cents = (j ->> 'advances_cents')::bigint, deductions_cents = (j ->> 'deductions_cents')::bigint, other_net_cents = (j ->> 'other_net_cents')::bigint,
    calc_detail = jsonb_build_object('gruppen', j -> 'groups'), warnings = array(select jsonb_array_elements_text(j -> 'warnings')),
    account_closed_at = (j ->> 'account_closed_at')::timestamptz, calculated_at = now(), prepared_by = (select auth.uid()),
    review_required = false, review_reason = null
  where id = v_id;
  perform set_config('app.payroll_write', '', true);
  perform private.payroll_event(v_id, null, 'berechnet', null);
  return v_id;
end $$;

-- all employees of a month with a closed account (skips with reason)
create function public.prepare_payroll_month(p_month date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_m date := date_trunc('month', p_month)::date;
  e record; v_done int := 0; v_skip jsonb := '[]'::jsonb;
begin
  perform private.require_payroll();
  for e in select x.id, x.first_name || ' ' || x.last_name nm from public.employees x
            where (x.employment_start is null or x.employment_start <= (v_m + interval '1 month - 1 day')::date)
              and (x.employment_end is null or x.employment_end >= v_m) order by x.last_name loop
    begin
      if e.id = private.current_employee_id() then
        v_skip := v_skip || jsonb_build_object('name', e.nm, 'grund', 'eigene Lohnvorbereitung');
      elsif not private.month_closed(e.id, v_m) then
        v_skip := v_skip || jsonb_build_object('name', e.nm, 'grund', 'Zeitkonto nicht abgeschlossen');
      elsif private.payroll_locked(e.id, v_m) then
        v_skip := v_skip || jsonb_build_object('name', e.nm, 'grund', 'bereits in Prüfung oder freigegeben');
      else
        perform public.prepare_payroll(e.id, v_m);
        v_done := v_done + 1;
      end if;
    exception when others then
      v_skip := v_skip || jsonb_build_object('name', e.nm, 'grund', regexp_replace(sqlerrm, '^[A-Z_]+:\s*', ''));
    end;
  end loop;
  return jsonb_build_object('vorbereitet', v_done, 'uebersprungen', v_skip);
end $$;

-- overtime to pay out this month (only with an overtime rate agreement; ≤ approved overtime)
create function public.set_payroll_overtime(p_id uuid, p_minutes int)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_r public.payroll_records;
begin
  perform private.require_payroll();
  select * into v_r from public.payroll_records where id = p_id and superseded_at is null for update;
  if not found or v_r.status <> 'entwurf' then raise exception 'NICHT_IM_ENTWURF: Nur im Entwurf änderbar.' using errcode = 'P0001'; end if;
  if v_r.overtime_rate_cents is null and p_minutes > 0 then raise exception 'KEINE_VEREINBARUNG: Keine Überstundenvergütung vereinbart.' using errcode = 'P0001'; end if;
  if p_minutes < 0 or p_minutes::bigint * 60 > v_r.approved_overtime_sec then
    raise exception 'UEBERSTUNDEN: Höchstens die freigegebenen Überstunden des Monats.' using errcode = 'P0001';
  end if;
  perform set_config('app.payroll_write', 'on', true);
  update public.payroll_records set overtime_paid_sec = p_minutes::bigint * 60 where id = p_id;
  perform set_config('app.payroll_write', '', true);
  perform public.prepare_payroll(v_r.employee_id, v_r.month);
end $$;

create function private.blocking_warnings(p_warn text[])
returns text[] language sql immutable set search_path = '' as $$
  select array(select w from unnest(p_warn) w where w in ('ZEITKONTO_NICHT_ABGESCHLOSSEN', 'KEINE_VERGUETUNG', 'VERGUETUNG_UNVOLLSTAENDIG', 'POSTEN_UNGENEHMIGT', 'ABWEICHUNG_ZEITKONTO'))
$$;

create function public.submit_payroll(p_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_r public.payroll_records;
begin
  perform private.require_payroll();
  select * into v_r from public.payroll_records where id = p_id and superseded_at is null;
  if not found or v_r.status <> 'entwurf' then raise exception 'NICHT_IM_ENTWURF: Nur Entwürfe können zur Prüfung gegeben werden.' using errcode = 'P0001'; end if;
  perform public.prepare_payroll(v_r.employee_id, v_r.month);          -- always submit the current calculation
  select * into v_r from public.payroll_records where id = p_id;
  if array_length(private.blocking_warnings(v_r.warnings), 1) > 0 then
    raise exception 'UNVOLLSTAENDIG: Bitte zuerst klären: %', array_to_string(private.blocking_warnings(v_r.warnings), ', ') using errcode = 'P0001';
  end if;
  perform set_config('app.payroll_write', 'on', true);
  update public.payroll_records set status = 'in_pruefung', submitted_by = (select auth.uid()) where id = p_id;
  perform set_config('app.payroll_write', '', true);
  perform private.payroll_event(p_id, null, 'zur_pruefung', null);
end $$;

-- approval with separation of duties; single-admin mode only when explicitly enabled
create function public.approve_payroll(p_id uuid, p_note text default null)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_r   public.payroll_records;
  st    public.payroll_settings;
  v_me  uuid := (select auth.uid());
  v_ack boolean := length(trim(coalesce(p_note, ''))) >= 10;
  v_single boolean;
begin
  perform private.require_payroll();
  select * into st from public.payroll_settings;
  select * into v_r from public.payroll_records where id = p_id and superseded_at is null for update;
  if not found or v_r.status <> 'in_pruefung' then raise exception 'NICHT_IN_PRUEFUNG: Nur geprüfte Vorbereitungen können freigegeben werden.' using errcode = 'P0001'; end if;
  if v_r.employee_id = private.current_employee_id() then
    raise exception 'EIGENE_LOHNVORBEREITUNG: Die eigene Lohnvorbereitung gibt eine andere Person frei.' using errcode = 'P0001';
  end if;
  if v_r.review_required then raise exception 'PRUEFUNG_ERFORDERLICH: %', v_r.review_reason using errcode = 'P0001'; end if;
  if (array['MINDESTLOHN_UNTERSCHRITTEN', 'MINDESTLOHN_AUSNAHME_PRUEFEN', 'FACHLICHE_PRUEFUNG'] && v_r.warnings) and not v_ack then
    raise exception 'BEGRUENDUNG: Hinweise (Mindestlohn/fachliche Prüfung) müssen mit einer Begründung bestätigt werden (mind. 10 Zeichen).' using errcode = 'P0001';
  end if;
  v_single := st.single_admin_mode and (v_me = v_r.prepared_by or v_me = v_r.submitted_by or v_me = v_r.approved_by);
  if v_single then
    if not private.mfa_ok() or not v_ack then
      raise exception 'EINZELFREIGABE: Im Ein-Personen-Modus sind MFA und eine Begründung (mind. 10 Zeichen) Pflicht.' using errcode = 'P0001';
    end if;
  elsif v_me = v_r.prepared_by or v_me = v_r.submitted_by then
    raise exception 'VIER_AUGEN: Freigabe durch eine andere Person als die vorbereitende.' using errcode = 'P0001';
  end if;
  perform set_config('app.payroll_write', 'on', true);
  perform set_config('app.audit_reason', coalesce(nullif(trim(p_note), ''), 'Freigabe'), true);
  if v_r.approved_by is null then
    update public.payroll_records set approved_by = v_me, approved_at = now(), approval_note = nullif(trim(p_note), ''),
           status = case when st.dual_approval_required and not v_single then 'in_pruefung'::public.payroll_status else 'freigegeben'::public.payroll_status end
     where id = p_id;
  else
    if v_me = v_r.approved_by and not v_single then raise exception 'VIER_AUGEN: Die zweite Freigabe erfolgt durch eine andere Person.' using errcode = 'P0001'; end if;
    update public.payroll_records set second_approved_by = v_me, second_approved_at = now(), status = 'freigegeben',
           approval_note = coalesce(approval_note || ' | ', '') || coalesce(nullif(trim(p_note), ''), '') where id = p_id;
  end if;
  perform set_config('app.payroll_write', '', true);
  perform private.payroll_event(p_id, null, case when v_single then 'freigabe_einzeln' else 'freigabe' end, p_note);
  return (select status::text from public.payroll_records where id = p_id);
end $$;

create function public.return_payroll_to_draft(p_id uuid, p_reason text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.require_payroll();
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'BEGRUENDUNG: Bitte eine Begründung angeben.' using errcode = 'P0001'; end if;
  perform set_config('app.payroll_write', 'on', true);
  update public.payroll_records set status = 'entwurf', submitted_by = null, approved_by = null, approved_at = null,
         second_approved_by = null, second_approved_at = null, approval_note = null
   where id = p_id and superseded_at is null and status in ('in_pruefung', 'freigegeben');
  if not found then raise exception 'Nicht möglich (nur aus Prüfung oder Freigabe).' using errcode = '22023'; end if;
  perform set_config('app.payroll_write', '', true);
  perform private.payroll_event(p_id, null, 'zurueck_in_entwurf', p_reason);
end $$;

-- finalize: immutable; paid overtime is booked out of the time account (next month)
create function public.finalize_payroll(p_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_r public.payroll_records; v_next date;
begin
  perform private.require_payroll();
  select * into v_r from public.payroll_records where id = p_id and superseded_at is null for update;
  if not found or v_r.status <> 'freigegeben' then raise exception 'NICHT_FREIGEGEBEN: Nur freigegebene Vorbereitungen können abgeschlossen werden.' using errcode = 'P0001'; end if;
  if v_r.employee_id = private.current_employee_id() then raise exception 'EIGENE_LOHNVORBEREITUNG: Nicht für die eigene Lohnvorbereitung.' using errcode = 'P0001'; end if;
  if v_r.review_required then raise exception 'PRUEFUNG_ERFORDERLICH: %', v_r.review_reason using errcode = 'P0001'; end if;
  if v_r.overtime_paid_sec > 0 then
    v_next := (v_r.month + interval '1 month')::date;
    if private.month_closed(v_r.employee_id, v_next) then
      raise exception 'FOLGEMONAT_GESCHLOSSEN: Vergütete Überstunden werden im Folgemonat ausgebucht – dieser ist bereits abgeschlossen.' using errcode = 'P0001';
    end if;
    insert into public.working_time_adjustments (employee_id, month, kind, seconds, reason, created_by)
    values (v_r.employee_id, v_next, 'ueberstunden_ausgezahlt', -v_r.overtime_paid_sec::int,
            'Überstunden vergütet – Lohnvorbereitung ' || to_char(v_r.month, 'MM/YYYY') || ' (v' || v_r.version || ')', (select auth.uid()));
  end if;
  perform set_config('app.payroll_write', 'on', true);
  update public.payroll_records set status = 'abgeschlossen', finalized_by = (select auth.uid()), finalized_at = now() where id = p_id;
  perform set_config('app.payroll_write', '', true);
  perform private.payroll_event(p_id, null, 'abgeschlossen', null);
end $$;

create function public.mark_payroll_exported(p_ids uuid[])
returns int language plpgsql volatile security definer set search_path = '' as $$
declare v_n int;
begin
  perform private.require_payroll();
  perform set_config('app.payroll_write', 'on', true);
  update public.payroll_records set status = 'exportiert', exported_by = (select auth.uid()), exported_at = now()
   where id = any(p_ids) and superseded_at is null and status = 'abgeschlossen';
  get diagnostics v_n = row_count;
  perform set_config('app.payroll_write', '', true);
  insert into public.payroll_events (record_id, actor_id, action) select x, (select auth.uid()), 'exportiert' from unnest(p_ids) x;
  return v_n;
end $$;

create function public.release_payroll(p_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.require_payroll();
  perform set_config('app.payroll_write', 'on', true);
  update public.payroll_records set released_by = (select auth.uid()), released_at = now()
   where id = p_id and superseded_at is null and status in ('abgeschlossen', 'exportiert') and released_at is null;
  if not found then raise exception 'Nur abgeschlossene, noch nicht freigegebene Vorbereitungen.' using errcode = '22023'; end if;
  perform set_config('app.payroll_write', '', true);
  perform private.payroll_event(p_id, null, 'fuer_mitarbeiter_freigegeben', null);
end $$;

-- controlled correction: new version (the finalized one stays unchanged)
create function public.reopen_payroll(p_id uuid, p_reason text)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_r public.payroll_records; v_new uuid;
begin
  perform private.require_payroll();
  if length(trim(coalesce(p_reason, ''))) < 10 then raise exception 'BEGRUENDUNG: Bitte eine Begründung angeben (mind. 10 Zeichen).' using errcode = 'P0001'; end if;
  select * into v_r from public.payroll_records where id = p_id and superseded_at is null for update;
  if not found or v_r.status not in ('abgeschlossen', 'exportiert') then
    raise exception 'Nur abgeschlossene Vorbereitungen können neu eröffnet werden.' using errcode = '22023';
  end if;
  if v_r.employee_id = private.current_employee_id() then raise exception 'EIGENE_LOHNVORBEREITUNG: Nicht für die eigene Lohnvorbereitung.' using errcode = 'P0001'; end if;
  perform set_config('app.payroll_write', 'on', true);
  update public.payroll_records set superseded_at = now() where id = p_id;
  insert into public.payroll_records (employee_id, month, version, previous_id, prepared_by, reopen_reason, overtime_paid_sec)
  values (v_r.employee_id, v_r.month, v_r.version + 1, v_r.id, (select auth.uid()), trim(p_reason), v_r.overtime_paid_sec)
  returning id into v_new;
  perform set_config('app.payroll_write', '', true);
  perform private.payroll_event(p_id, null, 'neu_eroeffnet', p_reason);
  if private.month_closed(v_r.employee_id, v_r.month) then perform public.prepare_payroll(v_r.employee_id, v_r.month); end if;
  return v_new;
end $$;

-- items: create (draft month only), approve (separation of duties), void
create function public.add_payroll_item(p jsonb)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_kind public.payroll_item_kind := (p ->> 'kind')::public.payroll_item_kind;
  v_emp  uuid := (p ->> 'employee_id')::uuid;
  v_id   uuid;
begin
  perform private.require_payroll();
  if v_emp = private.current_employee_id() then raise exception 'EIGENE_LOHNVORBEREITUNG: Keine Posten für sich selbst.' using errcode = 'P0001'; end if;
  if v_kind = 'provision' and not exists (select 1 from public.commission_agreements a where a.employee_id = v_emp and a.approved_at is not null
                                            and a.valid_from <= ((p ->> 'month')::date + interval '1 month - 1 day')::date
                                            and coalesce(a.valid_to, 'infinity'::date) >= (p ->> 'month')::date) then
    raise exception 'KEINE_PROVISIONSVEREINBARUNG: Provisionen nur mit freigegebener Provisionsvereinbarung.' using errcode = 'P0001';
  end if;
  perform set_config('app.payroll_write', 'on', true);
  insert into public.payroll_items (employee_id, month, kind, amount_cents, reason, legal_basis, needs_professional_review, visible_to_employee, internal_note, created_by)
  values (v_emp, date_trunc('month', (p ->> 'month')::date)::date, v_kind, (p ->> 'amount_cents')::bigint, trim(p ->> 'reason'),
          nullif(trim(p ->> 'legal_basis'), ''),
          v_kind in ('abzug', 'sonstige_netto', 'korrektur_vorperiode') or coalesce((p ->> 'needs_review')::boolean, false),
          coalesce((p ->> 'visible')::boolean, true), nullif(trim(p ->> 'internal_note'), ''), (select auth.uid()))
  returning id into v_id;
  perform set_config('app.payroll_write', '', true);
  perform private.payroll_event(null, v_id, 'posten_erfasst', p ->> 'reason');
  return v_id;
end $$;

create function public.approve_payroll_item(p_id uuid, p_note text default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_i public.payroll_items; st public.payroll_settings;
begin
  perform private.require_payroll();
  select * into st from public.payroll_settings;
  select * into v_i from public.payroll_items where id = p_id for update;
  if not found or v_i.voided_at is not null or v_i.approved_at is not null then raise exception 'Posten nicht gefunden oder bereits entschieden.' using errcode = '22023'; end if;
  if v_i.employee_id = private.current_employee_id() then raise exception 'EIGENE_LOHNVORBEREITUNG: Nicht für eigene Posten.' using errcode = 'P0001'; end if;
  if v_i.created_by = (select auth.uid()) then
    if not st.single_admin_mode or length(trim(coalesce(p_note, ''))) < 10 or not private.mfa_ok() then
      raise exception 'VIER_AUGEN: Posten gibt eine andere Person frei (oder Ein-Personen-Modus mit Begründung).' using errcode = 'P0001';
    end if;
  end if;
  perform set_config('app.payroll_write', 'on', true);
  update public.payroll_items set approved_by = (select auth.uid()), approved_at = now(), approval_note = nullif(trim(p_note), '') where id = p_id;
  perform set_config('app.payroll_write', '', true);
  perform private.payroll_event(null, p_id, 'posten_freigegeben', p_note);
end $$;

create function public.void_payroll_item(p_id uuid, p_reason text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.require_payroll();
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'BEGRUENDUNG: Bitte eine Begründung angeben.' using errcode = 'P0001'; end if;
  perform set_config('app.payroll_write', 'on', true);
  update public.payroll_items set voided_at = now(), voided_by = (select auth.uid()), void_reason = trim(p_reason) where id = p_id and voided_at is null;
  if not found then raise exception 'Posten nicht gefunden.' using errcode = '22023'; end if;
  perform set_config('app.payroll_write', '', true);
  perform private.payroll_event(null, p_id, 'posten_storniert', p_reason);
end $$;

create function public.approve_commission_agreement(p_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if not private.has_permission('commission.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  update public.commission_agreements set approved_by = (select auth.uid()), approved_at = now()
   where id = p_id and approved_at is null
     and (created_by is distinct from (select auth.uid()) or (select single_admin_mode from public.payroll_settings));
  if not found then raise exception 'VIER_AUGEN: Nicht gefunden, bereits freigegeben oder selbst angelegt.' using errcode = 'P0001'; end if;
end $$;

-- commission PREVIEW (never booked automatically): catalogue-price snapshots of completed appointments
create function public.commission_preview(p_employee uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_m date := date_trunc('month', p_month)::date; v_end date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  a public.commission_agreements; v_basis bigint; v_from int;
begin
  perform private.require_payroll();
  select * into a from public.commission_agreements x where x.employee_id = p_employee and x.approved_at is not null
     and x.valid_from <= v_end and coalesce(x.valid_to, 'infinity'::date) >= v_m order by x.valid_from desc limit 1;
  if not found then return jsonb_build_object('vereinbarung', false); end if;
  select coalesce(sum(s.price_cents), 0), count(*) filter (where s.price_is_from) into v_basis, v_from
    from public.appointments ap join public.appointment_services s on s.appointment_id = ap.id
   where ap.employee_id = p_employee and ap.status = 'completed' and private.local_day(ap.starts_at) between v_m and v_end and s.price_cents is not null;
  return jsonb_build_object('vereinbarung', true, 'satz_bp', a.rate_bp, 'basis_cents', v_basis, 'ab_preise', v_from,
    'vorschlag_cents', private.div_round(v_basis * a.rate_bp, 10000),
    'hinweis', 'Katalogpreise abgeschlossener Termine, kein Kassenumsatz. Nur Vorschlag – Buchung als Posten mit Freigabe.');
end $$;

-- staff: own, finalized AND released summaries only (no internal notes, no drafts)
create function public.my_payroll_summaries()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'month', r.month, 'version', r.version, 'pay_type', r.pay_type, 'hourly_rate_cents', r.hourly_rate_cents,
      'monthly_salary_cents', r.monthly_salary_cents, 'scheduled_sec', r.scheduled_sec, 'worked_sec', r.worked_sec,
      'credited_sec', r.credited_sec, 'payable_sec', r.payable_sec, 'overtime_paid_sec', r.overtime_paid_sec,
      'overtime_cents', r.overtime_cents, 'base_cents', r.base_cents, 'gross_items_cents', r.gross_items_cents,
      'preliminary_gross_cents', r.preliminary_gross_cents, 'advances_cents', r.advances_cents, 'deductions_cents', r.deductions_cents,
      'released_at', r.released_at,
      'items', coalesce((select jsonb_agg(jsonb_build_object('kind', i.kind, 'amount_cents', i.amount_cents, 'reason', i.reason) order by i.created_at)
                           from public.payroll_items i where i.employee_id = r.employee_id and i.month = r.month and i.voided_at is null
                            and i.approved_at is not null and i.visible_to_employee), '[]'::jsonb))
      order by r.month desc), '[]'::jsonb)
    from public.payroll_records r
   where r.employee_id = private.current_employee_id() and private.has_permission('payroll.view_own')
     and r.superseded_at is null and r.status in ('abgeschlossen', 'exportiert') and r.released_at is not null
$$;

-- sensitive exports are recorded
create function public.log_payroll_export(p_kind text, p_month date, p_employee uuid default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if not (private.has_permission('payroll.view')
          or (p_employee = private.current_employee_id() and private.has_permission('payroll.view_own'))) then
    raise exception 'Keine Berechtigung.' using errcode = '42501';
  end if;
  insert into audit.access_log (actor_id, action, table_name, record_id, detail)
  values ((select auth.uid()), 'payroll_export', 'public.payroll_records', p_employee::text, jsonb_build_object('art', left(p_kind, 40), 'monat', p_month));
end $$;


-- -------------------------------------------------------------------------------------
-- 6. Audit, RLS, grants
-- -------------------------------------------------------------------------------------
create trigger audit_payroll_settings after insert or update or delete on public.payroll_settings for each row execute function audit.capture();
create trigger payroll_settings_updated before update on public.payroll_settings for each row execute function private.set_updated_by();
create trigger audit_minimum_wage after insert or update or delete on public.minimum_wage_rates for each row execute function audit.capture();
create trigger audit_commission_agreements after insert or update or delete on public.commission_agreements for each row execute function audit.capture('note');
create trigger commission_created before insert on public.commission_agreements for each row execute function private.set_created_by();
create trigger audit_payroll_records after insert or update or delete on public.payroll_records for each row
  execute function audit.capture('hourly_rate_cents', 'monthly_salary_cents', 'overtime_rate_cents', 'base_cents', 'overtime_cents', 'gross_items_cents',
                                 'preliminary_gross_cents', 'advances_cents', 'deductions_cents', 'other_net_cents', 'calc_detail');
create trigger audit_payroll_items after insert or update or delete on public.payroll_items for each row
  execute function audit.capture('amount_cents', 'reason', 'legal_basis', 'internal_note', 'approval_note', 'void_reason');

alter table public.minimum_wage_rates     enable row level security;
alter table public.commission_agreements  enable row level security;
alter table public.payroll_settings       enable row level security;
alter table public.payroll_records        enable row level security;
alter table public.payroll_items          enable row level security;
alter table public.payroll_events         enable row level security;

create policy minimum_wage_read on public.minimum_wage_rates for select to authenticated using ((select private.has_permission('payroll.view')));
create policy minimum_wage_write on public.minimum_wage_rates for all to authenticated
  using ((select private.has_permission('payroll.manage'))) with check ((select private.has_permission('payroll.manage')));
create policy commission_read on public.commission_agreements for select to authenticated using ((select private.has_permission('payroll.view')));
create policy commission_insert on public.commission_agreements for insert to authenticated with check ((select private.has_permission('payroll.manage')));
create policy payroll_settings_read on public.payroll_settings for select to authenticated using ((select private.has_permission('payroll.view')));
create policy payroll_settings_update on public.payroll_settings for update to authenticated
  using ((select private.is_super_admin())) with check ((select private.is_super_admin()));
create policy payroll_records_read on public.payroll_records for select to authenticated using ((select private.has_permission('payroll.view')));
create policy payroll_items_read on public.payroll_items for select to authenticated using ((select private.has_permission('payroll.view')));
create policy payroll_events_read on public.payroll_events for select to authenticated using ((select private.has_permission('payroll.view')));

grant select on public.minimum_wage_rates, public.commission_agreements, public.payroll_settings, public.payroll_records,
  public.payroll_items, public.payroll_events to authenticated;
grant insert, update on public.minimum_wage_rates to authenticated;
grant insert (employee_id, valid_from, valid_to, basis, rate_bp, note) on public.commission_agreements to authenticated;
grant update (dual_approval_required, single_admin_mode, single_admin_reason, single_admin_enabled_by, single_admin_enabled_at,
              prorate_method, hourly_pay_credited, csv_mapping) on public.payroll_settings to authenticated;

revoke execute on function
  private.payroll_locked(uuid, date), private.guard_payroll_record(), private.guard_payroll_item(), private.guard_compensation_history(),
  private.flag_payroll_on_reopen(), private.div_round(bigint, bigint), private.payroll_calc(uuid, date), private.require_payroll(),
  private.payroll_event(uuid, uuid, text, text), private.blocking_warnings(text[]),
  public.prepare_payroll(uuid, date), public.prepare_payroll_month(date), public.set_payroll_overtime(uuid, int), public.submit_payroll(uuid),
  public.approve_payroll(uuid, text), public.return_payroll_to_draft(uuid, text), public.finalize_payroll(uuid), public.mark_payroll_exported(uuid[]),
  public.release_payroll(uuid), public.reopen_payroll(uuid, text), public.add_payroll_item(jsonb), public.approve_payroll_item(uuid, text),
  public.void_payroll_item(uuid, text), public.approve_commission_agreement(uuid), public.commission_preview(uuid, date),
  public.my_payroll_summaries(), public.log_payroll_export(text, date, uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.prepare_payroll(uuid, date), public.prepare_payroll_month(date), public.set_payroll_overtime(uuid, int), public.submit_payroll(uuid),
  public.approve_payroll(uuid, text), public.return_payroll_to_draft(uuid, text), public.finalize_payroll(uuid), public.mark_payroll_exported(uuid[]),
  public.release_payroll(uuid), public.reopen_payroll(uuid, text), public.add_payroll_item(jsonb), public.approve_payroll_item(uuid, text),
  public.void_payroll_item(uuid, text), public.approve_commission_agreement(uuid), public.commission_preview(uuid, date),
  public.my_payroll_summaries(), public.log_payroll_export(text, date, uuid)
to authenticated;
