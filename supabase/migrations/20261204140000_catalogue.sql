-- =====================================================================================
-- Phase 5B · Step 3 · Services, pricing catalogue, employee service assignments
-- See docs/PHASE_5B_ARCHITECTURE.md §17.
--
-- Seed = src/content/data/catalogue.ts ONLY (official salon price list, Dec 2026):
--   3 categories (audience pages), 19 services, 22 audience prices, Damen by hair length.
--   Durations are unknown in the source → NULL. No employees known → no assignments.
-- Money: integer cents (never floating point), currency EUR.
-- Additive only; no Step-1/2 object is changed.
-- =====================================================================================


-- -------------------------------------------------------------------------------------
-- 1. Types
-- -------------------------------------------------------------------------------------
create type public.service_status as enum ('active', 'inactive', 'archived');
create type public.hair_length    as enum ('kurz', 'mittel', 'lang');


-- -------------------------------------------------------------------------------------
-- 2. Categories (the Herren / Damen / Kinder pages of catalogue.ts)
-- -------------------------------------------------------------------------------------
create table public.service_categories (
  id               text primary key check (id ~ '^[a-z0-9][a-z0-9-]*$'),
  audience         public.audience not null unique,
  label            text not null check (length(trim(label)) between 2 and 60),
  numeral          text not null check (numeral ~ '^[0-9]{2}$'),
  sort_order       int not null check (sort_order between 0 and 1000),
  is_visible       boolean not null default true,
  eyebrow          text not null,
  title            text not null,
  title_italic     text not null,
  intro            text not null,
  teaser           text not null,
  hero_image_id    text not null check (hero_image_id ~ '^[a-z0-9][a-z0-9-]*$'),
  detail_image_id  text not null check (detail_image_id ~ '^[a-z0-9][a-z0-9-]*$'),
  principles       jsonb not null default '[]' check (jsonb_typeof(principles) = 'array'),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  updated_by       uuid references auth.users (id) on delete set null
);

insert into public.service_categories
  (id, audience, label, numeral, sort_order, is_visible, eyebrow, title, title_italic, intro, teaser, hero_image_id, detail_image_id, principles)
values
  ('herren', 'herren', 'Herren', '01', 1, true, 'Friseur für Herren', 'Herren', 'Klar, präzise, gepflegt.',
   'Vom klassischen Schnitt bis zur Bartrasur: saubere Linien, sorgfältige Arbeit und ein Ergebnis, das zu Ihnen passt.',
   'Haarschnitt, Bart und Pflege für Herren.', 'herren-profile', 'herren-cut',
   '[{"title":"Haarschnitt","text":"Ob klassisch oder modern – präzise geschnitten und sauber ausgearbeitet."},
     {"title":"Bart","text":"Rasur und Kontur mit Ruhe und Sorgfalt."},
     {"title":"Pflege","text":"Die kleinen Details, die den Unterschied machen."}]'),
  ('damen', 'damen', 'Damen', '02', 2, true, 'Friseur für Damen', 'Damen', 'Schnitt, Farbe, Form.',
   'Ein Haarschnitt, der zu Ihnen passt – zu Ihrem Gesicht, Ihrem Alltag und Ihrem Stil. Wir hören zu, beraten ehrlich und arbeiten mit Ruhe und Präzision.',
   'Schnitt, Farbe und Styling für Damen.', 'damen-portrait', 'damen-curls',
   '[{"title":"Beratung","text":"Am Anfang steht das Gespräch: Was wünschen Sie sich, was passt zu Ihrem Haar?"},
     {"title":"Schnitt","text":"Sorgfältig geschnitten, damit die Form auch nach Wochen noch sitzt."},
     {"title":"Farbe & Styling","text":"Von dezenter Auffrischung bis zum neuen Look – abgestimmt auf Sie."}]'),
  ('kinder', 'kinder', 'Kinder', '03', 3, true, 'Friseur für Kinder', 'Kinder', 'Mit Geduld und Ruhe.',
   'Ein entspannter Friseurbesuch für die Kleinen: mit Zeit, Geduld und einem freundlichen Umgang – damit sich Kinder und Eltern wohlfühlen.',
   'Entspannte Haarschnitte für Kinder.', 'kinder-portrait', 'kinder-clipper',
   '[{"title":"Zeit","text":"Wir nehmen uns die Zeit, die Ihr Kind braucht."},
     {"title":"Ruhe","text":"Eine ruhige Atmosphäre, in der sich Kinder sicher fühlen."},
     {"title":"Familie","text":"Sie möchten als Familie gemeinsam kommen? Sprechen Sie uns gerne an."}]');


-- -------------------------------------------------------------------------------------
-- 3. Services
--    status: active (offered) / inactive (temporarily not offered) / archived (retired;
--    kept for history, never shown or bookable). is_visible = shown on the website.
--    is_bookable = may be chosen in requests / bookings.
-- -------------------------------------------------------------------------------------
create table public.services (
  id           text primary key check (id ~ '^[a-z0-9][a-z0-9-]*$' and length(id) <= 80),
  name         text not null check (length(trim(name)) between 2 and 120),
  description  text check (description is null or length(description) <= 1000),
  source       text not null default 'salon' check (source in ('flyer', 'salon')),
  sort_order   int not null check (sort_order between 0 and 10000),
  status       public.service_status not null default 'active',
  is_visible   boolean not null default true,
  is_bookable  boolean not null default true,
  archived_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  updated_by   uuid references auth.users (id) on delete set null,
  constraint services_archived_consistent check (
    (status = 'archived') = (archived_at is not null)
    and (status <> 'archived' or (not is_visible and not is_bookable)))
);
create unique index services_name_unique on public.services (lower(name)) where status <> 'archived';

insert into public.services (id, name, description, source, sort_order) values
  ('haarschnitt',                'Haarschnitt',                                null,                 'flyer',  1),
  ('haarschnitt-schere',         'Haarschnitt mit Schere oder Kartenzahlung',  null,                 'flyer',  2),
  ('bartrasur',                  'Bartrasur',                                  null,                 'flyer',  3),
  ('cut-and-go',                 'Cut & go',                                   null,                 'flyer',  4),
  ('waschen-schneiden-foehnen',  'Waschen / Schneiden / Föhnen',               null,                 'flyer',  5),
  ('waschen-foehnen',            'Waschen / Föhnen',                           null,                 'flyer',  6),
  ('waschen-legen',              'Waschen / Legen',                            null,                 'flyer',  7),
  ('waschen-styling',            'Waschen & Stylen',                           null,                 'flyer',  8),
  ('faerben',                    'Färben',                                     null,                 'flyer',  9),
  ('toenung',                    'Tönung',                                     null,                 'flyer', 10),
  ('folienstraehnen',            'Foliensträhnen',                             null,                 'flyer', 11),
  ('kammstraehnen',              'Kammsträhnen',                               null,                 'flyer', 12),
  ('conditioner',                'Conditioner',                                null,                 'flyer', 13),
  ('dauerwelle',                 'Dauerwelle',                                 null,                 'flyer', 14),
  ('augenbrauen-zupfen',         'Augenbrauen zupfen',                         'Herren: mit Faden.', 'flyer', 15),
  ('augenbrauen-faerben',        'Augenbrauen färben',                         null,                 'flyer', 16),
  ('wimpern-faerben',            'Wimpern färben',                             null,                 'flyer', 17),
  ('kinderhaarschnitt-jungen',   'Kinderhaarschnitt Jungen',                   null,                 'flyer', 18),
  ('kinderhaarschnitt-maedchen', 'Kinderhaarschnitt Mädchen (bis 13 Jahre)',   null,                 'flyer', 19);


-- -------------------------------------------------------------------------------------
-- 4. Current prices: one row per service × audience (× optional location).
--    No row = not offered for that audience. price_cents NULL = "Preis auf Anfrage".
--    Hair-length prices are optional (only Damen services use them today); when present,
--    price_cents must equal the lowest length price (same rule as catalogue.ts).
--    location_id NULL = valid for every location; a location row overrides it.
-- -------------------------------------------------------------------------------------
create table public.service_prices (
  id                  uuid primary key default gen_random_uuid(),
  service_id          text not null references public.services (id) on delete restrict,
  audience            public.audience not null,
  location_id         uuid references public.locations (id) on delete cascade,
  price_cents         int check (price_cents between 0 and 100000),
  price_is_from       boolean not null default false,
  price_kurz_cents    int check (price_kurz_cents between 0 and 100000),
  price_mittel_cents  int check (price_mittel_cents between 0 and 100000),
  price_lang_cents    int check (price_lang_cents between 0 and 100000),
  duration_min        int check (duration_min between 5 and 480),
  currency            char(3) not null default 'EUR' check (currency ~ '^[A-Z]{3}$'),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  updated_by          uuid references auth.users (id) on delete set null,
  constraint service_prices_length_consistent check (
    (price_kurz_cents is null and price_mittel_cents is null and price_lang_cents is null)
    or price_cents = least(price_kurz_cents, price_mittel_cents, price_lang_cents)),
  constraint service_prices_unique unique nulls not distinct (service_id, audience, location_id)
);
create index service_prices_service on public.service_prices (service_id);

insert into public.service_prices
  (service_id, audience, price_cents, price_is_from, price_kurz_cents, price_mittel_cents, price_lang_cents)
values
  ('haarschnitt',                'herren', 2500, true,  null, null, null),
  ('haarschnitt-schere',         'herren', 2900, true,  null, null, null),
  ('bartrasur',                  'herren', 1500, true,  null, null, null),
  ('cut-and-go',                 'damen',  3300, false, 3300, 3600, 3900),
  ('waschen-schneiden-foehnen',  'damen',  4700, false, 4700, 5200, 5900),
  ('waschen-foehnen',            'damen',  2800, false, 2800, 3200, 3700),
  ('waschen-legen',              'damen',  2800, false, 2800, 3200, 3700),
  ('waschen-styling',            'herren', 1000, false, null, null, null),
  ('faerben',                    'herren', 2900, true,  null, null, null),
  ('faerben',                    'damen',  4800, false, 4800, 5500, 7300),
  ('toenung',                    'damen',  4900, false, 4900, 5200, 5800),
  ('folienstraehnen',            'damen',  5800, true,  5800, 6700, 9100),
  ('kammstraehnen',              'damen',  2500, false, 2500, 3000, null),
  ('conditioner',                'damen',   400, true,  null, null, null),
  ('dauerwelle',                 'herren', 4500, true,  null, null, null),
  ('dauerwelle',                 'damen',  6200, true,  6200, 6700, 7500),
  ('augenbrauen-zupfen',         'herren', 1000, true,  null, null, null),
  ('augenbrauen-zupfen',         'damen',  1000, false, null, null, null),
  ('augenbrauen-faerben',        'damen',  1000, false, null, null, null),
  ('wimpern-faerben',            'damen',  1200, false, null, null, null),
  ('kinderhaarschnitt-jungen',   'kinder', 2000, true,  null, null, null),
  ('kinderhaarschnitt-maedchen', 'kinder', 2800, true,  null, null, null);


-- -------------------------------------------------------------------------------------
-- 5. Price history (immutable). Every insert/update/delete of a current price writes a
--    version; future appointments store the version id as their price snapshot.
-- -------------------------------------------------------------------------------------
create table public.service_price_history (
  id                  uuid primary key default gen_random_uuid(),
  service_price_id    uuid not null,                     -- no FK: the current row may be deleted later
  service_id          text not null references public.services (id) on delete restrict,
  audience            public.audience not null,
  location_id         uuid references public.locations (id) on delete restrict,
  price_cents         int,
  price_is_from       boolean not null,
  price_kurz_cents    int,
  price_mittel_cents  int,
  price_lang_cents    int,
  duration_min        int,
  currency            char(3) not null,
  valid_from          timestamptz not null,
  valid_to            timestamptz,
  changed_by          uuid,
  constraint service_price_history_period check (valid_to is null or valid_to >= valid_from)
);
create unique index service_price_history_one_open on public.service_price_history (service_price_id) where valid_to is null;
create index service_price_history_lookup on public.service_price_history (service_id, audience, valid_from);

create function private.record_price_history()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
begin
  if tg_op in ('UPDATE', 'DELETE') then
    if tg_op = 'UPDATE'
       and (new.price_cents, new.price_is_from, new.price_kurz_cents, new.price_mittel_cents, new.price_lang_cents,
            new.duration_min, new.currency, new.location_id, new.service_id, new.audience)
           is not distinct from
           (old.price_cents, old.price_is_from, old.price_kurz_cents, old.price_mittel_cents, old.price_lang_cents,
            old.duration_min, old.currency, old.location_id, old.service_id, old.audience) then
      return null;                                     -- nothing price-relevant changed
    end if;
    update public.service_price_history set valid_to = v_now
     where service_price_id = old.id and valid_to is null;
  end if;

  if tg_op in ('INSERT', 'UPDATE') then
    insert into public.service_price_history
      (service_price_id, service_id, audience, location_id, price_cents, price_is_from, price_kurz_cents,
       price_mittel_cents, price_lang_cents, duration_min, currency, valid_from, changed_by)
    values
      (new.id, new.service_id, new.audience, new.location_id, new.price_cents, new.price_is_from, new.price_kurz_cents,
       new.price_mittel_cents, new.price_lang_cents, new.duration_min, new.currency, v_now, (select auth.uid()));
  end if;
  return null;
end $$;

-- History rows can only be closed once (valid_to NULL → value); nothing else changes, nothing
-- is deleted — also for the owner.
create function private.guard_price_history()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Die Preishistorie ist unveränderlich.' using errcode = '42501';
  end if;
  if old.valid_to is not null or new.valid_to is null
     or (new.id, new.service_price_id, new.service_id, new.audience, new.location_id, new.price_cents, new.price_is_from,
         new.price_kurz_cents, new.price_mittel_cents, new.price_lang_cents, new.duration_min, new.currency,
         new.valid_from, new.changed_by)
        is distinct from
        (old.id, old.service_price_id, old.service_id, old.audience, old.location_id, old.price_cents, old.price_is_from,
         old.price_kurz_cents, old.price_mittel_cents, old.price_lang_cents, old.duration_min, old.currency,
         old.valid_from, old.changed_by) then
    raise exception 'Die Preishistorie ist unveränderlich.' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger service_price_history_guard before update or delete on public.service_price_history
  for each row execute function private.guard_price_history();
create trigger service_price_history_no_truncate before truncate on public.service_price_history
  for each statement execute function audit.prevent_mutation();

-- Initial versions for the seeded prices.
insert into public.service_price_history
  (service_price_id, service_id, audience, location_id, price_cents, price_is_from, price_kurz_cents,
   price_mittel_cents, price_lang_cents, duration_min, currency, valid_from)
select id, service_id, audience, location_id, price_cents, price_is_from, price_kurz_cents,
       price_mittel_cents, price_lang_cents, duration_min, currency, created_at
from public.service_prices;

create trigger service_prices_history after insert or update or delete on public.service_prices
  for each row execute function private.record_price_history();


-- -------------------------------------------------------------------------------------
-- 6. Employee ↔ service assignments (no public access; ids only, no personal data)
-- -------------------------------------------------------------------------------------
create table public.employee_services (
  employee_id            uuid not null references public.employees (id) on delete cascade,
  service_id             text not null references public.services (id) on delete restrict,
  duration_override_min  int check (duration_override_min between 5 and 480),
  created_at             timestamptz not null default now(),
  created_by             uuid references auth.users (id) on delete set null,
  primary key (employee_id, service_id)
);
create index employee_services_service on public.employee_services (service_id);


-- -------------------------------------------------------------------------------------
-- 7. Guards
-- -------------------------------------------------------------------------------------
-- Archiving stamps archived_at and hides the service; restoring clears it.
create function private.guard_services()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'archived' and (tg_op = 'INSERT' or old.status <> 'archived') then
    new.archived_at := now();
    new.is_visible  := false;
    new.is_bookable := false;
  elsif new.status <> 'archived' and tg_op = 'UPDATE' and old.status = 'archived' then
    new.archived_at := null;
  end if;
  return new;
end $$;

create trigger services_guard before insert or update on public.services
  for each row execute function private.guard_services();

create function private.guard_employee_services()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.services s where s.id = new.service_id and s.status = 'archived') then
    raise exception 'Archivierte Leistungen können nicht zugewiesen werden.' using errcode = '23514';
  end if;
  if not exists (select 1 from public.employees e where e.id = new.employee_id and e.is_active) then
    raise exception 'Der Mitarbeiter ist nicht aktiv.' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger employee_services_guard before insert or update on public.employee_services
  for each row execute function private.guard_employee_services();


-- -------------------------------------------------------------------------------------
-- 8. Price lookup for future bookings (snapshot = history version id)
--    Location-specific price wins over the all-locations price. With a hair length, the
--    length price is returned (no row if that length is not offered).
-- -------------------------------------------------------------------------------------
create function private.current_service_price(p_service text, p_audience public.audience,
                                              p_location uuid default null, p_length public.hair_length default null)
returns table (price_version_id uuid, price_cents int, price_is_from boolean, duration_min int, currency char(3))
language sql stable security definer set search_path = '' as $$
  with p as (
    select sp.*
      from public.service_prices sp
      join public.services s on s.id = sp.service_id
     where sp.service_id = p_service and sp.audience = p_audience
       and s.status = 'active'
       and (sp.location_id is null or sp.location_id = p_location)
     order by (sp.location_id is not null) desc
     limit 1
  )
  select h.id,
         case when p_length is null
                or (p.price_kurz_cents is null and p.price_mittel_cents is null and p.price_lang_cents is null)
              then p.price_cents
              else case p_length when 'kurz' then p.price_kurz_cents when 'mittel' then p.price_mittel_cents
                                 else p.price_lang_cents end
         end,
         p.price_is_from, p.duration_min, p.currency
    from p
    join public.service_price_history h on h.service_price_id = p.id and h.valid_to is null
   where p_length is null
      or (p.price_kurz_cents is null and p.price_mittel_cents is null and p.price_lang_cents is null)
      or case p_length when 'kurz' then p.price_kurz_cents when 'mittel' then p.price_mittel_cents
                       else p.price_lang_cents end is not null
$$;


-- -------------------------------------------------------------------------------------
-- 9. updated_by / created_by / audit
-- -------------------------------------------------------------------------------------
create trigger service_categories_updated before update on public.service_categories for each row execute function private.set_updated_by();
create trigger services_updated            before update on public.services           for each row execute function private.set_updated_by();
create trigger services_created            before insert on public.services           for each row execute function private.set_updated_by();
create trigger service_prices_updated      before update on public.service_prices     for each row execute function private.set_updated_by();
create trigger service_prices_created      before insert on public.service_prices     for each row execute function private.set_updated_by();
create trigger employee_services_created   before insert on public.employee_services  for each row execute function private.set_created_by();

create trigger audit_service_categories after insert or update or delete on public.service_categories for each row execute function audit.capture();
create trigger audit_services           after insert or update or delete on public.services           for each row execute function audit.capture();
create trigger audit_service_prices     after insert or update or delete on public.service_prices     for each row execute function audit.capture();
create trigger audit_employee_services  after insert or update or delete on public.employee_services  for each row execute function audit.capture();


-- -------------------------------------------------------------------------------------
-- 10. Row Level Security
--     Public: visible categories; active + visible services; their prices.
--     Write catalogue: website.manage AND MFA. Assignments: employees.manage AND MFA.
-- -------------------------------------------------------------------------------------
alter table public.service_categories    enable row level security;
alter table public.services              enable row level security;
alter table public.service_prices        enable row level security;
alter table public.service_price_history enable row level security;
alter table public.employee_services     enable row level security;

create policy service_categories_public on public.service_categories for select to anon using (is_visible);
create policy service_categories_read   on public.service_categories for select to authenticated using (true);
create policy service_categories_update on public.service_categories for update to authenticated
  using ((select private.has_permission('website.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('website.manage')) and (select private.mfa_ok()));

create policy services_public on public.services for select to anon using (status = 'active' and is_visible);
create policy services_read   on public.services for select to authenticated using (true);
create policy services_insert on public.services for insert to authenticated
  with check ((select private.has_permission('website.manage')) and (select private.mfa_ok()));
create policy services_update on public.services for update to authenticated
  using ((select private.has_permission('website.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('website.manage')) and (select private.mfa_ok()));

-- The sub-select runs with anon's rights and therefore under the services_public policy.
create policy service_prices_public on public.service_prices for select to anon
  using (exists (select 1 from public.services s where s.id = service_id));
create policy service_prices_read   on public.service_prices for select to authenticated using (true);
create policy service_prices_insert on public.service_prices for insert to authenticated
  with check ((select private.has_permission('website.manage')) and (select private.mfa_ok()));
create policy service_prices_update on public.service_prices for update to authenticated
  using ((select private.has_permission('website.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('website.manage')) and (select private.mfa_ok()));
create policy service_prices_delete on public.service_prices for delete to authenticated
  using ((select private.has_permission('website.manage')) and (select private.mfa_ok()));

create policy price_history_read on public.service_price_history for select to authenticated
  using ((select private.has_permission('website.manage')) or (select private.has_permission('reports.view')));

create policy employee_services_read on public.employee_services for select to authenticated
  using (employee_id = (select private.current_employee_id()) or (select private.has_permission('employees.view')));
create policy employee_services_insert on public.employee_services for insert to authenticated
  with check ((select private.has_permission('employees.manage')) and (select private.mfa_ok()));
create policy employee_services_update on public.employee_services for update to authenticated
  using ((select private.has_permission('employees.manage')) and (select private.mfa_ok()))
  with check ((select private.has_permission('employees.manage')) and (select private.mfa_ok()));
create policy employee_services_delete on public.employee_services for delete to authenticated
  using ((select private.has_permission('employees.manage')) and (select private.mfa_ok()));


-- -------------------------------------------------------------------------------------
-- 11. Explicit grants (service_role: nothing; anon: public columns only)
-- -------------------------------------------------------------------------------------
grant select (id, audience, label, numeral, sort_order, is_visible, eyebrow, title, title_italic, intro, teaser,
              hero_image_id, detail_image_id, principles)
  on public.service_categories to anon;
grant select on public.service_categories to authenticated;
grant update (label, numeral, sort_order, is_visible, eyebrow, title, title_italic, intro, teaser,
              hero_image_id, detail_image_id, principles)
  on public.service_categories to authenticated;

-- status/is_visible are readable because the public policy filters on them (always
-- 'active'/true for anon rows).
grant select (id, name, description, sort_order, status, is_visible, is_bookable) on public.services to anon;
grant select on public.services to authenticated;
grant insert (id, name, description, source, sort_order, status, is_visible, is_bookable) on public.services to authenticated;
grant update (name, description, sort_order, status, is_visible, is_bookable) on public.services to authenticated;
-- no DELETE: services are archived, never deleted (history and future bookings keep them)

grant select (id, service_id, audience, location_id, price_cents, price_is_from, price_kurz_cents, price_mittel_cents,
              price_lang_cents, duration_min, currency)
  on public.service_prices to anon;
grant select, delete on public.service_prices to authenticated;
grant insert (service_id, audience, location_id, price_cents, price_is_from, price_kurz_cents, price_mittel_cents,
              price_lang_cents, duration_min, currency)
  on public.service_prices to authenticated;
grant update (price_cents, price_is_from, price_kurz_cents, price_mittel_cents, price_lang_cents, duration_min, currency)
  on public.service_prices to authenticated;

grant select on public.service_price_history to authenticated;   -- read-only, written by trigger

grant select, delete on public.employee_services to authenticated;
grant insert (employee_id, service_id, duration_override_min) on public.employee_services to authenticated;
grant update (duration_override_min) on public.employee_services to authenticated;

revoke execute on function
  private.record_price_history(),
  private.guard_price_history(),
  private.guard_services(),
  private.guard_employee_services(),
  private.current_service_price(text, public.audience, uuid, public.hair_length)
from public, anon, authenticated, service_role;
