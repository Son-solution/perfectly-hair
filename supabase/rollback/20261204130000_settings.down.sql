-- =====================================================================================
-- ROLLBACK for 20261204130000_settings.sql
-- Manual only (see 20261204120000_foundation.down.sql for the rules). Deletes all settings,
-- hours, exceptions, holidays and booking/walk-in rules. Step 1 objects stay intact.
-- Afterwards: npx supabase migration repair --status reverted 20261204130000 --remote=<url>
-- =====================================================================================
begin;

drop function if exists private.check_request(uuid, public.audience, date, time, timestamptz);
drop function if exists private.is_open(uuid, timestamptz);
drop function if exists private.opening_intervals(uuid, date);
drop function if exists private.is_walk_in_only(uuid, public.audience, date);

drop table if exists public.walk_in_rules;
drop table if exists public.audience_booking_rules;
drop table if exists public.booking_settings;
drop table if exists public.opening_exception_hours;
drop table if exists public.opening_exceptions;
drop table if exists public.opening_hours;
drop table if exists public.business_settings;

drop function if exists private.guard_exception_hours();
drop function if exists private.guard_exception_kind();
drop function if exists private.location_tz(uuid);

-- Step-1 table: restore the original policy and remove the added columns/grants.
drop policy if exists locations_select_public on public.locations;
drop policy if exists locations_update on public.locations;
create policy locations_update on public.locations for update to authenticated
  using ((select private.has_permission('settings.manage')))
  with check ((select private.has_permission('settings.manage')));
revoke select on public.locations from anon;
alter table public.locations
  drop column if exists closed_on_public_holidays,
  drop column if exists holiday_region,
  drop column if exists email,
  drop column if exists phone_e164,
  drop column if exists phone_display,
  drop column if exists country,
  drop column if exists city,
  drop column if exists postal_code,
  drop column if exists street;

drop table if exists public.public_holidays;
drop table if exists public.holiday_regions;
drop function if exists private.hessen_holidays(int);
drop function if exists private.easter_sunday(int);
drop function if exists private.set_updated_by();

drop type if exists public.exception_kind;
drop type if exists public.approval_mode;
drop type if exists public.booking_mode;

-- btree_gist is left installed (harmless; other steps use it).
commit;
