-- =====================================================================================
-- Security + business-rule tests for migration 20261204140000_catalogue.sql
-- Same safety model as 0001/0002: one transaction, ROLLBACK, refuses to run when any auth
-- user exists, fictional fixtures only (@test.invalid).
-- Seed values below are the ones in src/content/data/catalogue.ts; the separate script
-- supabase/scripts/verify-catalogue.mjs compares the live tables with that file directly.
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

select plan(80);

-- Fixtures: admin (a…21), staff (a…22) -------------------------------------------------
select set_config('request.jwt.claims', '', true);
insert into public.employees (id, first_name, last_name, email, phone) values
  ('e0000000-0000-4000-8000-000000000021', 'Test', 'Leitung', 'admin3@test.invalid', '0611 000 0021'),
  ('e0000000-0000-4000-8000-000000000022', 'Test', 'Staff',   'staff3@test.invalid', '0611 000 0022');
insert into public.account_invitations (email, role, employee_id) values
  ('admin3@test.invalid', 'admin', 'e0000000-0000-4000-8000-000000000021'),
  ('staff3@test.invalid', 'staff', 'e0000000-0000-4000-8000-000000000022');
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000021', 'admin3@test.invalid'),
  ('a0000000-0000-4000-8000-000000000022', 'staff3@test.invalid');

-- -------------------------------------------------------------------------------------
-- S. Structure & cumulative grants (whole public schema after Step 3)
-- -------------------------------------------------------------------------------------
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity),
  0::bigint, 'S1 RLS is enabled on every table in public');
select is((select count(*) from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'public'),
  0::bigint, 'S2 anon has no table-level privileges');
select set_eq(
  $$select distinct table_name::text collate "default" from information_schema.column_privileges
     where grantee = 'anon' and table_schema = 'public' and table_name not in ('absence_types', 'employee_compensation', 'employee_documents', 'employee_locations', 'employee_notes', 'employee_public_profiles', 'employment_history', 'employment_types', 'leave_adjustments', 'leave_entitlements', 'leave_requests', 'schedule_exception_shifts', 'schedule_exceptions', 'work_schedule_shifts', 'work_schedules') and table_name not in ('recruitment_settings', 'job_vacancies', 'job_applications', 'job_application_notes', 'job_application_events') and table_name not in ('site_content', 'media_assets')$$,
  $$values ('audience_booking_rules'), ('booking_settings'), ('business_settings'), ('holiday_regions'),
           ('locations'), ('opening_exception_hours'), ('opening_exceptions'), ('opening_hours'),
           ('public_holidays'), ('walk_in_rules'), ('service_categories'), ('services'), ('service_prices')$$,
  'S3 anon can read exactly the approved public tables (Steps 1–3; cumulative: newest suite)');
select is((select count(*) from information_schema.column_privileges
            where grantee = 'anon' and table_schema = 'public' and privilege_type <> 'SELECT'),
  0::bigint, 'S4 anon is read-only everywhere');
-- public_holidays.source (statutory/manual) is public by design (Step 2); services.source
-- (internal provenance flyer/salon) is not.
select is((select count(*) from information_schema.column_privileges
            where grantee = 'anon' and table_schema = 'public'
              and (column_name in ('updated_by', 'created_by', 'created_at', 'updated_at', 'note', 'archived_at', 'changed_by')
                   or (table_name = 'services' and column_name = 'source'))),
  0::bigint, 'S5 anon cannot read internal columns');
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
     where grantee = 'authenticated' and table_schema = 'public' and table_name not in ('absence_types', 'employee_compensation', 'employee_documents', 'employee_locations', 'employee_notes', 'employee_public_profiles', 'employment_history', 'employment_types', 'leave_adjustments', 'leave_entitlements', 'leave_requests', 'schedule_exception_shifts', 'schedule_exceptions', 'work_schedule_shifts', 'work_schedules') and table_name not in ('customers', 'customer_notes', 'appointments', 'appointment_services', 'appointment_events', 'notification_events') and table_name not in ('recruitment_settings', 'job_vacancies', 'job_applications', 'job_application_notes', 'job_application_events') and table_name not in ('attendance_settings', 'employee_time_profiles', 'attendance_sessions', 'attendance_breaks', 'attendance_corrections', 'working_time_accounts', 'working_time_account_events', 'working_time_adjustments') and table_name not in ('minimum_wage_rates', 'commission_agreements', 'payroll_settings', 'payroll_records', 'payroll_items', 'payroll_events') and table_name not in ('notifications', 'notification_preferences', 'communication_settings', 'conversations', 'conversation_members', 'messages', 'announcements', 'announcement_recipients', 'email_settings', 'email_outbox') and table_name not in ('retention_settings', 'privacy_notice_versions', 'work_schedule_breaks', 'schedule_exception_breaks', 'site_content', 'site_content_versions', 'media_assets')
     order by (table_name::text || ':' || privilege_type::text) collate "C"$$,
  $$values ('account_invitations:SELECT'), ('audience_booking_rules:SELECT'), ('booking_settings:SELECT'),
           ('business_settings:SELECT'), ('employee_services:DELETE'), ('employee_services:SELECT'),
           ('employees:SELECT'), ('holiday_regions:SELECT'), ('locations:SELECT'),
           ('opening_exception_hours:DELETE'), ('opening_exception_hours:SELECT'),
           ('opening_exceptions:DELETE'), ('opening_exceptions:SELECT'),
           ('opening_hours:DELETE'), ('opening_hours:SELECT'), ('permissions:SELECT'),
           ('profile_permission_overrides:DELETE'), ('profile_permission_overrides:SELECT'), ('profiles:SELECT'),
           ('public_holidays:DELETE'), ('public_holidays:SELECT'),
           ('role_permissions:DELETE'), ('role_permissions:INSERT'), ('role_permissions:SELECT'),
           ('service_categories:SELECT'), ('service_price_history:SELECT'),
           ('service_prices:DELETE'), ('service_prices:SELECT'), ('services:SELECT'),
           ('walk_in_rules:DELETE'), ('walk_in_rules:SELECT')$$,
  'S9 authenticated table privileges (Steps 1–3) match the allow-list exactly');
select is((select count(*) from information_schema.columns
            where table_schema = 'public' and data_type in ('real', 'double precision', 'money')),
  0::bigint, 'S10 no floating-point or money columns anywhere in public');
select is((select count(*) from information_schema.columns
            where table_schema = 'public' and table_name in ('service_prices', 'service_price_history')
              and column_name like '%cents' and data_type <> 'integer'),
  0::bigint, 'S11 all price columns are integer cents');

-- -------------------------------------------------------------------------------------
-- B. Seed = catalogue.ts
-- -------------------------------------------------------------------------------------
select is((select count(*) from public.services), 19::bigint, 'B1 19 services');
select results_eq(
  $$select id::text collate "default", name::text collate "default", sort_order from public.services order by sort_order$$,
  $$values ('haarschnitt', 'Haarschnitt', 1), ('haarschnitt-schere', 'Haarschnitt mit Schere oder Kartenzahlung', 2),
           ('bartrasur', 'Bartrasur', 3), ('cut-and-go', 'Cut & go', 4),
           ('waschen-schneiden-foehnen', 'Waschen / Schneiden / Föhnen', 5), ('waschen-foehnen', 'Waschen / Föhnen', 6),
           ('waschen-legen', 'Waschen / Legen', 7), ('waschen-styling', 'Waschen & Stylen', 8), ('faerben', 'Färben', 9),
           ('toenung', 'Tönung', 10), ('folienstraehnen', 'Foliensträhnen', 11), ('kammstraehnen', 'Kammsträhnen', 12),
           ('conditioner', 'Conditioner', 13), ('dauerwelle', 'Dauerwelle', 14),
           ('augenbrauen-zupfen', 'Augenbrauen zupfen', 15), ('augenbrauen-faerben', 'Augenbrauen färben', 16),
           ('wimpern-faerben', 'Wimpern färben', 17), ('kinderhaarschnitt-jungen', 'Kinderhaarschnitt Jungen', 18),
           ('kinderhaarschnitt-maedchen', 'Kinderhaarschnitt Mädchen (bis 13 Jahre)', 19)$$,
  'B2 service ids, names and order = catalogue.ts');
select ok((select bool_and(status = 'active' and is_visible and is_bookable and source = 'flyer' and archived_at is null)
             from public.services),
  'B3 all services active, visible, bookable, source flyer');
select results_eq(
  $$select id::text collate "default", description::text collate "default" from public.services where description is not null$$,
  $$values ('augenbrauen-zupfen', 'Herren: mit Faden.')$$,
  'B4 descriptions = catalogue.ts (only Augenbrauen zupfen has one)');
select is((select count(*) from public.service_prices), 22::bigint, 'B5 22 audience prices (no rows for audiences not offered)');
select results_eq(
  $$select sp.service_id::text collate "default", sp.audience::text collate "default", sp.price_cents, sp.price_is_from,
           sp.price_kurz_cents, sp.price_mittel_cents, sp.price_lang_cents
      from public.service_prices sp join public.services s on s.id = sp.service_id
     order by s.sort_order, sp.audience::text collate "C"$$,
  $$values ('haarschnitt', 'herren', 2500, true, null::int, null::int, null::int),
           ('haarschnitt-schere', 'herren', 2900, true, null, null, null),
           ('bartrasur', 'herren', 1500, true, null, null, null),
           ('cut-and-go', 'damen', 3300, false, 3300, 3600, 3900),
           ('waschen-schneiden-foehnen', 'damen', 4700, false, 4700, 5200, 5900),
           ('waschen-foehnen', 'damen', 2800, false, 2800, 3200, 3700),
           ('waschen-legen', 'damen', 2800, false, 2800, 3200, 3700),
           ('waschen-styling', 'herren', 1000, false, null, null, null),
           ('faerben', 'damen', 4800, false, 4800, 5500, 7300),
           ('faerben', 'herren', 2900, true, null, null, null),
           ('toenung', 'damen', 4900, false, 4900, 5200, 5800),
           ('folienstraehnen', 'damen', 5800, true, 5800, 6700, 9100),
           ('kammstraehnen', 'damen', 2500, false, 2500, 3000, null),
           ('conditioner', 'damen', 400, true, null, null, null),
           ('dauerwelle', 'damen', 6200, true, 6200, 6700, 7500),
           ('dauerwelle', 'herren', 4500, true, null, null, null),
           ('augenbrauen-zupfen', 'damen', 1000, false, null, null, null),
           ('augenbrauen-zupfen', 'herren', 1000, true, null, null, null),
           ('augenbrauen-faerben', 'damen', 1000, false, null, null, null),
           ('wimpern-faerben', 'damen', 1200, false, null, null, null),
           ('kinderhaarschnitt-jungen', 'kinder', 2000, true, null, null, null),
           ('kinderhaarschnitt-maedchen', 'kinder', 2800, true, null, null, null)$$,
  'B6 every price, "ab" flag and length price = catalogue.ts');
select is((select count(*) from public.service_prices where duration_min is not null), 0::bigint,
  'B7 durations not invented (all NULL, unknown in catalogue.ts)');
select ok((select bool_and(currency = 'EUR' and location_id is null) from public.service_prices),
  'B8 all prices in EUR, valid for all locations');
select is((select count(*) from public.service_prices where price_kurz_cents is not null or price_mittel_cents is not null or price_lang_cents is not null),
  9::bigint, 'B9 hair-length pricing only where the price list has it (9 Damen services)');
select ok((select price_lang_cents is null and price_cents = 2500 from public.service_prices where service_id = 'kammstraehnen'),
  'B10 a single length can be "not offered" (Kammsträhnen lang)');
select results_eq(
  $$select id::text collate "default", label::text collate "default", numeral::text collate "default", sort_order,
           jsonb_array_length(principles) from public.service_categories order by sort_order$$,
  $$values ('herren', 'Herren', '01', 1, 3), ('damen', 'Damen', '02', 2, 3), ('kinder', 'Kinder', '03', 3, 3)$$,
  'B11 categories = catalogue.ts');
select is((select intro from public.service_categories where id = 'damen'),
  'Ein Haarschnitt, der zu Ihnen passt – zu Ihrem Gesicht, Ihrem Alltag und Ihrem Stil. Wir hören zu, beraten ehrlich und arbeiten mit Ruhe und Präzision.',
  'B12 category texts preserved verbatim');
select is((select count(*) from public.service_price_history where valid_to is null), 22::bigint,
  'B13 every seeded price has an open history version');
select is((select count(*) from public.employee_services), 0::bigint, 'B14 no employee assignments (none in catalogue.ts)');

-- -------------------------------------------------------------------------------------
-- P. Access control
-- -------------------------------------------------------------------------------------
set local role anon;
select is((select count(*) from public.services), 19::bigint, 'P1 anon sees the 19 active, visible services');
select is((select count(*) from public.service_prices), 22::bigint, 'P2 anon sees their prices');
select is((select count(*) from public.service_categories), 3::bigint, 'P3 anon sees the visible categories');
select throws_ok('select * from public.service_price_history', '42501', null, 'P4 anon cannot read the price history');
select throws_ok('select * from public.employee_services', '42501', null, 'P5 anon cannot read employee assignments');
select throws_ok('select updated_by from public.services', '42501', null, 'P6 anon cannot read who changed a service');
select throws_ok($$update public.service_prices set price_cents = 1 where service_id = 'haarschnitt'$$,
  '42501', null, 'P7 anon cannot change prices');
reset role;

update public.services set is_visible = false where id = 'conditioner';
set local role anon;
select is((select count(*) from public.services), 18::bigint, 'P8 a hidden service disappears for the public');
select is((select count(*) from public.service_prices), 21::bigint, 'P9 … and so do its prices');
reset role;
update public.services set is_visible = true where id = 'conditioner';

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000022","role":"authenticated","aal":"aal1"}', true);
select lives_ok($$update public.service_prices set price_cents = 1 where service_id = 'haarschnitt'$$, 'P10 staff price change is filtered by RLS');
select throws_ok($$insert into public.services (id, name, sort_order) values ('x-test', 'Test', 99)$$,
  '42501', null, 'P11 staff cannot create services');
select is((select count(*) from public.service_price_history), 0::bigint, 'P12 staff see no price history (RLS)');
reset role;
select is((select price_cents from public.service_prices where service_id = 'haarschnitt'), 2500, 'P13 price unchanged after staff attempt');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000021","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$insert into public.services (id, name, sort_order) values ('x-test', 'Test', 99)$$,
  '42501', null, 'P14 admin without MFA cannot change the catalogue');

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000021","role":"authenticated","aal":"aal2"}', true);
select lives_ok($$update public.service_prices set price_cents = 2700 where service_id = 'haarschnitt' and audience = 'herren'$$,
  'P15 admin with MFA can change a price');
select throws_ok($$update public.service_prices set price_cents = -100 where service_id = 'bartrasur'$$,
  '23514', null, 'P16 negative prices are rejected');
select throws_ok($$update public.service_prices set price_cents = 100001 where service_id = 'bartrasur'$$,
  '23514', null, 'P17 prices above 1000 € are rejected');
select throws_ok($$update public.service_prices set duration_min = 3 where service_id = 'bartrasur'$$,
  '23514', null, 'P18 implausible durations are rejected');
select lives_ok($$update public.service_prices set duration_min = 30 where service_id = 'bartrasur'$$,
  'P19 a duration can be configured');
select throws_ok($$update public.service_prices set price_cents = 3000 where service_id = 'cut-and-go'$$,
  '23514', null, 'P20 main price must equal the lowest length price');
select throws_ok($$insert into public.service_prices (service_id, audience, price_cents) values ('haarschnitt', 'herren', 2000)$$,
  '23505', null, 'P21 duplicate price rows are rejected');
select lives_ok($$insert into public.service_prices (service_id, audience, location_id, price_cents, price_is_from)
                  values ('haarschnitt', 'herren', private.default_location_id(), 2600, true)$$,
  'P22 a location-specific price can coexist with the all-locations price');
select throws_ok($$insert into public.services (id, name, sort_order) values ('Ungültig ID', 'Test', 99)$$,
  '23514', null, 'P23 invalid service ids are rejected');
select lives_ok($$insert into public.services (id, name, sort_order, status) values ('test-neu', 'Neue Leistung (Test)', 50, 'inactive')$$,
  'P24 admin can create an (inactive) service');
select throws_ok($$insert into public.services (id, name, sort_order) values ('test-doppelt', 'haarschnitt', 51)$$,
  '23505', null, 'P25 duplicate active service names are rejected');
select lives_ok($$update public.services set sort_order = 20 where id = 'conditioner'$$, 'P26 display order is configurable');
select lives_ok($$update public.services set status = 'archived' where id = 'wimpern-faerben'$$, 'P27 admin can archive a service');
select throws_ok($$delete from public.services where id = 'bartrasur'$$, '42501', null, 'P28 services cannot be deleted (archive only)');
select lives_ok($$insert into public.employee_services (employee_id, service_id, duration_override_min)
                  values ('e0000000-0000-4000-8000-000000000022', 'haarschnitt', 40),
                         ('e0000000-0000-4000-8000-000000000021', 'bartrasur', null)$$,
  'P29 admin can assign employees to services');
select throws_ok($$insert into public.employee_services (employee_id, service_id) values ('e0000000-0000-4000-8000-000000000022', 'haarschnitt')$$,
  '23505', null, 'P30 duplicate assignments are rejected');
select throws_ok($$insert into public.employee_services (employee_id, service_id) values ('e0000000-0000-4000-8000-000000000022', 'wimpern-faerben')$$,
  '23514', null, 'P31 archived services cannot be assigned');
select throws_ok($$update public.employee_services set duration_override_min = 1 where service_id = 'haarschnitt'$$,
  '23514', null, 'P32 implausible duration overrides are rejected');
select throws_ok($$update public.service_price_history set price_cents = 1$$, '42501', null, 'P33 API users cannot touch the price history');
select is((select count(*) from public.employee_services), 2::bigint, 'P34 admin sees all assignments');

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000022","role":"authenticated","aal":"aal1"}', true);
select results_eq($$select service_id::text collate "default" from public.employee_services$$, $$values ('haarschnitt')$$,
  'P35 staff see only their own assignments');
reset role;

-- -------------------------------------------------------------------------------------
-- H. History, archive, audit
-- -------------------------------------------------------------------------------------
select results_eq(
  $$select price_cents, valid_to is null from public.service_price_history h
     where h.service_id = 'haarschnitt' and h.audience = 'herren' and h.location_id is null order by h.valid_from$$,
  $$values (2500, false), (2700, true)$$,
  'H1 a price change closes the old version and opens a new one');
select ok((select changed_by = 'a0000000-0000-4000-8000-000000000021' from public.service_price_history
            where service_id = 'haarschnitt' and audience = 'herren' and location_id is null and valid_to is null),
  'H2 the new version records who changed it');
select is((select count(*) from public.service_price_history where service_id = 'bartrasur'), 2::bigint,
  'H3 a duration change also creates a version');
select ok((select status = 'archived' and archived_at is not null and not is_visible and not is_bookable
             from public.services where id = 'wimpern-faerben'),
  'H4 archiving stamps the date and hides + blocks the service');
select ok((select count(*) = 1 from public.service_prices where service_id = 'wimpern-faerben'),
  'H5 archived service keeps its price row (history preserved)');
select throws_ok($$update public.service_price_history set price_cents = 1 where service_id = 'bartrasur'$$,
  '42501', null, 'H6 price history cannot be changed, not even by the owner');
select throws_ok($$delete from public.service_price_history where service_id = 'bartrasur'$$,
  '42501', null, 'H7 price history cannot be deleted, not even by the owner');
select ok(exists (select 1 from audit.log where table_name = 'public.service_prices' and action = 'update'
                   and 'price_cents' = any (changed_fields) and actor_id = 'a0000000-0000-4000-8000-000000000021'
                   and old_data ->> 'price_cents' = '2500' and new_data ->> 'price_cents' = '2700'),
  'H8 price change audited with old and new value');
select ok(exists (select 1 from audit.log where table_name = 'public.services' and 'status' = any (changed_fields)
                   and new_data ->> 'status' = 'archived'),
  'H9 archiving is audited');
select ok(exists (select 1 from audit.log where table_name = 'public.employee_services' and action = 'insert'
                   and actor_id = 'a0000000-0000-4000-8000-000000000021'),
  'H10 assignments are audited');

set local role anon;
select is((select count(*) from public.services where id = 'wimpern-faerben'), 0::bigint, 'H11 archived service invisible to the public');
select is((select count(*) from public.services where id = 'test-neu'), 0::bigint, 'H12 inactive service invisible to the public');
reset role;

-- -------------------------------------------------------------------------------------
-- F. Price lookup for future bookings (snapshot version)
-- -------------------------------------------------------------------------------------
select results_eq(
  $$select price_cents, price_is_from, currency::text collate "default" from private.current_service_price('haarschnitt', 'herren')$$,
  $$values (2700, true, 'EUR')$$,
  'F1 current all-locations price');
select results_eq(
  $$select price_cents from private.current_service_price('haarschnitt', 'herren', private.default_location_id())$$,
  $$values (2600)$$,
  'F2 location-specific price wins');
select ok((select price_version_id = (select id from public.service_price_history
                                       where service_id = 'haarschnitt' and audience = 'herren' and location_id is null and valid_to is null)
             from private.current_service_price('haarschnitt', 'herren')),
  'F3 lookup returns the open history version as snapshot reference');
select results_eq($$select price_cents from private.current_service_price('cut-and-go', 'damen', null, 'lang')$$,
  $$values (3900)$$, 'F4 hair-length price (Cut & go lang = 39 €)');
select is((select count(*) from private.current_service_price('kammstraehnen', 'damen', null, 'lang')), 0::bigint,
  'F5 length not offered → no price');
select is((select count(*) from private.current_service_price('haarschnitt', 'kinder')), 0::bigint,
  'F6 audience not offered → no price');
select is((select count(*) from private.current_service_price('wimpern-faerben', 'damen')), 0::bigint,
  'F7 archived service → no price');
select results_eq($$select price_cents from private.current_service_price('bartrasur', 'herren', null, 'kurz')$$,
  $$values (1500)$$, 'F8 services without length pricing ignore the length');

select * from finish();
rollback;
