-- Rollback for 20261204190000_attendance.sql (Step 8).
-- Removes attendance, corrections, working-time accounts and settings. Run only on a database
-- without real attendance records (data is lost; records may be subject to retention duties).

drop function if exists public.attendance_retention_candidates(int);
drop function if exists public.attendance_board(date);
drop function if exists public.add_working_time_adjustment(uuid, date, text, int, text);
drop function if exists public.reopen_working_time_month(uuid, date, text);
drop function if exists public.close_working_time_month(uuid, date, text);
drop function if exists public.working_time_month(uuid, date);
drop function if exists public.attendance_days(uuid, date, date);
drop function if exists public.withdraw_attendance_correction(uuid);
drop function if exists public.decide_attendance_correction(uuid, boolean, text);
drop function if exists public.request_attendance_correction(jsonb);
drop function if exists private.apply_correction(public.attendance_corrections);
drop function if exists public.attendance_clock(text, uuid);
drop function if exists public.attendance_state(uuid);

-- notification events: back to the Step-7 definition
drop policy if exists notification_events_read on public.notification_events;
delete from public.notification_events where attendance_correction_id is not null;
alter table public.notification_events drop constraint notification_events_kind_check;
alter table public.notification_events drop column attendance_correction_id;
alter table public.notification_events add constraint notification_events_kind_check check (kind in (
  'appointment_requested', 'appointment_confirmed', 'appointment_rejected', 'appointment_rescheduled',
  'appointment_cancelled', 'appointment_assigned', 'application_received', 'application_status_changed'));
create policy notification_events_read on public.notification_events for select to authenticated
  using (case when application_id is not null then (select private.has_permission('applications.manage'))
              else (select private.has_permission('appointments.view_all'))
                   or recipient_employee_id = (select private.current_employee_id()) end);

select set_config('app.maintenance_cleanup', 'on', true);
drop table if exists public.working_time_adjustments;
drop table if exists public.working_time_account_events;
drop table if exists public.working_time_accounts;
alter table if exists public.attendance_sessions drop constraint if exists attendance_sessions_correction;
alter table if exists public.attendance_breaks drop constraint if exists attendance_breaks_correction;
drop table if exists public.attendance_corrections;
drop table if exists public.attendance_breaks;
drop table if exists public.attendance_sessions;
drop table if exists public.employee_time_profiles;
drop table if exists public.attendance_settings;

revoke update (credits_working_time) on public.absence_types from authenticated;
alter table public.absence_types drop column if exists credits_working_time;

drop function if exists private.can_see_attendance(uuid);
drop function if exists private.guard_correction();
drop function if exists private.guard_immutable_log();
drop function if exists private.check_session_breaks();
drop function if exists private.check_break_inside();
drop function if exists private.guard_attendance_row();
drop function if exists private.month_closed(uuid, date);
drop function if exists private.local_day(timestamptz);
