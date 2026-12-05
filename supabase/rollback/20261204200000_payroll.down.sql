-- Rollback for 20261204200000_payroll.sql (Step 9).
-- Removes payroll preparation, items, history, settings, minimum-wage table and commission
-- agreements; restores the Step-8 adjustment kinds and working_time_month. Run only on a
-- database without real payroll records (payroll documents may be subject to retention duties).

drop function if exists public.log_payroll_export(text, date, uuid);
drop function if exists public.my_payroll_summaries();
drop function if exists public.commission_preview(uuid, date);
drop function if exists public.approve_commission_agreement(uuid);
drop function if exists public.void_payroll_item(uuid, text);
drop function if exists public.approve_payroll_item(uuid, text);
drop function if exists public.add_payroll_item(jsonb);
drop function if exists public.reopen_payroll(uuid, text);
drop function if exists public.release_payroll(uuid);
drop function if exists public.mark_payroll_exported(uuid[]);
drop function if exists public.finalize_payroll(uuid);
drop function if exists public.return_payroll_to_draft(uuid, text);
drop function if exists public.approve_payroll(uuid, text);
drop function if exists public.submit_payroll(uuid);
drop function if exists public.set_payroll_overtime(uuid, int);
drop function if exists public.prepare_payroll_month(date);
drop function if exists public.prepare_payroll(uuid, date);

drop trigger if exists working_time_accounts_payroll on public.working_time_accounts;
drop trigger if exists compensation_history_guard on public.employee_compensation;

select set_config('app.maintenance_cleanup', 'on', true);
drop table if exists public.payroll_events;
drop table if exists public.payroll_items;
drop table if exists public.payroll_records;
drop table if exists public.payroll_settings;
drop table if exists public.commission_agreements;
drop table if exists public.minimum_wage_rates;
drop type if exists public.payroll_item_kind;
drop type if exists public.payroll_status;

delete from public.working_time_adjustments where kind = 'ueberstunden_ausgezahlt';
alter table public.working_time_adjustments drop constraint if exists working_time_adjustments_payout;
alter table public.working_time_adjustments drop constraint working_time_adjustments_kind_check;
alter table public.working_time_adjustments add constraint working_time_adjustments_kind_check
  check (kind in ('korrektur', 'freizeitausgleich', 'ueberstunden_freigabe'));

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
  select coalesce(sum(seconds) filter (where kind in ('korrektur', 'freizeitausgleich')), 0),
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

revoke insert (contract_seconds_month, overtime_rate_cents, agreement_reference) on public.employee_compensation from authenticated;
alter table public.employee_compensation drop column if exists agreement_reference;
alter table public.employee_compensation drop column if exists overtime_rate_cents;
alter table public.employee_compensation drop column if exists contract_seconds_month;

drop function if exists private.blocking_warnings(text[]);
drop function if exists private.payroll_event(uuid, uuid, text, text);
drop function if exists private.require_payroll();
drop function if exists private.payroll_calc(uuid, date);
drop function if exists private.div_round(bigint, bigint);
drop function if exists private.flag_payroll_on_reopen();
drop function if exists private.guard_compensation_history();
drop function if exists private.guard_payroll_item();
drop function if exists private.guard_payroll_record();
drop function if exists private.payroll_locked(uuid, date);
