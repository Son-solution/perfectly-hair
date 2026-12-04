-- =====================================================================================
-- Phase 5B · Step 6c · Fix: appointments.slot was tstzrange(NULL, NULL) = an UNBOUNDED range for
-- requests without a time (no functional effect, the exclusion constraint covers confirmed
-- appointments only, which always have times). Now NULL without times. Found by suite 0006.
-- The table holds no data; column + constraint are recreated with the same semantics.
-- =====================================================================================
alter table public.appointments drop constraint appt_no_overlap;
alter table public.appointments drop column slot;
alter table public.appointments add column slot tstzrange
  generated always as (case when starts_at is null or ends_at is null then null else tstzrange(starts_at, ends_at, '[)') end) stored;
alter table public.appointments add constraint appt_no_overlap
  exclude using gist (employee_id with =, slot with &&) where (status = 'confirmed');
