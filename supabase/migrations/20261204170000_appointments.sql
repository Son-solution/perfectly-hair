-- =====================================================================================
-- Phase 5B · Step 6 · Customers & appointment booking
-- See docs/PHASE_5B_ARCHITECTURE.md §20.
--
-- No customer, appointment or duration is seeded. Durations come only from the catalogue
-- (currently all NULL) or are entered by the admin when confirming.
-- Requests (status 'requested') never block availability; only 'confirmed' appointments do,
-- enforced by an exclusion constraint (safe under concurrency).
-- =====================================================================================


-- -------------------------------------------------------------------------------------
-- 1. Types + booking-setting additions
-- -------------------------------------------------------------------------------------
create type public.appointment_status as enum ('requested', 'confirmed', 'rejected', 'cancelled', 'completed', 'no_show');
create type public.appointment_source as enum ('online', 'telefon', 'walk_in', 'rueckruf');
create type public.legal_basis        as enum ('vertragsanbahnung', 'einwilligung', 'berechtigtes_interesse');
create type public.customer_source    as enum ('online_anfrage', 'telefon', 'vor_ort', 'verwaltung');

-- The existing settings toggles "Mitarbeiter dürfen eigene Anfragen annehmen/ablehnen" (on) and
-- "… eigene Termine stornieren" (off) — defaults mirror permissions.ts / the settings screen.
alter table public.booking_settings
  add column staff_may_decide_own boolean not null default true,
  add column staff_may_cancel_own boolean not null default false;
grant select (staff_may_decide_own, staff_may_cancel_own) on public.booking_settings to anon;
grant update (staff_may_decide_own, staff_may_cancel_own) on public.booking_settings to authenticated;


-- -------------------------------------------------------------------------------------
-- 2. Customers (no accounts) + notes
-- -------------------------------------------------------------------------------------
create table public.customers (
  id                        uuid primary key default gen_random_uuid(),
  first_name                text not null check (length(trim(first_name)) between 1 and 60),
  last_name                 text not null check (length(trim(last_name)) between 1 and 60),
  phone_display             text check (phone_display is null or phone_display ~ '^[+0-9 ()/-]{6,20}$'),
  phone_e164                text check (phone_e164 is null or phone_e164 ~ '^\+[0-9]{6,15}$'),
  email                     text check (email is null or (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  audience                  public.audience,
  source                    public.customer_source not null,
  legal_basis               public.legal_basis not null default 'vertragsanbahnung',
  privacy_notice_version    text check (privacy_notice_version is null or length(privacy_notice_version) <= 40),
  legal_basis_recorded_at   timestamptz not null default now(),
  marketing_consent_at      timestamptz,                -- only on explicit opt-in, never default
  marketing_consent_source  text check (marketing_consent_source is null or length(marketing_consent_source) <= 60),
  marketing_withdrawn_at    timestamptz,
  merged_into               uuid references public.customers (id),
  anonymized_at             timestamptz,
  created_by                uuid references auth.users (id) on delete set null,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now(),
  constraint customers_contact check (phone_e164 is not null or email is not null or anonymized_at is not null)
);
create index customers_phone on public.customers (phone_e164) where anonymized_at is null;
create index customers_email on public.customers (email) where anonymized_at is null;
create index customers_name  on public.customers (lower(last_name), lower(first_name));

create table public.customer_notes (
  id           uuid primary key default gen_random_uuid(),
  customer_id  uuid not null references public.customers (id) on delete cascade,
  text         text not null check (length(trim(text)) between 2 and 2000),
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now()
);
create index customer_notes_customer on public.customer_notes (customer_id, created_at desc);


-- -------------------------------------------------------------------------------------
-- 3. Appointments, services (immutable snapshots), events, notification events
-- -------------------------------------------------------------------------------------
create table public.appointments (
  id                uuid primary key default gen_random_uuid(),
  location_id       uuid not null default private.default_location_id() references public.locations (id),
  customer_id       uuid references public.customers (id),
  customer_name     text not null check (length(trim(customer_name)) between 1 and 121),   -- snapshot for staff
  customer_phone    text,                                                                    -- snapshot for staff
  audience          public.audience not null,
  employee_id       uuid references public.employees (id),
  status            public.appointment_status not null default 'requested',
  source            public.appointment_source not null,
  preferred_date    date,
  preferred_time    time,
  alternative_time  time,
  starts_at         timestamptz,
  ends_at           timestamptz,
  slot              tstzrange generated always as (tstzrange(starts_at, ends_at, '[)')) stored,
  customer_note     text check (customer_note is null or length(customer_note) <= 500),
  internal_note     text check (internal_note is null or length(internal_note) <= 2000),
  decision_reason   text check (decision_reason is null or length(decision_reason) <= 500),
  reference         text not null unique default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  created_by        uuid references auth.users (id) on delete set null,
  decided_by        uuid references auth.users (id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint appt_times check ((starts_at is null) = (ends_at is null) and (ends_at is null or ends_at > starts_at)),
  constraint appt_confirmed_complete check (status not in ('confirmed', 'completed', 'no_show')
                                            or (employee_id is not null and starts_at is not null)),
  constraint appt_reason check (status not in ('rejected', 'cancelled') or length(trim(coalesce(decision_reason, ''))) >= 3),
  constraint appt_request_has_wish check (status <> 'requested' or starts_at is not null or preferred_date is not null),
  constraint appt_no_overlap exclude using gist (employee_id with =, slot with &&) where (status = 'confirmed')
);
create index appointments_starts on public.appointments (starts_at);
create index appointments_employee on public.appointments (employee_id, starts_at);
create index appointments_status on public.appointments (status, preferred_date);
create index appointments_customer on public.appointments (customer_id);

create table public.appointment_services (
  id                uuid primary key default gen_random_uuid(),
  appointment_id    uuid not null references public.appointments (id) on delete cascade,
  position          smallint not null default 1 check (position between 1 and 10),
  service_id        text not null references public.services (id),
  service_name      text not null,                       -- snapshot
  hair_length       public.hair_length,
  price_version_id  uuid references public.service_price_history (id),
  price_cents       int check (price_cents between 0 and 100000),
  price_is_from     boolean not null default false,
  duration_min      int check (duration_min between 5 and 480),
  currency          char(3) not null default 'EUR',
  unique (appointment_id, position)
);

create table public.appointment_events (
  id              bigint generated always as identity primary key,
  appointment_id  uuid not null references public.appointments (id) on delete cascade,
  at              timestamptz not null default now(),
  actor_id        uuid,
  action          text not null,
  from_status     public.appointment_status,
  to_status       public.appointment_status,
  details         jsonb not null default '{}'::jsonb,
  note            text
);
create index appointment_events_appt on public.appointment_events (appointment_id, at);

-- Prepared for the notification step: events only, nothing is sent. No customer contact data.
create table public.notification_events (
  id                     bigint generated always as identity primary key,
  kind                   text not null check (kind in ('appointment_requested', 'appointment_confirmed', 'appointment_rejected',
                                                       'appointment_rescheduled', 'appointment_cancelled', 'appointment_assigned')),
  appointment_id         uuid references public.appointments (id) on delete cascade,
  recipient_scope        text not null check (recipient_scope in ('admins', 'employee', 'customer')),
  recipient_employee_id  uuid references public.employees (id) on delete cascade,
  payload                jsonb not null default '{}'::jsonb,
  created_at             timestamptz not null default now(),
  processed_at           timestamptz
);
create index notification_events_open on public.notification_events (processed_at, created_at);


-- -------------------------------------------------------------------------------------
-- 4. Immutability + history + notification triggers
-- -------------------------------------------------------------------------------------
create function private.guard_appointment_services()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'Leistungs- und Preis-Snapshots eines Termins sind unveränderlich.' using errcode = '42501';
end $$;
create trigger appointment_services_immutable before update on public.appointment_services
  for each row execute function private.guard_appointment_services();

create function private.guard_appointment_events()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and not private.is_end_user() and coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on' then
    return old;
  end if;
  raise exception 'Der Terminverlauf ist unveränderlich.' using errcode = '42501';
end $$;
create trigger appointment_events_immutable before update or delete on public.appointment_events
  for each row execute function private.guard_appointment_events();

-- Terminal states cannot be changed back (completed, no_show, rejected, cancelled).
create function private.guard_appointment_status()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status in ('rejected', 'cancelled', 'completed', 'no_show') and new.status is distinct from old.status then
    raise exception 'Abgeschlossene Termine können nicht mehr geändert werden.' using errcode = 'P0001';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger appointments_status_guard before update on public.appointments
  for each row execute function private.guard_appointment_status();

create function private.appointment_history()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_action text := nullif(current_setting('app.appointment_action', true), '');
  v_note   text := nullif(current_setting('app.appointment_note', true), '');
  v_kind   text;
begin
  if tg_op = 'INSERT' then
    insert into public.appointment_events (appointment_id, actor_id, action, to_status, details, note)
    values (new.id, (select auth.uid()), coalesce(v_action, 'angelegt'), new.status,
            jsonb_build_object('source', new.source, 'employee_id', new.employee_id, 'starts_at', new.starts_at), v_note);
    if new.source = 'online' then   -- admin-created entries are not "new requests"
      insert into public.notification_events (kind, appointment_id, recipient_scope, payload)
      values ('appointment_requested', new.id, 'admins', jsonb_build_object('reference', new.reference, 'status', new.status));
    end if;
    return null;
  end if;

  if (new.status, new.employee_id, new.starts_at, new.ends_at) is not distinct from (old.status, old.employee_id, old.starts_at, old.ends_at)
     and v_action is null then
    return null;
  end if;
  insert into public.appointment_events (appointment_id, actor_id, action, from_status, to_status, details, note)
  values (new.id, (select auth.uid()), coalesce(v_action, 'geändert'), old.status, new.status,
          jsonb_build_object('employee_von', old.employee_id, 'employee_zu', new.employee_id,
                             'beginn_von', old.starts_at, 'beginn_zu', new.starts_at), v_note);

  v_kind := case
    when new.status = 'confirmed' and old.status = 'requested' then 'appointment_confirmed'
    when new.status = 'rejected' then 'appointment_rejected'
    when new.status = 'cancelled' then 'appointment_cancelled'
    when new.status = 'confirmed' and new.starts_at is distinct from old.starts_at then 'appointment_rescheduled'
    else null end;
  if v_kind is not null then
    insert into public.notification_events (kind, appointment_id, recipient_scope, payload)
    values (v_kind, new.id, 'customer', jsonb_build_object('reference', new.reference, 'starts_at', new.starts_at));
  end if;
  if new.employee_id is not null and new.employee_id is distinct from old.employee_id then
    insert into public.notification_events (kind, appointment_id, recipient_scope, recipient_employee_id, payload)
    values ('appointment_assigned', new.id, 'employee', new.employee_id, jsonb_build_object('reference', new.reference, 'starts_at', new.starts_at));
  end if;
  return null;
end $$;
create trigger appointments_history after insert or update on public.appointments
  for each row execute function private.appointment_history();


-- -------------------------------------------------------------------------------------
-- 5. Availability checks (local salon time, DST-correct)
-- -------------------------------------------------------------------------------------
-- Returns a list of problem codes (empty = bookable). Pending requests never block.
create function private.appointment_issues(p_location uuid, p_audience public.audience, p_employee uuid,
                                           p_starts timestamptz, p_ends timestamptz, p_services text[],
                                           p_source public.appointment_source, p_ignore uuid default null)
returns text[] language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz     text := coalesce(private.location_tz(p_location), 'Europe/Berlin');
  v_date   date := (p_starts at time zone v_tz)::date;
  v_from   int  := (extract(hour from (p_starts at time zone v_tz)) * 60 + extract(minute from (p_starts at time zone v_tz)))::int;
  v_to     int;
  v_out    text[] := '{}';
begin
  if p_ends <= p_starts or (p_ends at time zone v_tz)::date <> v_date then return array['INVALID_TIME']; end if;
  v_to := (extract(hour from (p_ends at time zone v_tz)) * 60 + extract(minute from (p_ends at time zone v_tz)))::int;

  -- walk-in rule: never silently overridden
  if private.is_walk_in_only(p_location, p_audience, v_date) and p_source <> 'walk_in' then v_out := v_out || 'WALK_IN_ONLY'; end if;
  if p_source = 'walk_in' and v_date <> private.salon_today() then v_out := v_out || 'WALK_IN_NOT_TODAY'; end if;
  if p_source <> 'walk_in' and p_starts < now() then v_out := v_out || 'IN_THE_PAST'; end if;

  -- salon opening hours / closures / holidays
  if not exists (select 1 from private.opening_intervals(p_location, v_date) i
                  where v_from >= (extract(hour from i.opens) * 60 + extract(minute from i.opens))::int
                    and v_to <= (extract(hour from i.closes) * 60 + extract(minute from i.closes))::int) then
    v_out := v_out || 'SALON_CLOSED';
  end if;

  if p_employee is not null then
    if not exists (select 1 from public.employees e where e.id = p_employee and e.is_active and e.employment_status = 'active') then
      v_out := v_out || 'EMPLOYEE_INACTIVE';
    end if;
    if not exists (select 1 from public.employee_locations l where l.employee_id = p_employee and l.location_id = p_location) then
      v_out := v_out || 'EMPLOYEE_OTHER_LOCATION';
    end if;
    if exists (select 1 from unnest(p_services) s(id)
                where not exists (select 1 from public.employee_services es where es.employee_id = p_employee and es.service_id = s.id)) then
      v_out := v_out || 'EMPLOYEE_NOT_QUALIFIED';
    end if;
    if not exists (select 1 from private.employee_shifts(p_employee, v_date) sh
                    where (sh.location_id = p_location)
                      and v_from >= (extract(hour from sh.starts) * 60 + extract(minute from sh.starts))::int
                      and v_to <= (extract(hour from sh.ends) * 60 + extract(minute from sh.ends))::int) then
      v_out := v_out || 'EMPLOYEE_NO_SHIFT';
    end if;
    if exists (select 1 from public.leave_requests r where r.employee_id = p_employee and r.status = 'genehmigt'
                and v_date between r.starts_on and r.ends_on) then
      v_out := v_out || 'EMPLOYEE_ABSENT';
    end if;
    if exists (select 1 from public.appointments a where a.employee_id = p_employee and a.status = 'confirmed'
                and a.id is distinct from p_ignore and a.slot && tstzrange(p_starts, p_ends, '[)')) then
      v_out := v_out || 'OVERLAP';
    end if;
  end if;
  return v_out;
end $$;

create function private.issue_message(p_code text)
returns text language sql immutable set search_path = '' as $$
  select case p_code
    when 'INVALID_TIME' then 'Ungültige Uhrzeit oder Dauer (muss am selben Tag enden).'
    when 'WALK_IN_ONLY' then 'An diesem Tag werden für diesen Bereich keine Termine vergeben (nur ohne Termin).'
    when 'WALK_IN_NOT_TODAY' then 'Laufkundschaft kann nur für heute erfasst werden.'
    when 'IN_THE_PAST' then 'Der Zeitpunkt liegt in der Vergangenheit.'
    when 'SALON_CLOSED' then 'Der Salon ist zu dieser Zeit geschlossen.'
    when 'EMPLOYEE_INACTIVE' then 'Der Mitarbeiter ist nicht aktiv.'
    when 'EMPLOYEE_OTHER_LOCATION' then 'Der Mitarbeiter ist diesem Standort nicht zugeordnet.'
    when 'EMPLOYEE_NOT_QUALIFIED' then 'Der Mitarbeiter führt mindestens eine der Leistungen nicht aus.'
    when 'EMPLOYEE_NO_SHIFT' then 'Der Termin liegt außerhalb der Schicht des Mitarbeiters.'
    when 'EMPLOYEE_ABSENT' then 'Der Mitarbeiter ist an diesem Tag abwesend.'
    when 'OVERLAP' then 'Der Mitarbeiter hat zu dieser Zeit bereits einen bestätigten Termin.'
    when 'NO_DURATION' then 'Für die Bestätigung wird eine Dauer benötigt.'
    when 'NO_EMPLOYEE' then 'Für die Bestätigung wird ein Mitarbeiter benötigt.'
    else p_code end
$$;

-- For the admin dialog: problems of a planned appointment, as codes + German messages.
create function public.appointment_conflicts(p_employee uuid, p_date date, p_time time, p_duration int, p_services text[],
                                             p_audience public.audience, p_source public.appointment_source default 'telefon',
                                             p_ignore uuid default null)
returns table (code text, message text) language plpgsql stable security definer set search_path = '' as $$
declare
  v_loc uuid := private.default_location_id();
  v_start timestamptz;
begin
  if not private.has_permission('appointments.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if p_duration is null or p_duration not between 5 and 480 then
    return query select 'NO_DURATION'::text, private.issue_message('NO_DURATION'); return;
  end if;
  v_start := private.local_to_utc(p_date, p_time, coalesce(private.location_tz(v_loc), 'Europe/Berlin'));
  return query select c, private.issue_message(c)
    from unnest(private.appointment_issues(v_loc, p_audience, p_employee, v_start, v_start + make_interval(mins => p_duration),
                                           p_services, p_source, p_ignore)) as c;
end $$;


-- -------------------------------------------------------------------------------------
-- 6. Customer helpers
-- -------------------------------------------------------------------------------------
create function private.normalize_phone(p_phone text)
returns text language plpgsql immutable set search_path = '' as $$
declare
  d text := regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g');
begin
  if d = '' then return null; end if;
  if d like '+%' then d := '+' || replace(substr(d, 2), '+', '');
  elsif d like '00%' then d := '+' || substr(d, 3);
  elsif d like '0%' then d := '+49' || substr(d, 2);
  else d := '+49' || d; end if;
  if d !~ '^\+[0-9]{6,15}$' then return null; end if;
  return d;
end $$;

create function private.set_customer_phone()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.phone_display is not null then new.phone_e164 := private.normalize_phone(new.phone_display); end if;
  if new.email is not null then new.email := lower(trim(new.email)); end if;
  new.updated_at := now();
  return new;
end $$;
create trigger customers_phone before insert or update of phone_display, email on public.customers
  for each row execute function private.set_customer_phone();

-- Search with pagination (runs with the caller's rights → RLS applies).
create function public.search_customers(p_query text default null, p_limit int default 25, p_offset int default 0)
returns table (id uuid, first_name text, last_name text, phone_display text, email text, audience public.audience,
               marketing_consent_at timestamptz, anonymized_at timestamptz, created_at timestamptz,
               last_visit timestamptz, appointment_count bigint, total bigint)
language sql stable set search_path = '' as $$
  with q as (select nullif(trim(coalesce(p_query, '')), '') as t),
  base as (
    select c.* from public.customers c, q
     where c.merged_into is null
       and (q.t is null or c.first_name ilike '%' || q.t || '%' or c.last_name ilike '%' || q.t || '%'
            or (c.first_name || ' ' || c.last_name) ilike '%' || q.t || '%'
            or c.phone_display ilike '%' || q.t || '%' or c.email ilike '%' || q.t || '%'
            or c.phone_e164 = private.normalize_phone(q.t)))
  select b.id, b.first_name, b.last_name, b.phone_display, b.email, b.audience, b.marketing_consent_at, b.anonymized_at, b.created_at,
         (select max(a.starts_at) from public.appointments a where a.customer_id = b.id and a.status = 'completed'),
         (select count(*) from public.appointments a where a.customer_id = b.id),
         count(*) over ()
    from base b
   order by lower(b.last_name), lower(b.first_name)
   limit least(greatest(coalesce(p_limit, 25), 1), 100) offset greatest(coalesce(p_offset, 0), 0)
$$;

create function public.customer_duplicates(p_customer uuid)
returns table (id uuid, first_name text, last_name text, phone_display text, email text, reason text)
language sql stable set search_path = '' as $$
  select o.id, o.first_name, o.last_name, o.phone_display, o.email,
         case when o.phone_e164 = c.phone_e164 then 'Gleiche Telefonnummer'
              when o.email = c.email then 'Gleiche E-Mail-Adresse'
              else 'Gleicher Name' end
    from public.customers c join public.customers o on o.id <> c.id
   where c.id = p_customer and o.merged_into is null and o.anonymized_at is null
     and ((c.phone_e164 is not null and o.phone_e164 = c.phone_e164) or (c.email is not null and o.email = c.email)
          or (lower(o.first_name) = lower(c.first_name) and lower(o.last_name) = lower(c.last_name)))
$$;

create function public.merge_customers(p_keep uuid, p_remove uuid, p_reason text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if not private.has_permission('customers.view') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if p_keep = p_remove then raise exception 'Bitte zwei verschiedene Kunden wählen.' using errcode = '22023'; end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'Bitte eine Begründung angeben.' using errcode = '22023'; end if;
  if not exists (select 1 from public.customers where id = p_keep and merged_into is null and anonymized_at is null)
     or not exists (select 1 from public.customers where id = p_remove and merged_into is null) then
    raise exception 'Kunde nicht gefunden.' using errcode = '22023';
  end if;
  update public.appointments set customer_id = p_keep where customer_id = p_remove;
  update public.customer_notes set customer_id = p_keep where customer_id = p_remove;
  -- keep an opt-in only if the kept profile already has one (never create consent by merging)
  update public.customers set merged_into = p_keep, anonymized_at = now(), first_name = 'Zusammengeführt', last_name = '–',
         phone_display = null, phone_e164 = null, email = null, marketing_consent_at = null, marketing_consent_source = null
   where id = p_remove;
  insert into audit.log (actor_id, actor_role, db_role, action, table_name, record_id, reason, new_data)
  values ((select auth.uid()), private.current_app_role(), current_setting('role', true), 'customers_merged', 'public.customers',
          p_keep::text, trim(p_reason), jsonb_build_object('merged', p_remove));
end $$;

-- GDPR erasure: anonymise the person, keep appointment/price records for accounting.
create function public.anonymize_customer(p_customer uuid, p_reason text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if not private.has_permission('customers.view') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'Bitte eine Begründung angeben.' using errcode = '22023'; end if;
  if exists (select 1 from public.appointments where customer_id = p_customer and status in ('requested', 'confirmed') and coalesce(starts_at, now()) >= now()) then
    raise exception 'OFFENE_TERMINE: Es gibt noch offene oder künftige Termine. Bitte zuerst absagen.' using errcode = 'P0001';
  end if;
  delete from public.customer_notes where customer_id = p_customer;
  update public.appointments set customer_name = 'Gelöschter Kunde', customer_phone = null, customer_note = null where customer_id = p_customer;
  update public.customers set first_name = 'Gelöschter', last_name = 'Kunde', phone_display = null, phone_e164 = null, email = null,
         marketing_consent_at = null, marketing_consent_source = null, anonymized_at = now()
   where id = p_customer;
  if not found then raise exception 'Kunde nicht gefunden.' using errcode = '22023'; end if;
  insert into audit.log (actor_id, actor_role, db_role, action, table_name, record_id, reason)
  values ((select auth.uid()), private.current_app_role(), current_setting('role', true), 'customer_anonymized', 'public.customers', p_customer::text, trim(p_reason));
end $$;

-- Retention report (no deletion): customers without visits for p_months and without open appointments.
create function public.customer_retention_candidates(p_months int)
returns table (id uuid, last_activity timestamptz) language sql stable set search_path = '' as $$
  select c.id, greatest(c.created_at, max(coalesce(a.starts_at, a.created_at)))
    from public.customers c left join public.appointments a on a.customer_id = c.id
   where c.anonymized_at is null and c.merged_into is null
   group by c.id, c.created_at
  having greatest(c.created_at, max(coalesce(a.starts_at, a.created_at))) < now() - make_interval(months => greatest(p_months, 1))
     and not exists (select 1 from public.appointments x where x.customer_id = c.id and x.status in ('requested', 'confirmed'))
$$;


-- -------------------------------------------------------------------------------------
-- 7. Booking RPCs
-- -------------------------------------------------------------------------------------
-- Shared: snapshot services for an appointment.
create function private.add_appointment_services(p_appointment uuid, p_location uuid, p_audience public.audience, p_services jsonb)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare
  s     jsonb;
  pos   int := 0;
  v_svc public.services;
  v_pr  record;
  v_total int := 0;
  v_unknown boolean := false;
begin
  for s in select * from jsonb_array_elements(p_services) loop
    pos := pos + 1;
    select * into v_svc from public.services where id = s ->> 'service_id' and status = 'active' and is_bookable;
    if not found then raise exception 'LEISTUNG: Eine gewählte Leistung ist nicht buchbar.' using errcode = 'P0001'; end if;
    select * into v_pr from private.current_service_price(v_svc.id, p_audience, p_location, nullif(s ->> 'hair_length', '')::public.hair_length);
    if not found then raise exception 'LEISTUNG: Diese Leistung wird für den gewählten Bereich nicht angeboten.' using errcode = 'P0001'; end if;
    insert into public.appointment_services (appointment_id, position, service_id, service_name, hair_length, price_version_id,
                                             price_cents, price_is_from, duration_min, currency)
    values (p_appointment, pos, v_svc.id, v_svc.name, nullif(s ->> 'hair_length', '')::public.hair_length, v_pr.price_version_id,
            v_pr.price_cents, v_pr.price_is_from, v_pr.duration_min, v_pr.currency);
    if v_pr.duration_min is null then v_unknown := true; else v_total := v_total + v_pr.duration_min; end if;
  end loop;
  if pos = 0 then raise exception 'LEISTUNG: Bitte mindestens eine Leistung wählen.' using errcode = 'P0001'; end if;
  return case when v_unknown then null else v_total end;   -- NULL = duration not known from the catalogue
end $$;

-- PUBLIC request (callable ONLY with the secret key, after Turnstile + rate limit in the server).
create function public.submit_appointment_request(p jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_loc      uuid := private.default_location_id();
  v_aud      public.audience := (p ->> 'audience')::public.audience;
  v_date     date := (p ->> 'date')::date;
  v_time     time := (p ->> 'time')::time;
  v_phone    text := private.normalize_phone(p ->> 'phone');
  v_reason   text;
  v_customer uuid;
  v_existing public.appointments;
  v_id       uuid;
begin
  if v_phone is null then raise exception 'TELEFON: Bitte geben Sie eine gültige Telefonnummer an.' using errcode = 'P0001'; end if;
  v_reason := private.check_request(v_loc, v_aud, v_date, v_time);
  if v_reason is not null then raise exception 'ANFRAGE_%', v_reason using errcode = 'P0001'; end if;
  if (p ->> 'alt_time') is not null and private.check_request(v_loc, v_aud, v_date, (p ->> 'alt_time')::time) is not null then
    raise exception 'ANFRAGE_ALT_TIME' using errcode = 'P0001';
  end if;

  -- duplicate submission: same phone, wish date and area within 24 h → same request
  select a.* into v_existing from public.appointments a join public.customers c on c.id = a.customer_id
   where c.phone_e164 = v_phone and a.preferred_date = v_date and a.audience = v_aud and a.status = 'requested'
     and a.created_at > now() - interval '24 hours'
   order by a.created_at desc limit 1;
  if found then return jsonb_build_object('status', 'duplicate', 'reference', v_existing.reference); end if;

  -- existing customer (same phone + last name) or a new profile; nothing is merged automatically
  select id into v_customer from public.customers
   where phone_e164 = v_phone and lower(last_name) = lower(trim(p ->> 'last_name')) and merged_into is null and anonymized_at is null
   order by created_at limit 1;
  if v_customer is null then
    insert into public.customers (first_name, last_name, phone_display, email, audience, source, legal_basis, privacy_notice_version,
                                  marketing_consent_at, marketing_consent_source)
    values (trim(p ->> 'first_name'), trim(p ->> 'last_name'), trim(p ->> 'phone'), nullif(lower(trim(p ->> 'email')), ''), v_aud,
            'online_anfrage', 'vertragsanbahnung', p ->> 'privacy_version',
            case when (p ->> 'marketing')::boolean then now() end, case when (p ->> 'marketing')::boolean then 'Online-Anfrage' end)
    returning id into v_customer;
  elsif (p ->> 'marketing')::boolean then
    update public.customers set marketing_consent_at = coalesce(marketing_consent_at, now()), marketing_consent_source = coalesce(marketing_consent_source, 'Online-Anfrage'),
           marketing_withdrawn_at = null where id = v_customer;
  end if;

  perform set_config('app.appointment_action', 'online angefragt', true);
  insert into public.appointments (location_id, customer_id, customer_name, customer_phone, audience, status, source,
                                   preferred_date, preferred_time, alternative_time, customer_note)
  values (v_loc, v_customer, trim(p ->> 'first_name') || ' ' || trim(p ->> 'last_name'), trim(p ->> 'phone'), v_aud, 'requested', 'online',
          v_date, v_time, nullif(p ->> 'alt_time', '')::time, nullif(trim(p ->> 'message'), ''))
  returning id into v_id;
  perform private.add_appointment_services(v_id, v_loc, v_aud, jsonb_build_array(jsonb_build_object('service_id', p ->> 'service_id')));
  return jsonb_build_object('status', 'created', 'reference', (select reference from public.appointments where id = v_id));
end $$;

-- ADMIN: create an appointment (phone, walk-in, from a request) — confirmed or requested.
create function public.create_appointment(p jsonb)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_loc      uuid := coalesce(nullif(p ->> 'location_id', '')::uuid, private.default_location_id());
  v_aud      public.audience := (p ->> 'audience')::public.audience;
  v_src      public.appointment_source := coalesce(nullif(p ->> 'source', ''), 'telefon')::public.appointment_source;
  v_status   public.appointment_status := coalesce(nullif(p ->> 'status', ''), 'confirmed')::public.appointment_status;
  v_emp      uuid := nullif(p ->> 'employee_id', '')::uuid;
  v_customer uuid := nullif(p ->> 'customer_id', '')::uuid;
  v_c        public.customers;
  v_id       uuid;
  v_dur      int;
  v_start    timestamptz;
  v_issues   text[];
  v_svc_ids  text[];
begin
  if not private.has_permission('appointments.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if v_status not in ('confirmed', 'requested') then raise exception 'Ungültiger Status.' using errcode = '22023'; end if;
  if v_customer is null then
    insert into public.customers (first_name, last_name, phone_display, email, audience, source, legal_basis, created_by)
    values (trim(p ->> 'first_name'), trim(p ->> 'last_name'), nullif(trim(p ->> 'phone'), ''), nullif(lower(trim(p ->> 'email')), ''), v_aud,
            case v_src when 'walk_in' then 'vor_ort' else 'telefon' end, 'vertragsanbahnung', (select auth.uid()))
    returning id into v_customer;
  end if;
  select * into v_c from public.customers where id = v_customer and merged_into is null and anonymized_at is null;
  if not found then raise exception 'Kunde nicht gefunden.' using errcode = '22023'; end if;

  select array_agg(x ->> 'service_id') into v_svc_ids from jsonb_array_elements(p -> 'services') x;
  if (p ->> 'date') is not null and (p ->> 'time') is not null then
    v_start := private.local_to_utc((p ->> 'date')::date, (p ->> 'time')::time, coalesce(private.location_tz(v_loc), 'Europe/Berlin'));
  end if;

  perform set_config('app.appointment_action', 'angelegt (' || v_src || ')', true);
  insert into public.appointments (location_id, customer_id, customer_name, customer_phone, audience, status, source, employee_id,
                                   preferred_date, preferred_time, internal_note, created_by)
  values (v_loc, v_customer, v_c.first_name || ' ' || v_c.last_name, v_c.phone_display, v_aud, 'requested', v_src, v_emp,
          nullif(p ->> 'date', '')::date, nullif(p ->> 'time', '')::time, nullif(trim(p ->> 'internal_note'), ''), (select auth.uid()))
  returning id into v_id;
  v_dur := coalesce(nullif(p ->> 'duration_min', '')::int, private.add_appointment_services(v_id, v_loc, v_aud, p -> 'services'));
  if (p ->> 'duration_min') is not null then perform private.add_appointment_services(v_id, v_loc, v_aud, p -> 'services'); end if;

  if v_status = 'confirmed' then
    if v_emp is null then raise exception 'NO_EMPLOYEE: %', private.issue_message('NO_EMPLOYEE') using errcode = 'P0001'; end if;
    if v_dur is null or v_start is null then raise exception 'NO_DURATION: %', private.issue_message('NO_DURATION') using errcode = 'P0001'; end if;
    v_issues := private.appointment_issues(v_loc, v_aud, v_emp, v_start, v_start + make_interval(mins => v_dur), v_svc_ids, v_src, v_id);
    if cardinality(v_issues) > 0 then
      raise exception '%: %', v_issues[1], private.issue_message(v_issues[1]) using errcode = 'P0001';
    end if;
    perform set_config('app.appointment_action', 'bestätigt', true);
    update public.appointments set status = 'confirmed', starts_at = v_start, ends_at = v_start + make_interval(mins => v_dur), decided_by = (select auth.uid())
     where id = v_id;
  elsif v_start is not null and v_dur is not null then
    -- planned time of a request (does NOT block: the exclusion constraint covers confirmed only)
    perform set_config('app.appointment_action', 'Zeit vorgemerkt', true);
    update public.appointments set starts_at = v_start, ends_at = v_start + make_interval(mins => v_dur) where id = v_id;
  end if;
  return v_id;
exception when exclusion_violation then
  raise exception 'OVERLAP: %', private.issue_message('OVERLAP') using errcode = 'P0001';
end $$;

-- Lifecycle actions: confirm | reject | cancel | complete | no_show | reschedule | assign | note
create function public.appointment_action(p_id uuid, p_action text, p jsonb default '{}'::jsonb)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  a        public.appointments;
  v_admin  boolean := private.has_permission('appointments.manage');
  v_own    boolean;
  v_bs     public.booking_settings;
  v_emp    uuid;
  v_start  timestamptz;
  v_dur    int;
  v_issues text[];
  v_svcs   text[];
  v_tz     text;
  v_reason text := nullif(trim(coalesce(p ->> 'reason', '')), '');
begin
  select * into a from public.appointments where id = p_id for update;
  if not found then raise exception 'Termin nicht gefunden.' using errcode = '42501'; end if;
  v_own := a.employee_id is not null and a.employee_id = private.current_employee_id();
  select * into v_bs from public.booking_settings where location_id = a.location_id;
  v_tz := coalesce(private.location_tz(a.location_id), 'Europe/Berlin');

  -- authorization per action
  if not v_admin then
    if not v_own or not private.has_permission('appointments.view_own') then raise exception 'Termin nicht gefunden.' using errcode = '42501'; end if;
    if p_action in ('confirm', 'reject') and not (private.has_permission('appointments.decide_own') and v_bs.staff_may_decide_own) then
      raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
    if p_action = 'cancel' and not (private.has_permission('appointments.cancel_own') and v_bs.staff_may_cancel_own) then
      raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
    if p_action in ('reschedule', 'assign') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
    if p_action in ('confirm') and (p ? 'employee_id' or p ? 'date' or p ? 'time' or p ? 'duration_min') then
      raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  end if;
  perform set_config('app.appointment_note', coalesce(v_reason, nullif(trim(coalesce(p ->> 'note', '')), ''), ''), true);
  select array_agg(service_id) into v_svcs from public.appointment_services where appointment_id = a.id;

  if p_action in ('confirm', 'reschedule') then
    if p_action = 'confirm' and a.status <> 'requested' then raise exception 'Nur Anfragen können bestätigt werden.' using errcode = 'P0001'; end if;
    if p_action = 'reschedule' and a.status not in ('requested', 'confirmed') then raise exception 'Dieser Termin kann nicht verschoben werden.' using errcode = 'P0001'; end if;
    v_emp := coalesce(nullif(p ->> 'employee_id', '')::uuid, a.employee_id);
    v_start := case when (p ->> 'date') is not null and (p ->> 'time') is not null
                    then private.local_to_utc((p ->> 'date')::date, (p ->> 'time')::time, v_tz)
                    when a.starts_at is not null then a.starts_at
                    when a.preferred_date is not null and a.preferred_time is not null then private.local_to_utc(a.preferred_date, a.preferred_time, v_tz)
               end;
    v_dur := coalesce(nullif(p ->> 'duration_min', '')::int,
                      case when a.starts_at is not null then (extract(epoch from (a.ends_at - a.starts_at)) / 60)::int end,
                      (select case when bool_and(duration_min is not null) then sum(duration_min)::int end from public.appointment_services where appointment_id = a.id));
    if v_emp is null then raise exception 'NO_EMPLOYEE: %', private.issue_message('NO_EMPLOYEE') using errcode = 'P0001'; end if;
    if v_dur is null or v_dur not between 5 and 480 or v_start is null then raise exception 'NO_DURATION: %', private.issue_message('NO_DURATION') using errcode = 'P0001'; end if;
    if a.status = 'confirmed' or p_action = 'confirm' then
      v_issues := private.appointment_issues(a.location_id, a.audience, v_emp, v_start, v_start + make_interval(mins => v_dur), v_svcs, a.source, a.id);
      if cardinality(v_issues) > 0 then raise exception '%: %', v_issues[1], private.issue_message(v_issues[1]) using errcode = 'P0001'; end if;
    end if;
    perform set_config('app.appointment_action', case p_action when 'confirm' then 'bestätigt' else 'verschoben' end, true);
    update public.appointments
       set status = case when p_action = 'confirm' then 'confirmed'::public.appointment_status else status end,
           employee_id = v_emp,
           starts_at = case when p_action = 'confirm' or status = 'confirmed' then v_start else starts_at end,
           ends_at = case when p_action = 'confirm' or status = 'confirmed' then v_start + make_interval(mins => v_dur) else ends_at end,
           preferred_date = case when status = 'requested' and p_action = 'reschedule' then (v_start at time zone v_tz)::date else preferred_date end,
           preferred_time = case when status = 'requested' and p_action = 'reschedule' then (v_start at time zone v_tz)::time else preferred_time end,
           decided_by = case when p_action = 'confirm' then (select auth.uid()) else decided_by end
     where id = a.id;
  elsif p_action = 'reject' then
    if a.status <> 'requested' then raise exception 'Nur Anfragen können abgelehnt werden.' using errcode = 'P0001'; end if;
    if v_reason is null or length(v_reason) < 3 then raise exception 'Bitte eine Begründung angeben.' using errcode = '22023'; end if;
    perform set_config('app.appointment_action', 'abgelehnt', true);
    update public.appointments set status = 'rejected', decision_reason = v_reason, decided_by = (select auth.uid()) where id = a.id;
  elsif p_action = 'cancel' then
    if a.status not in ('requested', 'confirmed') then raise exception 'Dieser Termin kann nicht storniert werden.' using errcode = 'P0001'; end if;
    if v_reason is null or length(v_reason) < 3 then raise exception 'Bitte eine Begründung angeben.' using errcode = '22023'; end if;
    perform set_config('app.appointment_action', 'storniert', true);
    update public.appointments set status = 'cancelled', decision_reason = v_reason, decided_by = (select auth.uid()) where id = a.id;
  elsif p_action in ('complete', 'no_show') then
    if a.status <> 'confirmed' then raise exception 'Nur bestätigte Termine können abgeschlossen werden.' using errcode = 'P0001'; end if;
    if a.starts_at > now() then raise exception 'Der Termin hat noch nicht begonnen.' using errcode = 'P0001'; end if;
    perform set_config('app.appointment_action', case p_action when 'complete' then 'abgeschlossen' else 'nicht erschienen' end, true);
    update public.appointments set status = case p_action when 'complete' then 'completed'::public.appointment_status else 'no_show' end where id = a.id;
  elsif p_action = 'assign' then
    if a.status not in ('requested', 'confirmed') then raise exception 'Dieser Termin kann nicht zugewiesen werden.' using errcode = 'P0001'; end if;
    v_emp := nullif(p ->> 'employee_id', '')::uuid;
    if a.status = 'confirmed' then
      if v_emp is null then raise exception 'NO_EMPLOYEE: %', private.issue_message('NO_EMPLOYEE') using errcode = 'P0001'; end if;
      v_issues := private.appointment_issues(a.location_id, a.audience, v_emp, a.starts_at, a.ends_at, v_svcs, a.source, a.id);
      if cardinality(v_issues) > 0 then raise exception '%: %', v_issues[1], private.issue_message(v_issues[1]) using errcode = 'P0001'; end if;
    end if;
    perform set_config('app.appointment_action', 'zugewiesen', true);
    update public.appointments set employee_id = v_emp where id = a.id;
  elsif p_action = 'note' then
    if not v_admin then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
    perform set_config('app.appointment_action', 'Notiz', true);
    update public.appointments set internal_note = nullif(trim(coalesce(p ->> 'note', '')), '') where id = a.id;
  else
    raise exception 'Unbekannte Aktion.' using errcode = '22023';
  end if;
exception when exclusion_violation then
  raise exception 'OVERLAP: %', private.issue_message('OVERLAP') using errcode = 'P0001';
end $$;


-- -------------------------------------------------------------------------------------
-- 8. Triggers: created_by, audit
-- -------------------------------------------------------------------------------------
create trigger customer_notes_created before insert on public.customer_notes for each row execute function private.set_created_by();
create trigger audit_customers         after insert or update or delete on public.customers         for each row execute function audit.capture('first_name', 'last_name', 'phone_display', 'phone_e164', 'email');
create trigger audit_customer_notes    after insert or update or delete on public.customer_notes    for each row execute function audit.capture('text');
create trigger audit_appointments      after insert or update or delete on public.appointments      for each row execute function audit.capture('customer_name', 'customer_phone', 'customer_note', 'internal_note', 'decision_reason');


-- -------------------------------------------------------------------------------------
-- 9. RLS
-- -------------------------------------------------------------------------------------
alter table public.customers            enable row level security;
alter table public.customer_notes       enable row level security;
alter table public.appointments         enable row level security;
alter table public.appointment_services enable row level security;
alter table public.appointment_events   enable row level security;
alter table public.notification_events  enable row level security;

create policy customers_read on public.customers for select to authenticated using ((select private.has_permission('customers.view')));
create policy customers_insert on public.customers for insert to authenticated
  with check ((select private.has_permission('customers.view')) and (select private.mfa_ok()));
create policy customers_update on public.customers for update to authenticated
  using ((select private.has_permission('customers.view')) and (select private.mfa_ok()))
  with check ((select private.has_permission('customers.view')) and (select private.mfa_ok()));

create policy customer_notes_read on public.customer_notes for select to authenticated using ((select private.has_permission('customers.notes')));
create policy customer_notes_insert on public.customer_notes for insert to authenticated
  with check ((select private.has_permission('customers.notes')) and (select private.mfa_ok()));

-- staff: only appointments assigned to them (snapshot name/phone, no customer profile)
create policy appointments_read on public.appointments for select to authenticated
  using ((select private.has_permission('appointments.view_all'))
         or (employee_id = (select private.current_employee_id()) and (select private.has_permission('appointments.view_own'))));
create policy appointment_services_read on public.appointment_services for select to authenticated
  using (exists (select 1 from public.appointments a where a.id = appointment_id));
create policy appointment_events_read on public.appointment_events for select to authenticated
  using (exists (select 1 from public.appointments a where a.id = appointment_id));
create policy notification_events_read on public.notification_events for select to authenticated
  using ((select private.has_permission('appointments.view_all'))
         or (recipient_employee_id = (select private.current_employee_id())));


-- -------------------------------------------------------------------------------------
-- 10. Grants (no direct writes to appointments; customers editable by managers)
-- -------------------------------------------------------------------------------------
grant select on public.customers to authenticated;
grant insert (first_name, last_name, phone_display, email, audience, source, legal_basis, privacy_notice_version,
              marketing_consent_at, marketing_consent_source) on public.customers to authenticated;
grant update (first_name, last_name, phone_display, email, audience, marketing_consent_at, marketing_consent_source,
              marketing_withdrawn_at) on public.customers to authenticated;
grant select on public.customer_notes to authenticated;
grant insert (customer_id, text) on public.customer_notes to authenticated;
grant select on public.appointments, public.appointment_services, public.appointment_events, public.notification_events to authenticated;

revoke execute on function
  private.guard_appointment_services(), private.guard_appointment_events(), private.guard_appointment_status(),
  private.appointment_history(), private.appointment_issues(uuid, public.audience, uuid, timestamptz, timestamptz, text[], public.appointment_source, uuid),
  private.issue_message(text), private.normalize_phone(text), private.set_customer_phone(),
  private.add_appointment_services(uuid, uuid, public.audience, jsonb),
  public.appointment_conflicts(uuid, date, time, int, text[], public.audience, public.appointment_source, uuid),
  public.search_customers(text, int, int), public.customer_duplicates(uuid), public.merge_customers(uuid, uuid, text),
  public.anonymize_customer(uuid, text), public.customer_retention_candidates(int),
  public.submit_appointment_request(jsonb), public.create_appointment(jsonb), public.appointment_action(uuid, text, jsonb)
from public, anon, authenticated, service_role;

grant execute on function
  public.appointment_conflicts(uuid, date, time, int, text[], public.audience, public.appointment_source, uuid),
  public.search_customers(text, int, int), public.customer_duplicates(uuid), public.merge_customers(uuid, uuid, text),
  public.anonymize_customer(uuid, text), public.customer_retention_candidates(int),
  public.create_appointment(jsonb), public.appointment_action(uuid, text, jsonb),
  private.normalize_phone(text)            -- used inside search_customers (caller's rights)
to authenticated;
grant execute on function public.submit_appointment_request(jsonb) to service_role;
