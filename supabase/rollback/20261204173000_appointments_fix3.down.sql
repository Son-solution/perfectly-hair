-- ROLLBACK for 20261204173000_appointments_fix3.sql (only without data): restore the previous slot expression.
begin;
alter table public.appointments drop constraint appt_no_overlap;
alter table public.appointments drop column slot;
alter table public.appointments add column slot tstzrange generated always as (tstzrange(starts_at, ends_at, '[)')) stored;
alter table public.appointments add constraint appt_no_overlap exclude using gist (employee_id with =, slot with &&) where (status = 'confirmed');
commit;
