-- =====================================================================================
-- Security + business-rule tests for migration 20261204130000_settings.sql
-- Same safety model as 0001: one transaction, ROLLBACK at the end, refuses to run when any
-- auth user exists, fictional fixtures only (@test.invalid).
-- Reference date for rule tests: p_now = 2027-01-05 10:00 Berlin (a Tuesday).
-- =====================================================================================
begin;

do $$
begin
  if exists (select 1 from auth.users) or exists (select 1 from public.profiles) then
    raise exception 'Abbruch: Die Datenbank enthält bereits Benutzer. Sicherheitstests laufen nur auf einer leeren Entwicklungs-/Testdatenbank.';
  end if;
end $$;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(87);

-- Fixtures: admin (a…11), staff (a…12) -------------------------------------------------
select set_config('request.jwt.claims', '', true);
insert into public.employees (id, first_name, last_name, email) values
  ('e0000000-0000-4000-8000-000000000011', 'Test', 'Leitung', 'admin2@test.invalid'),
  ('e0000000-0000-4000-8000-000000000012', 'Test', 'Staff',   'staff2@test.invalid');
insert into public.account_invitations (email, role, employee_id) values
  ('admin2@test.invalid', 'admin', 'e0000000-0000-4000-8000-000000000011'),
  ('staff2@test.invalid', 'staff', 'e0000000-0000-4000-8000-000000000012');
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000011', 'admin2@test.invalid'),
  ('a0000000-0000-4000-8000-000000000012', 'staff2@test.invalid');

-- -------------------------------------------------------------------------------------
-- S. Structure & grants (whole public schema, cumulative after Step 2)
-- -------------------------------------------------------------------------------------
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity),
  0::bigint, 'S1 RLS is enabled on every table in public');

select is((select count(*) from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'public'),
  0::bigint, 'S2 anon has no table-level privileges (column-level public reads only)');

-- S3/S9 are scoped to the Step-1+2 tables; the cumulative check for later tables lives in the
-- newest suite.
select set_eq(
  $$select distinct table_name::text collate "default" from information_schema.column_privileges
     where grantee = 'anon' and table_schema = 'public'
       and table_name in ('audience_booking_rules', 'booking_settings', 'business_settings', 'holiday_regions',
                          'locations', 'opening_exception_hours', 'opening_exceptions', 'opening_hours',
                          'public_holidays', 'walk_in_rules', 'employees', 'profiles', 'permissions',
                          'role_permissions', 'profile_permission_overrides', 'account_invitations')$$,
  $$values ('audience_booking_rules'), ('booking_settings'), ('business_settings'), ('holiday_regions'),
           ('locations'), ('opening_exception_hours'), ('opening_exceptions'), ('opening_hours'),
           ('public_holidays'), ('walk_in_rules')$$,
  'S3 anon can read exactly the approved business-information tables');

select is((select count(*) from information_schema.column_privileges
            where grantee = 'anon' and table_schema = 'public' and privilege_type <> 'SELECT'),
  0::bigint, 'S4 anon has read-only access (no insert/update/delete on any column)');

select is((select count(*) from information_schema.column_privileges
            where grantee = 'anon' and table_schema = 'public'
              and column_name in ('updated_by', 'created_by', 'created_at', 'updated_at', 'note')),
  0::bigint, 'S5 anon cannot read internal columns (who changed what, internal notes)');

select ok((select count(*) from information_schema.role_table_grants where grantee = 'service_role' and table_schema = 'public') = 0
      and (select count(*) from information_schema.column_privileges where grantee = 'service_role' and table_schema = 'public') = 0,
  'S6 service_role (secret key) still has no privileges in public');

select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'audit')
              and ((has_function_privilege('anon', p.oid, 'execute') and p.proname <> 'cv_upload_allowed') or (has_function_privilege('service_role', p.oid, 'execute') and p.proname not in ('auth_rate_limit_hit', 'submit_appointment_request', 'submit_job_application', 'finalize_job_application', 'claim_email_batch', 'complete_email')))),  -- Step-4 allow-list (0004)
  0::bigint, 'S7 anon and service_role cannot execute any function in public/private/audit');

select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'audit') and p.prosecdef
              and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')),
  0::bigint, 'S8 every SECURITY DEFINER function pins search_path');

select results_eq(
  $$select (table_name::text || ':' || privilege_type::text) collate "default" from information_schema.role_table_grants
     where grantee = 'authenticated' and table_schema = 'public'
       and table_name in ('account_invitations', 'audience_booking_rules', 'booking_settings', 'business_settings',
                          'employees', 'holiday_regions', 'locations', 'opening_exception_hours', 'opening_exceptions',
                          'opening_hours', 'permissions', 'profile_permission_overrides', 'profiles', 'public_holidays',
                          'role_permissions', 'walk_in_rules')
     order by (table_name::text || ':' || privilege_type::text) collate "C"$$,
  $$values ('account_invitations:SELECT'), ('audience_booking_rules:SELECT'), ('booking_settings:SELECT'),
           ('business_settings:SELECT'), ('employees:SELECT'), ('holiday_regions:SELECT'), ('locations:SELECT'),
           ('opening_exception_hours:DELETE'), ('opening_exception_hours:SELECT'),
           ('opening_exceptions:DELETE'), ('opening_exceptions:SELECT'),
           ('opening_hours:DELETE'), ('opening_hours:SELECT'), ('permissions:SELECT'),
           ('profile_permission_overrides:DELETE'), ('profile_permission_overrides:SELECT'), ('profiles:SELECT'),
           ('public_holidays:DELETE'), ('public_holidays:SELECT'),
           ('role_permissions:DELETE'), ('role_permissions:INSERT'), ('role_permissions:SELECT'),
           ('walk_in_rules:DELETE'), ('walk_in_rules:SELECT')$$,
  'S9 authenticated table privileges on Step-1+2 tables match the allow-list exactly');

-- -------------------------------------------------------------------------------------
-- B. Seed = src/content/data/business.ts (and forms/schemas.ts) — nothing invented
-- -------------------------------------------------------------------------------------
select results_eq(
  $$select weekday::int, opens::text collate "default", closes::text collate "default" from public.opening_hours order by weekday$$,
  $$values (2, '09:00:00', '19:00:00'), (3, '09:00:00', '19:00:00'), (4, '09:00:00', '19:00:00'),
           (5, '09:00:00', '19:00:00'), (6, '09:00:00', '18:00:00')$$,
  'B1 opening hours = business.ts (Di–Fr 09–19, Sa 09–18)');
select is((select count(*) from public.opening_hours where weekday in (1, 7)), 0::bigint, 'B2 Montag und Sonntag geschlossen');
select results_eq(
  $$select audience::text collate "default", weekday::int from public.walk_in_rules order by weekday$$,
  $$values ('herren', 5), ('herren', 6)$$,
  'B3 walk-in rule = business.ts (Herren Freitag + Samstag)');
select ok((select mode = 'REQUEST_ONLY' and not online_booking_active and approval_mode is null and cancellation_policy is null
             from public.booking_settings),
  'B4 booking mode REQUEST_ONLY, online booking inactive, approval/cancellation undecided (NULL)');
select ok((select request_min_lead_days = 0 and request_max_days_ahead = 90 and request_min_minutes_before_closing = 30
             from public.booking_settings),
  'B5 request rules = forms/schemas.ts (today … +90 days, start ≥ 30 min before closing)');
select ok((select online_min_notice_minutes is null and online_max_advance_days is null and online_slot_interval_min is null
             from public.booking_settings),
  'B6 online-booking rules not invented (NULL until the owner decides)');
select ok((select walk_in_enabled
                  and walk_in_title = 'Freitag & Samstag – Herren ohne Termin'
                  and walk_in_text = 'Freitags und samstags sind Herren auch ohne vorherige Terminvereinbarung herzlich willkommen. Einfach vorbeikommen – wir freuen uns auf Ihren Besuch!'
                  and walk_in_booking_notice = 'Für Herren vergeben wir freitags und samstags keine Termine – kommen Sie einfach ohne Anmeldung vorbei. Für einen festen Termin wählen Sie bitte Dienstag bis Donnerstag.'
             from public.booking_settings),
  'B7 walk-in texts = business.ts');
select ok((select name = 'Perfectly Hair by Gabriel' and short_name = 'Perfectly Hair' and tagline = 'Friseursalon · Wiesbaden'
                  and description = 'Friseursalon für Damen, Herren und Kinder in Wiesbaden – Rheinstraße 33.'
                  and bookings_enabled and owner_name is null and vat_id is null
             from public.business_settings),
  'B8 business info = business.ts (legal fields still NULL)');
select ok((select street = 'Rheinstraße 33' and postal_code = '65185' and city = 'Wiesbaden' and country = 'DE'
                  and phone_display = '0611 307674' and phone_e164 = '+49611307674' and email is null
                  and holiday_region = 'DE-HE' and closed_on_public_holidays is null and timezone = 'Europe/Berlin'
             from public.locations where is_default),
  'B9 location address/phone = business.ts, region Hessen, holiday closing unconfirmed (NULL)');
select is((select count(*) from public.audience_booking_rules where requests_enabled), 3::bigint,
  'B10 requests enabled for Herren, Damen and Kinder');
select is((select count(*) from public.public_holidays where region_code = 'DE-HE'), 60::bigint,
  'B11 Hessen statutory holidays 2026–2030 seeded (12 per year)');
select ok(exists (select 1 from public.public_holidays where date = '2027-03-26' and name = 'Karfreitag')
      and exists (select 1 from public.public_holidays where date = '2027-05-27' and name = 'Fronleichnam')
      and exists (select 1 from public.public_holidays where date = '2026-04-06' and name = 'Ostermontag')
      and exists (select 1 from public.public_holidays where date = '2030-06-10' and name = 'Pfingstmontag'),
  'B12 movable holidays computed correctly (Easter-based)');

-- -------------------------------------------------------------------------------------
-- P. Access control
-- -------------------------------------------------------------------------------------
set local role anon;
select is((select count(*) from public.opening_hours), 5::bigint, 'P1 anon can read opening hours');
select is((select name from public.business_settings), 'Perfectly Hair by Gabriel', 'P2 anon can read business info');
select throws_ok('select updated_by from public.booking_settings', '42501', null, 'P3 anon cannot read who changed settings');
select throws_ok('select note from public.opening_exceptions', '42501', null, 'P4 anon cannot read internal exception notes');
select throws_ok($$insert into public.opening_hours (weekday, opens, closes) values (1, '09:00', '12:00')$$,
  '42501', null, 'P5 anon cannot change opening hours');
select throws_ok('select * from public.employees', '42501', null, 'P6 anon still cannot read employees');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000012","role":"authenticated","aal":"aal1"}', true);
select is((select count(*) from public.booking_settings), 1::bigint, 'P7 staff can read booking settings');
select lives_ok($$update public.business_settings set tagline = 'gehackt'$$, 'P8 staff update attempt is filtered by RLS');
select throws_ok($$insert into public.opening_hours (weekday, opens, closes) values (1, '09:00', '12:00')$$,
  '42501', null, 'P9 staff cannot add opening hours');
reset role;
select is((select tagline from public.business_settings), 'Friseursalon · Wiesbaden', 'P10 business info unchanged after staff attempt');

-- staff with a per-user grant of settings.manage: needs MFA to write
insert into public.profile_permission_overrides (profile_id, permission, effect, reason)
values ('a0000000-0000-4000-8000-000000000012', 'settings.manage', 'grant', 'Vertretung Salonleitung (Test)');
set local role authenticated;
select throws_ok($$insert into public.walk_in_rules (audience, weekday) values ('damen', 2)$$,
  '42501', null, 'P11 delegated settings.manage without MFA cannot write');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000012","role":"authenticated","aal":"aal2"}', true);
select ok(private.has_permission('settings.manage') and private.mfa_ok(), 'P12 delegated settings.manage works with MFA');

-- admin without MFA
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000011","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$insert into public.opening_exceptions (starts_on, ends_on, kind, label) values ('2027-01-19', '2027-01-23', 'closed', 'Test')$$,
  '42501', null, 'P13 admin without MFA cannot change settings');

-- admin with MFA
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000011","role":"authenticated","aal":"aal2"}', true);
select lives_ok($$update public.opening_hours set closes = '13:00' where weekday = 2$$, 'P14 admin can shorten Tuesday to 09–13');
select lives_ok($$insert into public.opening_hours (weekday, opens, closes) values (2, '14:00', '19:00')$$,
  'P15 admin can add a second Tuesday interval 14–19 (lunch break 13–14)');
select throws_ok($$insert into public.opening_hours (weekday, opens, closes) values (2, '12:00', '15:00')$$,
  '23P01', null, 'P16 overlapping intervals are rejected');
select throws_ok($$insert into public.opening_hours (weekday, opens, closes) values (3, '19:00', '19:00')$$,
  '23514', null, 'P17 empty or reversed intervals are rejected');
select throws_ok($$insert into public.opening_hours (weekday, opens, closes) values (8, '09:00', '10:00')$$,
  '23514', null, 'P18 invalid weekdays are rejected');
select lives_ok($$insert into public.opening_exceptions (starts_on, ends_on, kind, label, note)
                  values ('2027-01-19', '2027-01-23', 'closed', 'Betriebsurlaub', 'intern (Test)')$$,
  'P19 admin can add a temporary closure (date range)');
select throws_ok($$insert into public.opening_exceptions (starts_on, ends_on, kind, label) values ('2027-01-22', '2027-01-25', 'closed', 'Doppelt')$$,
  '23P01', null, 'P20 overlapping exceptions are rejected');
select throws_ok($$insert into public.opening_exceptions (starts_on, ends_on, kind, label) values ('2027-03-01', '2027-03-02', 'special_hours', 'Mehrtägig')$$,
  '23514', null, 'P21 special hours must be a single day');
select throws_ok($$insert into public.opening_exception_hours (exception_id, opens, closes)
                   select id, '10:00', '12:00' from public.opening_exceptions where label = 'Betriebsurlaub'$$,
  '23514', null, 'P22 a closure cannot have opening times');
select lives_ok($$with e as (insert into public.opening_exceptions (starts_on, ends_on, kind, label)
                             values ('2027-02-02', '2027-02-02', 'special_hours', 'Sonderöffnung') returning id)
                  insert into public.opening_exception_hours (exception_id, opens, closes) select id, '10:00', '14:00' from e$$,
  'P23 admin can define special hours for one day');
select throws_ok($$update public.booking_settings set online_booking_active = true$$,
  '42501', null, 'P24 online booking engine cannot be switched on via the API');
select throws_ok($$update public.booking_settings set mode = 'ONLINE_ONLY'$$,
  '23514', null, 'P25 online modes are rejected while the engine is inactive (REQUEST_ONLY protected)');
select lives_ok($$update public.booking_settings set mode = 'DISABLED'$$, 'P26 admin can deactivate bookings');
select lives_ok($$update public.booking_settings set mode = 'REQUEST_ONLY'$$, 'P27 admin can reactivate REQUEST_ONLY');
select throws_ok($$insert into public.walk_in_rules (audience, weekday) values ('herren', 5)$$,
  '23505', null, 'P28 duplicate walk-in rules are rejected');
select lives_ok($$delete from public.public_holidays where date = '2027-05-27'$$, 'P29 statutory holiday delete attempt is filtered');
select lives_ok($$insert into public.public_holidays (region_code, date, name) values ('DE-HE', '2027-02-08', 'Rosenmontag (lokal, Test)')$$,
  'P30 admin can add a manual regional holiday');
reset role;
select ok(exists (select 1 from public.public_holidays where date = '2027-05-27'), 'P31 statutory holidays cannot be deleted');

-- -------------------------------------------------------------------------------------
-- A. Audit
-- -------------------------------------------------------------------------------------
select ok(exists (select 1 from audit.log where table_name = 'public.opening_hours' and action = 'update'
                   and 'closes' = any (changed_fields) and actor_id = 'a0000000-0000-4000-8000-000000000011'),
  'A1 opening-hours change is audited with actor');
select ok(exists (select 1 from audit.log where table_name = 'public.booking_settings' and 'mode' = any (changed_fields)
                   and new_data ->> 'mode' = 'DISABLED'),
  'A2 booking-mode change is audited');
select ok(exists (select 1 from audit.log where table_name = 'public.opening_exceptions' and action = 'insert'
                   and actor_id = 'a0000000-0000-4000-8000-000000000011'),
  'A3 exception insert is audited');
select is((select updated_by from public.opening_hours where weekday = 2 and opens = '09:00'),
  'a0000000-0000-4000-8000-000000000011'::uuid, 'A4 updated_by records the admin');

-- -------------------------------------------------------------------------------------
-- R. Business rules (server time passed explicitly; now = Tue 2027-01-05 10:00 Berlin)
-- -------------------------------------------------------------------------------------
select ok(private.is_walk_in_only(private.default_location_id(), 'herren', '2027-01-08'), 'R1 Herren Freitag = nur ohne Termin');
select ok(private.is_walk_in_only(private.default_location_id(), 'herren', '2027-01-09'), 'R2 Herren Samstag = nur ohne Termin');
select ok(not private.is_walk_in_only(private.default_location_id(), 'herren', '2027-01-07'), 'R3 Herren Donnerstag mit Termin');
select ok(not private.is_walk_in_only(private.default_location_id(), 'damen', '2027-01-08'), 'R4 Damen Freitag mit Termin');

select is(private.check_request(private.default_location_id(), 'herren', '2027-01-08', '10:00', '2027-01-05 10:00+01'),
  'WALK_IN_ONLY', 'R5 request for Herren on Friday is rejected (walk-in only)');
select is(private.check_request(private.default_location_id(), 'damen', '2027-01-08', '10:00', '2027-01-05 10:00+01'),
  null, 'R6 Damen Friday 10:00 is allowed');
select is(private.check_request(private.default_location_id(), 'kinder', '2027-01-09', '10:00', '2027-01-05 10:00+01'),
  null, 'R7 Kinder Saturday 10:00 is allowed');
select is(private.check_request(private.default_location_id(), 'damen', '2027-01-11', '10:00', '2027-01-05 10:00+01'),
  'CLOSED', 'R8 Monday is closed');
select is(private.check_request(private.default_location_id(), 'damen', '2027-01-09', '17:45', '2027-01-05 10:00+01'),
  'OUTSIDE_HOURS', 'R9 Saturday 17:45 too late (closes 18:00, needs 30 min)');
select is(private.check_request(private.default_location_id(), 'damen', '2027-01-09', '17:30', '2027-01-05 10:00+01'),
  null, 'R10 Saturday 17:30 is the latest allowed start');
select is(private.check_request(private.default_location_id(), 'damen', '2027-01-04', '10:00', '2027-01-05 10:00+01'),
  'DATE_IN_PAST', 'R11 past dates are rejected');
select is(private.check_request(private.default_location_id(), 'damen', '2027-04-06', '10:00', '2027-01-05 10:00+01'),
  'DATE_TOO_FAR', 'R12 more than 90 days ahead is rejected');
select is(private.check_request(private.default_location_id(), 'damen', '2027-01-05', '09:30', '2027-01-05 10:00+01'),
  'TIME_IN_PAST', 'R13 earlier time today is rejected (server time)');
select is(private.check_request(private.default_location_id(), 'damen', '2027-01-05', '10:30', '2027-01-05 10:00+01'),
  null, 'R14 later time today is allowed');
select is(private.check_request(private.default_location_id(), 'damen', '2027-01-12', '12:45', '2027-01-05 10:00+01'),
  'OUTSIDE_HOURS', 'R15 start too close to the lunch break is rejected');
select is(private.check_request(private.default_location_id(), 'damen', '2027-01-12', '14:00', '2027-01-05 10:00+01'),
  null, 'R16 start after the lunch break is allowed');
select is(private.check_request(private.default_location_id(), 'damen', '2027-01-20', '10:00', '2027-01-05 10:00+01'),
  'CLOSED', 'R17 temporary closure is respected');
select is(private.check_request(private.default_location_id(), 'damen', '2027-02-02', '10:00', '2027-01-05 10:00+01'),
  null, 'R18 special hours: 10:00 allowed');
select is(private.check_request(private.default_location_id(), 'damen', '2027-02-02', '13:45', '2027-01-05 10:00+01'),
  'OUTSIDE_HOURS', 'R19 special hours: 13:45 too late (special close 14:00)');
select is(private.check_request(private.default_location_id(), 'damen', '2027-05-27', '10:00', '2027-05-20 10:00+02'),
  'CLOSED', 'R20 public holiday (Fronleichnam) is closed while unconfirmed (fail-safe)');
select is(private.check_request(private.default_location_id(), 'damen', '2027-05-26', '10:00', '2027-05-20 10:00+02'),
  null, 'R21 the day before the holiday is open');
update public.locations set closed_on_public_holidays = false where is_default;
select is(private.check_request(private.default_location_id(), 'damen', '2027-05-27', '10:00', '2027-05-20 10:00+02'),
  null, 'R22 holiday closing is configurable per location');
update public.locations set closed_on_public_holidays = null where is_default;

-- DST: Tuesday 09:00 Berlin = 08:00 UTC in winter, 07:00 UTC in summer
select ok(not private.is_open(private.default_location_id(), '2027-03-23 07:59+00'), 'R23 winter: 08:59 Berlin closed');
select ok(private.is_open(private.default_location_id(), '2027-03-23 08:00+00'), 'R24 winter: 09:00 Berlin open');
select ok(not private.is_open(private.default_location_id(), '2027-03-30 06:59+00'), 'R25 summer: 08:59 Berlin closed');
select ok(private.is_open(private.default_location_id(), '2027-03-30 07:00+00'), 'R26 summer: 09:00 Berlin open');
select ok(not private.is_open(private.default_location_id(), '2027-03-30 11:30+00'), 'R27 lunch break 13:30 Berlin closed');

-- Global and per-audience switches
update public.business_settings set bookings_enabled = false;
select is(private.check_request(private.default_location_id(), 'damen', '2027-01-08', '10:00', '2027-01-05 10:00+01'),
  'BOOKINGS_DISABLED', 'R28 global switch disables all requests');
update public.business_settings set bookings_enabled = true;
update public.booking_settings set mode = 'DISABLED';
select is(private.check_request(private.default_location_id(), 'damen', '2027-01-08', '10:00', '2027-01-05 10:00+01'),
  'BOOKINGS_DISABLED', 'R29 location mode DISABLED disables requests');
update public.booking_settings set mode = 'REQUEST_ONLY';
update public.audience_booking_rules set requests_enabled = false where audience = 'kinder';
select is(private.check_request(private.default_location_id(), 'kinder', '2027-01-09', '10:00', '2027-01-05 10:00+01'),
  'AUDIENCE_DISABLED', 'R30 requests can be switched off per audience');
update public.booking_settings set walk_in_enabled = false;
select is(private.check_request(private.default_location_id(), 'herren', '2027-01-08', '10:00', '2027-01-05 10:00+01'),
  null, 'R31 walk-in rule is configurable (off → Herren Friday requestable)');

select * from finish();
rollback;
