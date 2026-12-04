-- =====================================================================================
-- ROLLBACK for 20261204160000_staff.sql
-- Manual only (rules: 20261204120000_foundation.down.sql). Removes schedules, leave,
-- documents metadata, public profiles, compensation and history; restores the Step-1
-- employment_type check.
-- Storage buckets 'hr-documents' and 'employee-photos' CANNOT be removed with SQL (Supabase
-- blocks direct deletes): empty and delete them afterwards in the dashboard (Storage) or via
-- the Storage API. Their policies are dropped here, so nobody can access them meanwhile.
-- Afterwards: npx supabase migration repair --status reverted 20261204160000 --remote=<url>
-- =====================================================================================
begin;

drop policy if exists hr_documents_admin_all on storage.objects;
drop policy if exists hr_documents_own_shared on storage.objects;
drop policy if exists employee_photos_admin_all on storage.objects;
drop policy if exists employee_photos_read on storage.objects;

drop function if exists public.employee_accounts();
drop function if exists public.employee_schedule(uuid, date, date);
drop function if exists public.set_work_schedule(uuid, date, jsonb, text);
drop function if exists public.decide_leave(uuid, boolean, text);
drop function if exists public.cancel_leave(uuid, text);
drop function if exists public.record_absence(uuid, text, date, date, public.day_part, text, boolean);
drop function if exists public.request_leave(text, date, date, public.day_part, text);
drop function if exists private.insert_leave(uuid, text, date, date, public.day_part, text, public.leave_status, boolean);
drop function if exists public.leave_balance(uuid, int);
drop function if exists private.can_see_employee(uuid);
drop function if exists private.salon_today();
drop function if exists private.leave_days(uuid, date, date, public.day_part);
drop function if exists private.is_working_day(uuid, date);
drop function if exists private.salon_closed_on(uuid, date);
drop function if exists private.employee_shifts(uuid, date);

drop table if exists public.leave_requests, public.leave_adjustments, public.leave_entitlements, public.absence_types,
  public.schedule_exception_shifts, public.schedule_exceptions, public.work_schedule_shifts, public.work_schedules,
  public.employee_documents, public.employee_compensation, public.employee_public_profiles, public.employee_notes,
  public.employee_locations, public.employment_history;

drop trigger if exists employees_history on public.employees;
drop trigger if exists employees_home_location on public.employees;
drop trigger if exists employees_close_account on public.employees;
drop trigger if exists employees_sync_state on public.employees;
drop function if exists private.record_employment_history();
drop function if exists private.prevent_history_change();
drop function if exists private.ensure_home_location();
drop function if exists private.guard_employee_locations();
drop function if exists private.close_account_on_termination();
drop function if exists private.sync_employee_state();
drop function if exists private.guard_exception_shift();
drop function if exists private.storage_employee_id(text);
drop function if exists private.set_uploaded_by();

revoke update (employment_status, termination_reason, archived_at) on public.employees from authenticated;
alter table public.employees
  drop constraint if exists employees_terminated_has_end,
  drop constraint if exists employees_archive_only_terminated,
  drop constraint if exists employees_employment_type_fk,
  drop column if exists archived_by, drop column if exists archived_at,
  drop column if exists termination_reason, drop column if exists employment_status;
alter table public.employees add constraint employees_employment_type_check
  check (employment_type in ('vollzeit', 'teilzeit', 'minijob', 'aushilfe', 'ausbildung'));
drop table if exists public.employment_types;

drop type if exists public.document_kind;
drop type if exists public.pay_type;
drop type if exists public.day_part;
drop type if exists public.leave_status;
drop type if exists public.employment_status;

commit;
