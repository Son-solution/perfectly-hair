-- =====================================================================================
-- Phase 5B · Step 2 · Salon settings, opening hours, holidays, booking & walk-in rules
-- See docs/PHASE_5B_ARCHITECTURE.md §16.
--
-- Seed values come ONLY from existing sources of truth:
--   * src/content/data/business.ts   (salon data, hours, booking mode, walk-in rule + texts)
--   * src/features/forms/schemas.ts  (request window 90 days, latest start 30 min before closing)
--   * statutory public holidays of Hessen (HFeiertagsG), computed, 2026–2030
-- Everything the owner has not decided stays NULL (online-booking rules, whether the salon
-- closes on public holidays → treated as CLOSED until confirmed, fail-safe).
--
-- Additive only: no data or object from Step 1 is removed. Step-1 changes:
--   * public.locations gets address/contact/holiday-region columns
--   * policy locations_update is replaced by the same rule + MFA
--   * anon gets read access to the public location columns
-- =====================================================================================


-- -------------------------------------------------------------------------------------
-- 1. Extension & types
-- -------------------------------------------------------------------------------------
create extension if not exists btree_gist with schema extensions;   -- exclusion constraints on uuid/int + ranges

create type public.booking_mode   as enum ('REQUEST_ONLY', 'ONLINE_ONLY', 'BOTH', 'DISABLED');
create type public.approval_mode  as enum ('auto', 'manual', 'hybrid');
create type public.exception_kind as enum ('closed', 'special_hours');


-- -------------------------------------------------------------------------------------
-- 2. Generic helpers
-- -------------------------------------------------------------------------------------
create function private.set_updated_by()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := (select auth.uid());
  return new;
end $$;

-- Minutes since midnight as an integer range [opens, closes) — used by exclusion constraints.
-- (Inlined in constraints as int4range(...) because index expressions must be immutable.)


-- -------------------------------------------------------------------------------------
-- 3. Holiday regions & public holidays
-- -------------------------------------------------------------------------------------
create table public.holiday_regions (
  code     text primary key check (code ~ '^[A-Z]{2}(-[A-Z0-9]{1,3})?$'),   -- ISO 3166-2, e.g. DE-HE
  name     text not null,
  country  text not null check (country ~ '^[A-Z]{2}$')
);
insert into public.holiday_regions (code, name, country) values ('DE-HE', 'Hessen', 'DE');

create table public.public_holidays (
  region_code  text not null references public.holiday_regions (code) on delete cascade,
  date         date not null,
  name         text not null check (length(trim(name)) between 2 and 80),
  source       text not null default 'manual' check (source in ('statutory', 'manual')),
  created_at   timestamptz not null default now(),
  primary key (region_code, date)
);

-- Gregorian Easter Sunday (Meeus/Jones/Butcher).
create function private.easter_sunday(p_year int)
returns date language plpgsql immutable set search_path = '' as $$
declare
  a int := p_year % 19;  b int := p_year / 100;  c int := p_year % 100;
  d int := b / 4;        e int := b % 4;         f int := (b + 8) / 25;
  g int := (b - f + 1) / 3;
  h int := (19 * a + b - d - g + 15) % 30;
  i int := c / 4;        k int := c % 4;
  l int := (32 + 2 * e + 2 * i - h - k) % 7;
  m int := (a + 11 * h + 22 * l) / 451;
begin
  return make_date(p_year, (h + l - 7 * m + 114) / 31, ((h + l - 7 * m + 114) % 31) + 1);
end $$;

-- Statutory holidays of Hessen (§ 1 HFeiertagsG).
create function private.hessen_holidays(p_year int)
returns table (holiday date, name text) language sql immutable set search_path = '' as $$
  with e as (select private.easter_sunday(p_year) as d)
  select * from (values
    (make_date(p_year, 1, 1),   'Neujahr'),
    ((select d from e) - 2,     'Karfreitag'),
    ((select d from e),         'Ostersonntag'),
    ((select d from e) + 1,     'Ostermontag'),
    (make_date(p_year, 5, 1),   'Tag der Arbeit'),
    ((select d from e) + 39,    'Christi Himmelfahrt'),
    ((select d from e) + 49,    'Pfingstsonntag'),
    ((select d from e) + 50,    'Pfingstmontag'),
    ((select d from e) + 60,    'Fronleichnam'),
    (make_date(p_year, 10, 3),  'Tag der Deutschen Einheit'),
    (make_date(p_year, 12, 25), '1. Weihnachtstag'),
    (make_date(p_year, 12, 26), '2. Weihnachtstag')
  ) as v (holiday, name)
$$;

insert into public.public_holidays (region_code, date, name, source)
select 'DE-HE', h.holiday, h.name, 'statutory'
from generate_series(2026, 2030) as y, private.hessen_holidays(y) as h;


-- -------------------------------------------------------------------------------------
-- 4. Locations: address, contact, holiday region (additive)
-- -------------------------------------------------------------------------------------
alter table public.locations
  add column street                     text check (street is null or length(trim(street)) between 2 and 120),
  add column postal_code                text check (postal_code is null or postal_code ~ '^[A-Z0-9 -]{3,10}$'),
  add column city                       text check (city is null or length(trim(city)) between 2 and 80),
  add column country                    text not null default 'DE' check (country ~ '^[A-Z]{2}$'),
  add column phone_display              text check (phone_display is null or phone_display ~ '^[+0-9 ()/-]{6,20}$'),
  add column phone_e164                 text check (phone_e164 is null or phone_e164 ~ '^\+[0-9]{6,15}$'),
  add column email                      text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  add column holiday_region             text references public.holiday_regions (code),
  add column closed_on_public_holidays  boolean;  -- NULL = not confirmed by the owner → treated as closed

update public.locations
   set street = 'Rheinstraße 33', postal_code = '65185', city = 'Wiesbaden', country = 'DE',
       phone_display = '0611 307674', phone_e164 = '+49611307674', email = null,
       holiday_region = 'DE-HE'
 where is_default;

create function private.location_tz(p_location uuid)
returns text language sql stable security definer set search_path = '' as $$
  select l.timezone from public.locations l where l.id = p_location
$$;


-- -------------------------------------------------------------------------------------
-- 5. Business settings (organisation-wide singleton)
-- -------------------------------------------------------------------------------------
create table public.business_settings (
  id                   boolean primary key default true check (id),
  name                 text not null check (length(trim(name)) between 2 and 120),
  short_name           text not null check (length(trim(short_name)) between 2 and 60),
  tagline              text check (tagline is null or length(tagline) <= 160),
  description          text check (description is null or length(description) <= 500),
  social               jsonb not null default '[]' check (jsonb_typeof(social) = 'array'),
  bookings_enabled     boolean not null default true,   -- global switch: false = no requests/bookings anywhere
  owner_name           text,
  vat_id               text,
  chamber              text,
  registration_number  text,
  updated_at           timestamptz not null default now(),
  updated_by           uuid references auth.users (id) on delete set null
);

insert into public.business_settings (name, short_name, tagline, description, social, bookings_enabled)
values ('Perfectly Hair by Gabriel', 'Perfectly Hair', 'Friseursalon · Wiesbaden',
        'Friseursalon für Damen, Herren und Kinder in Wiesbaden – Rheinstraße 33.', '[]', true);


-- -------------------------------------------------------------------------------------
-- 6. Opening hours (several intervals per weekday = breaks are gaps between intervals)
-- -------------------------------------------------------------------------------------
create table public.opening_hours (
  id           uuid primary key default gen_random_uuid(),
  location_id  uuid not null default private.default_location_id() references public.locations (id) on delete cascade,
  weekday      smallint not null check (weekday between 1 and 7),        -- ISO 1 = Montag
  opens        time not null,
  closes       time not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  updated_by   uuid references auth.users (id) on delete set null,
  constraint opening_hours_order check (closes > opens),
  constraint opening_hours_no_overlap exclude using gist (
    location_id with =, weekday with =,
    int4range((extract(hour from opens) * 60 + extract(minute from opens))::int,
              (extract(hour from closes) * 60 + extract(minute from closes))::int) with &&)
);
create index opening_hours_location_weekday on public.opening_hours (location_id, weekday);

-- Seed = business.ts hours. Montag and Sonntag closed (no rows).
insert into public.opening_hours (weekday, opens, closes) values
  (2, '09:00', '19:00'),
  (3, '09:00', '19:00'),
  (4, '09:00', '19:00'),
  (5, '09:00', '19:00'),
  (6, '09:00', '18:00');


-- -------------------------------------------------------------------------------------
-- 7. Exceptions: temporary closures (date range) and special hours (single day)
-- -------------------------------------------------------------------------------------
create table public.opening_exceptions (
  id           uuid primary key default gen_random_uuid(),
  location_id  uuid not null default private.default_location_id() references public.locations (id) on delete cascade,
  starts_on    date not null,
  ends_on      date not null,
  kind         public.exception_kind not null,
  label        text not null check (length(trim(label)) between 2 and 120),   -- public, e.g. "Betriebsurlaub"
  note         text check (note is null or length(note) <= 1000),             -- internal
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  updated_by   uuid references auth.users (id) on delete set null,
  constraint opening_exceptions_dates check (ends_on >= starts_on and ends_on - starts_on <= 366),
  constraint opening_exceptions_special_single_day check (kind <> 'special_hours' or starts_on = ends_on),
  constraint opening_exceptions_no_overlap exclude using gist (
    location_id with =, daterange(starts_on, ends_on, '[]') with &&)
);

create table public.opening_exception_hours (
  id            uuid primary key default gen_random_uuid(),
  exception_id  uuid not null references public.opening_exceptions (id) on delete cascade,
  opens         time not null,
  closes        time not null,
  constraint opening_exception_hours_order check (closes > opens),
  constraint opening_exception_hours_no_overlap exclude using gist (
    exception_id with =,
    int4range((extract(hour from opens) * 60 + extract(minute from opens))::int,
              (extract(hour from closes) * 60 + extract(minute from closes))::int) with &&)
);

create function private.guard_exception_hours()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.opening_exceptions e where e.id = new.exception_id and e.kind = 'special_hours') then
    raise exception 'Zeiten können nur für Sonderöffnungszeiten hinterlegt werden.' using errcode = '23514';
  end if;
  return new;
end $$;

create function private.guard_exception_kind()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.kind = 'closed' and exists (select 1 from public.opening_exception_hours h where h.exception_id = new.id) then
    raise exception 'Bitte zuerst die Sonderöffnungszeiten entfernen.' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger opening_exception_hours_guard before insert or update on public.opening_exception_hours
  for each row execute function private.guard_exception_hours();
create trigger opening_exceptions_kind_guard before update on public.opening_exceptions
  for each row execute function private.guard_exception_kind();


-- -------------------------------------------------------------------------------------
-- 8. Booking settings per location, audience rules, walk-in rules
-- -------------------------------------------------------------------------------------
create table public.booking_settings (
  location_id                         uuid primary key references public.locations (id) on delete cascade,
  mode                                public.booking_mode not null default 'REQUEST_ONLY',
  online_booking_active               boolean not null default false,   -- engine readiness; not editable via API
  approval_mode                       public.approval_mode,             -- NULL = not decided by owner
  cancellation_policy                 text check (cancellation_policy is null or length(cancellation_policy) <= 2000),
  -- appointment requests (callback form) — values from src/features/forms/schemas.ts
  request_min_lead_days               int not null default 0  check (request_min_lead_days between 0 and 30),
  request_max_days_ahead              int not null default 90 check (request_max_days_ahead between 1 and 365),
  request_min_minutes_before_closing  int not null default 30 check (request_min_minutes_before_closing between 0 and 240),
  -- online booking (later) — NULL until the owner decides
  online_min_notice_minutes           int check (online_min_notice_minutes between 0 and 10080),
  online_max_advance_days             int check (online_max_advance_days between 1 and 365),
  online_slot_interval_min            int check (online_slot_interval_min in (5, 10, 15, 20, 30, 60)),
  -- walk-in announcement (texts from business.ts)
  walk_in_enabled                     boolean not null default false,
  walk_in_title                       text check (walk_in_title is null or length(walk_in_title) <= 120),
  walk_in_text                        text check (walk_in_text is null or length(walk_in_text) <= 1000),
  walk_in_booking_notice              text check (walk_in_booking_notice is null or length(walk_in_booking_notice) <= 1000),
  updated_at                          timestamptz not null default now(),
  updated_by                          uuid references auth.users (id) on delete set null,
  constraint booking_online_mode_requires_engine check (mode not in ('ONLINE_ONLY', 'BOTH') or online_booking_active),
  constraint booking_engine_requires_rules check (
    not online_booking_active
    or (online_min_notice_minutes is not null and online_max_advance_days is not null and online_slot_interval_min is not null)),
  constraint booking_walk_in_texts check (not walk_in_enabled or (walk_in_title is not null and walk_in_booking_notice is not null))
);

insert into public.booking_settings (
  location_id, mode, online_booking_active, approval_mode, cancellation_policy,
  request_min_lead_days, request_max_days_ahead, request_min_minutes_before_closing,
  walk_in_enabled, walk_in_title, walk_in_text, walk_in_booking_notice)
values (
  private.default_location_id(), 'REQUEST_ONLY', false, null, null,
  0, 90, 30,
  true,
  'Freitag & Samstag – Herren ohne Termin',
  'Freitags und samstags sind Herren auch ohne vorherige Terminvereinbarung herzlich willkommen. Einfach vorbeikommen – wir freuen uns auf Ihren Besuch!',
  'Für Herren vergeben wir freitags und samstags keine Termine – kommen Sie einfach ohne Anmeldung vorbei. Für einen festen Termin wählen Sie bitte Dienstag bis Donnerstag.');

create table public.audience_booking_rules (
  location_id             uuid not null references public.locations (id) on delete cascade,
  audience                public.audience not null,
  requests_enabled        boolean not null default true,
  online_booking_enabled  boolean not null default true,   -- effective only when online booking is live
  min_notice_minutes      int check (min_notice_minutes between 0 and 10080),   -- NULL = location default
  max_advance_days        int check (max_advance_days between 1 and 365),       -- NULL = location default
  updated_at              timestamptz not null default now(),
  updated_by              uuid references auth.users (id) on delete set null,
  primary key (location_id, audience)
);

insert into public.audience_booking_rules (location_id, audience)
select private.default_location_id(), a from unnest(enum_range(null::public.audience)) as a;

create table public.walk_in_rules (
  location_id  uuid not null default private.default_location_id() references public.locations (id) on delete cascade,
  audience     public.audience not null,
  weekday      smallint not null check (weekday between 1 and 7),
  created_at   timestamptz not null default now(),
  created_by   uuid references auth.users (id) on delete set null,
  primary key (location_id, audience, weekday)
);

-- Seed = business.ts: Herren Freitag (5) und Samstag (6) nur ohne Termin.
insert into public.walk_in_rules (audience, weekday) values ('herren', 5), ('herren', 6);


-- -------------------------------------------------------------------------------------
-- 9. Business-rule functions (DST-correct, location time zone)
--    No API grants yet; called from server-side RPCs in later steps (and the tests).
-- -------------------------------------------------------------------------------------
create function private.is_walk_in_only(p_location uuid, p_audience public.audience, p_date date)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select bs.walk_in_enabled from public.booking_settings bs where bs.location_id = p_location), false)
     and exists (select 1 from public.walk_in_rules w
                  where w.location_id = p_location and w.audience = p_audience
                    and w.weekday = extract(isodow from p_date)::int)
$$;

-- Effective opening intervals of a local date: exception > public holiday > weekly hours.
create function private.opening_intervals(p_location uuid, p_date date)
returns table (opens time, closes time) language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_loc public.locations;
  v_exc public.opening_exceptions;
begin
  select * into v_loc from public.locations l where l.id = p_location and l.is_active;
  if not found then
    return;
  end if;

  select * into v_exc from public.opening_exceptions e
   where e.location_id = p_location and p_date between e.starts_on and e.ends_on;
  if found then
    if v_exc.kind = 'special_hours' then
      return query select h.opens, h.closes from public.opening_exception_hours h
                    where h.exception_id = v_exc.id order by h.opens;
    end if;
    return;   -- closed
  end if;

  if coalesce(v_loc.closed_on_public_holidays, true)
     and exists (select 1 from public.public_holidays ph where ph.region_code = v_loc.holiday_region and ph.date = p_date) then
    return;   -- public holiday (unconfirmed counts as closed)
  end if;

  return query select oh.opens, oh.closes from public.opening_hours oh
                where oh.location_id = p_location and oh.weekday = extract(isodow from p_date)::int
                order by oh.opens;
end $$;

create function private.is_open(p_location uuid, p_at timestamptz)
returns boolean language sql stable security definer set search_path = '' as $$
  with t as (select (p_at at time zone private.location_tz(p_location)) as local_ts)
  select exists (
    select 1 from t, private.opening_intervals(p_location, t.local_ts::date) i
     where t.local_ts::time >= i.opens and t.local_ts::time < i.closes)
$$;

-- Server-side check for an appointment request (callback form). Same order and rules as
-- callbackDateIssues() in src/features/forms/schemas.ts, using SERVER time. NULL = allowed,
-- otherwise a reason code.
create function private.check_request(p_location uuid, p_audience public.audience, p_date date, p_time time,
                                      p_now timestamptz default now())
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz      text;
  v_today   date;
  v_now_t   time;
  v_bs      public.booking_settings;
  v_global  boolean;
  v_aud     boolean;
  v_start   int := (extract(hour from p_time) * 60 + extract(minute from p_time))::int;
begin
  select l.timezone into v_tz from public.locations l where l.id = p_location and l.is_active;
  if v_tz is null then return 'UNKNOWN_LOCATION'; end if;

  select bookings_enabled into v_global from public.business_settings;
  select * into v_bs from public.booking_settings bs where bs.location_id = p_location;
  if not coalesce(v_global, false) or v_bs.mode is null or v_bs.mode not in ('REQUEST_ONLY', 'BOTH') then
    return 'BOOKINGS_DISABLED';
  end if;

  select r.requests_enabled into v_aud from public.audience_booking_rules r
   where r.location_id = p_location and r.audience = p_audience;
  if not coalesce(v_aud, false) then return 'AUDIENCE_DISABLED'; end if;

  v_today := (p_now at time zone v_tz)::date;
  v_now_t := (p_now at time zone v_tz)::time;
  if p_date < v_today then return 'DATE_IN_PAST'; end if;
  if p_date < v_today + v_bs.request_min_lead_days then return 'DATE_TOO_SOON'; end if;
  if p_date > v_today + v_bs.request_max_days_ahead then return 'DATE_TOO_FAR'; end if;
  if not exists (select 1 from private.opening_intervals(p_location, p_date)) then return 'CLOSED'; end if;
  if private.is_walk_in_only(p_location, p_audience, p_date) then return 'WALK_IN_ONLY'; end if;
  if p_date = v_today and p_time <= v_now_t then return 'TIME_IN_PAST'; end if;
  if not exists (
    select 1 from private.opening_intervals(p_location, p_date) i
     where v_start >= (extract(hour from i.opens) * 60 + extract(minute from i.opens))::int
       and v_start + v_bs.request_min_minutes_before_closing
           <= (extract(hour from i.closes) * 60 + extract(minute from i.closes))::int) then
    return 'OUTSIDE_HOURS';
  end if;
  return null;
end $$;


-- -------------------------------------------------------------------------------------
-- 10. updated_by / created_by / audit triggers
-- -------------------------------------------------------------------------------------
create trigger business_settings_updated   before update on public.business_settings       for each row execute function private.set_updated_by();
create trigger opening_hours_updated       before update on public.opening_hours           for each row execute function private.set_updated_by();
create trigger opening_exceptions_updated  before update on public.opening_exceptions      for each row execute function private.set_updated_by();
create trigger booking_settings_updated    before update on public.booking_settings        for each row execute function private.set_updated_by();
create trigger audience_rules_updated      before update on public.audience_booking_rules  for each row execute function private.set_updated_by();
create trigger walk_in_rules_created_by    before insert on public.walk_in_rules           for each row execute function private.set_created_by();
-- inserts by API users also record who created the row
create trigger opening_hours_created       before insert on public.opening_hours           for each row execute function private.set_updated_by();
create trigger opening_exceptions_created  before insert on public.opening_exceptions      for each row execute function private.set_updated_by();

create trigger audit_business_settings       after insert or update or delete on public.business_settings       for each row execute function audit.capture();
create trigger audit_opening_hours           after insert or update or delete on public.opening_hours           for each row execute function audit.capture();
create trigger audit_opening_exceptions      after insert or update or delete on public.opening_exceptions      for each row execute function audit.capture();
create trigger audit_opening_exception_hours after insert or update or delete on public.opening_exception_hours for each row execute function audit.capture();
create trigger audit_public_holidays         after insert or update or delete on public.public_holidays         for each row execute function audit.capture();
create trigger audit_holiday_regions         after insert or update or delete on public.holiday_regions         for each row execute function audit.capture();
create trigger audit_booking_settings        after insert or update or delete on public.booking_settings        for each row execute function audit.capture();
create trigger audit_audience_rules          after insert or update or delete on public.audience_booking_rules  for each row execute function audit.capture();
create trigger audit_walk_in_rules           after insert or update or delete on public.walk_in_rules           for each row execute function audit.capture();


-- -------------------------------------------------------------------------------------
-- 11. Row Level Security
--     Read: approved public business information for everyone (anon + authenticated).
--     Write: settings.manage AND MFA (also for per-user grants of settings.manage).
-- -------------------------------------------------------------------------------------
alter table public.holiday_regions         enable row level security;
alter table public.public_holidays         enable row level security;
alter table public.business_settings       enable row level security;
alter table public.opening_hours           enable row level security;
alter table public.opening_exceptions      enable row level security;
alter table public.opening_exception_hours enable row level security;
alter table public.booking_settings        enable row level security;
alter table public.audience_booking_rules  enable row level security;
alter table public.walk_in_rules           enable row level security;

-- Step-1 table: public read of active locations; settings writes now require MFA.
create policy locations_select_public on public.locations for select to anon using (is_active);
drop policy locations_update on public.locations;
create policy locations_update on public.locations for update to authenticated
  using ((select private.has_permission('settings.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));

create policy holiday_regions_read on public.holiday_regions for select to anon, authenticated using (true);

create policy public_holidays_read   on public.public_holidays for select to anon, authenticated using (true);
create policy public_holidays_insert on public.public_holidays for insert to authenticated
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()) and source = 'manual');
create policy public_holidays_delete on public.public_holidays for delete to authenticated
  using ((select private.has_permission('settings.manage')) and (select private.mfa_ok()) and source = 'manual');

create policy business_settings_read   on public.business_settings for select to anon, authenticated using (true);
create policy business_settings_update on public.business_settings for update to authenticated
  using ((select private.has_permission('settings.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));

create policy opening_hours_read on public.opening_hours for select to anon, authenticated using (true);
create policy opening_hours_insert on public.opening_hours for insert to authenticated
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));
create policy opening_hours_update on public.opening_hours for update to authenticated
  using ((select private.has_permission('settings.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));
create policy opening_hours_delete on public.opening_hours for delete to authenticated
  using ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));

create policy opening_exceptions_read on public.opening_exceptions for select to anon, authenticated using (true);
create policy opening_exceptions_insert on public.opening_exceptions for insert to authenticated
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));
create policy opening_exceptions_update on public.opening_exceptions for update to authenticated
  using ((select private.has_permission('settings.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));
create policy opening_exceptions_delete on public.opening_exceptions for delete to authenticated
  using ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));

create policy exception_hours_read on public.opening_exception_hours for select to anon, authenticated using (true);
create policy exception_hours_insert on public.opening_exception_hours for insert to authenticated
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));
create policy exception_hours_update on public.opening_exception_hours for update to authenticated
  using ((select private.has_permission('settings.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));
create policy exception_hours_delete on public.opening_exception_hours for delete to authenticated
  using ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));

create policy booking_settings_read on public.booking_settings for select to anon, authenticated using (true);
create policy booking_settings_update on public.booking_settings for update to authenticated
  using ((select private.has_permission('settings.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));

create policy audience_rules_read on public.audience_booking_rules for select to anon, authenticated using (true);
create policy audience_rules_update on public.audience_booking_rules for update to authenticated
  using ((select private.has_permission('settings.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));

create policy walk_in_rules_read on public.walk_in_rules for select to anon, authenticated using (true);
create policy walk_in_rules_insert on public.walk_in_rules for insert to authenticated
  with check ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));
create policy walk_in_rules_delete on public.walk_in_rules for delete to authenticated
  using ((select private.has_permission('settings.manage')) and (select private.mfa_ok()));


-- -------------------------------------------------------------------------------------
-- 12. Explicit grants
--     anon: column-level SELECT of approved public columns only (no updated_by/created_by,
--           no internal notes). service_role: nothing.
-- -------------------------------------------------------------------------------------
grant select (id, slug, name, timezone, is_default, is_active, street, postal_code, city, country,
              phone_display, phone_e164, email, holiday_region, closed_on_public_holidays)
  on public.locations to anon;
grant update (street, postal_code, city, country, phone_display, phone_e164, email,
              holiday_region, closed_on_public_holidays)
  on public.locations to authenticated;

grant select (code, name, country) on public.holiday_regions to anon;
grant select on public.holiday_regions to authenticated;

grant select (region_code, date, name, source) on public.public_holidays to anon;
grant select, delete on public.public_holidays to authenticated;
grant insert (region_code, date, name) on public.public_holidays to authenticated;

grant select (id, name, short_name, tagline, description, social, bookings_enabled,
              owner_name, vat_id, chamber, registration_number)
  on public.business_settings to anon;
grant select on public.business_settings to authenticated;
grant update (name, short_name, tagline, description, social, bookings_enabled,
              owner_name, vat_id, chamber, registration_number)
  on public.business_settings to authenticated;

grant select (id, location_id, weekday, opens, closes) on public.opening_hours to anon;
grant select, delete on public.opening_hours to authenticated;
grant insert (location_id, weekday, opens, closes) on public.opening_hours to authenticated;
grant update (weekday, opens, closes) on public.opening_hours to authenticated;

grant select (id, location_id, starts_on, ends_on, kind, label) on public.opening_exceptions to anon;
grant select, delete on public.opening_exceptions to authenticated;
grant insert (location_id, starts_on, ends_on, kind, label, note) on public.opening_exceptions to authenticated;
grant update (starts_on, ends_on, kind, label, note) on public.opening_exceptions to authenticated;

grant select (id, exception_id, opens, closes) on public.opening_exception_hours to anon;
grant select, delete on public.opening_exception_hours to authenticated;
grant insert (exception_id, opens, closes) on public.opening_exception_hours to authenticated;
grant update (opens, closes) on public.opening_exception_hours to authenticated;

grant select (location_id, mode, online_booking_active, approval_mode, cancellation_policy,
              request_min_lead_days, request_max_days_ahead, request_min_minutes_before_closing,
              online_min_notice_minutes, online_max_advance_days, online_slot_interval_min,
              walk_in_enabled, walk_in_title, walk_in_text, walk_in_booking_notice)
  on public.booking_settings to anon;
grant select on public.booking_settings to authenticated;
-- online_booking_active is deliberately NOT updatable: it is switched only by a reviewed
-- migration once the booking engine is tested (keeps REQUEST_ONLY safe).
grant update (mode, approval_mode, cancellation_policy,
              request_min_lead_days, request_max_days_ahead, request_min_minutes_before_closing,
              online_min_notice_minutes, online_max_advance_days, online_slot_interval_min,
              walk_in_enabled, walk_in_title, walk_in_text, walk_in_booking_notice)
  on public.booking_settings to authenticated;

grant select (location_id, audience, requests_enabled, online_booking_enabled, min_notice_minutes, max_advance_days)
  on public.audience_booking_rules to anon;
grant select on public.audience_booking_rules to authenticated;
grant update (requests_enabled, online_booking_enabled, min_notice_minutes, max_advance_days)
  on public.audience_booking_rules to authenticated;

grant select (location_id, audience, weekday) on public.walk_in_rules to anon;
grant select, delete on public.walk_in_rules to authenticated;
grant insert (location_id, audience, weekday) on public.walk_in_rules to authenticated;

-- New functions: no execute for anyone except the owner (explicitly revoked, incl. PUBLIC).
revoke execute on function
  private.set_updated_by(),
  private.easter_sunday(int),
  private.hessen_holidays(int),
  private.location_tz(uuid),
  private.guard_exception_hours(),
  private.guard_exception_kind(),
  private.is_walk_in_only(uuid, public.audience, date),
  private.opening_intervals(uuid, date),
  private.is_open(uuid, timestamptz),
  private.check_request(uuid, public.audience, date, time, timestamptz)
from public, anon, authenticated, service_role;
