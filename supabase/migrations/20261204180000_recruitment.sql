-- =====================================================================================
-- Phase 5B · Step 7 · Recruitment: vacancies, applications, private CV storage
-- See docs/PHASE_5B_ARCHITECTURE.md §21.
--
-- Nothing is seeded: no vacancy, no application, no retention period. Public submissions stay
-- impossible until the owner sets the privacy-notice version (recruitment_settings) AND the
-- Turnstile keys exist (checked in the app).
--
-- Security model of the CV bucket 'applications' (private, PDF only, 5 MB):
--   * upload: only the anonymous role, only into a single-use path that the server reserved
--     through submit_job_application (secret key, after Turnstile + rate limit). The path is
--     random and never returned to the browser.
--   * read:   only users with applications.manage (+MFA) AND a 2-minute access grant that
--     application_cv_access() creates together with an audit.access_log entry. Calling the
--     Storage API directly without that logged grant returns nothing.
--   * delete: only applications.manage (+MFA), only for files whose deletion was requested
--     (erasure), of aborted submissions or orphans, again with a grant.
--   * no update policy: a stored CV is never replaced.
-- =====================================================================================


-- -------------------------------------------------------------------------------------
-- 1. Types + settings
-- -------------------------------------------------------------------------------------
create type public.vacancy_status     as enum ('entwurf', 'veroeffentlicht', 'geschlossen', 'archiviert');
create type public.application_status as enum ('neu', 'in_pruefung', 'gespraech', 'angenommen', 'abgelehnt', 'zurueckgezogen', 'archiviert');

-- one row; every value NULL/unset until the owner decides (§21.6)
create table public.recruitment_settings (
  id                      boolean primary key default true check (id),
  unsolicited_enabled     boolean not null default true,        -- the existing Karriere text invites unsolicited applications
  privacy_notice_version  text check (privacy_notice_version is null or length(trim(privacy_notice_version)) between 1 and 40),
  retention_months        int  check (retention_months between 1 and 60),        -- after the decision; NULL = not approved
  retention_approved_at   timestamptz,
  retention_approved_by   uuid references auth.users (id) on delete set null,
  keep_on_file_months     int  check (keep_on_file_months between 1 and 60),     -- optional consent; NULL = not offered
  updated_at              timestamptz not null default now(),
  updated_by              uuid references auth.users (id) on delete set null
);
insert into public.recruitment_settings (id) values (true);

-- privacy-notice version for public appointment requests (Step 6 used a constant in code)
alter table public.booking_settings
  add column privacy_notice_version text check (privacy_notice_version is null or length(trim(privacy_notice_version)) between 1 and 40);


-- -------------------------------------------------------------------------------------
-- 2. Vacancies
-- -------------------------------------------------------------------------------------
create table public.job_vacancies (
  id               uuid primary key default gen_random_uuid(),
  title            text not null check (length(trim(title)) between 2 and 120),
  description      text not null default '' check (length(description) <= 5000),
  requirements     text not null default '' check (length(requirements) <= 5000),
  employment_type  text references public.employment_types (key),
  location_id      uuid not null default private.default_location_id() references public.locations (id),
  status           public.vacancy_status not null default 'entwurf',
  is_public        boolean not null default true,
  published_at     date,
  deadline         date,
  sort_order       int not null default 0,
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint job_vacancies_deadline check (deadline is null or published_at is null or deadline >= published_at)
);
create index job_vacancies_public on public.job_vacancies (status, sort_order);

create function private.vacancy_defaults()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'veroeffentlicht' and new.published_at is null then
    new.published_at := private.salon_today();
  end if;
  return new;
end $$;
create trigger job_vacancies_defaults before insert or update on public.job_vacancies for each row execute function private.vacancy_defaults();
create trigger job_vacancies_created  before insert on public.job_vacancies for each row execute function private.set_created_by();
create trigger job_vacancies_updated  before update on public.job_vacancies for each row execute function private.set_updated_at();

-- publicly visible = published, public, publication date reached, deadline not passed (salon time)
create function private.vacancy_is_open(p_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.job_vacancies v
                  where v.id = p_id and v.status = 'veroeffentlicht' and v.is_public
                    and v.published_at <= private.salon_today()
                    and (v.deadline is null or v.deadline >= private.salon_today()))
$$;


-- -------------------------------------------------------------------------------------
-- 3. Applications
-- -------------------------------------------------------------------------------------
create table public.job_applications (
  id                        uuid primary key default gen_random_uuid(),
  reference                 text not null unique default ('B-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))),
  vacancy_id                uuid references public.job_vacancies (id) on delete set null,
  vacancy_title             text not null check (length(vacancy_title) between 2 and 120),   -- snapshot ("Initiativbewerbung")
  first_name                text not null check (length(trim(first_name)) between 1 and 60),
  last_name                 text not null check (length(trim(last_name)) between 1 and 60),
  email                     text not null check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 254),
  phone                     text not null check (phone ~ '^[+0-9 ()/-]{6,20}$'),
  employment_preference     text check (employment_preference is null or length(employment_preference) <= 40),
  experience                text check (experience is null or length(experience) <= 40),
  message                   text check (message is null or length(message) <= 1500),
  status                    public.application_status not null default 'neu',
  -- intake: upload_ausstehend (server is uploading the CV) → vollstaendig, or abgebrochen
  intake                    text not null default 'vollstaendig' check (intake in ('upload_ausstehend', 'vollstaendig', 'abgebrochen')),
  legal_basis               public.legal_basis not null default 'vertragsanbahnung',
  privacy_notice_version    text not null check (length(privacy_notice_version) <= 40),
  privacy_accepted_at       timestamptz not null default now(),
  keep_on_file_consent_at   timestamptz,          -- optional, separate consent for longer retention
  keep_on_file_withdrawn_at timestamptz,
  cv_path                   text unique,
  cv_size                   int check (cv_size is null or cv_size between 1 and 5242880),
  cv_sha256                 text check (cv_sha256 is null or cv_sha256 ~ '^[0-9a-f]{64}$'),
  -- ungeprueft = passed the server checks, NOT virus-scanned; verdaechtig = quarantined; freigegeben = released by an admin
  cv_scan_status            text check (cv_scan_status in ('ungeprueft', 'verdaechtig', 'freigegeben')),
  interview_at              timestamptz,
  interview_note            text check (interview_note is null or length(interview_note) <= 500),
  decided_at                timestamptz,
  employee_id               uuid unique references public.employees (id) on delete set null,
  converted_at              timestamptz,
  converted_by              uuid references auth.users (id) on delete set null,
  erasure_requested_at      timestamptz,
  erasure_requested_by      uuid references auth.users (id) on delete set null,
  erasure_reason            text check (erasure_reason is null or length(erasure_reason) <= 300),
  received_at               timestamptz not null default now(),
  updated_at                timestamptz not null default now(),
  constraint job_applications_cv check ((cv_path is null) = (cv_scan_status is null))
);
create index job_applications_status  on public.job_applications (status, received_at desc) where intake = 'vollstaendig';
create index job_applications_email   on public.job_applications (email, received_at desc);
create index job_applications_vacancy on public.job_applications (vacancy_id);
create trigger job_applications_updated before update on public.job_applications for each row execute function private.set_updated_at();

create table public.job_application_notes (
  id              uuid primary key default gen_random_uuid(),
  application_id  uuid not null references public.job_applications (id) on delete cascade,
  text            text not null check (length(trim(text)) between 2 and 2000),
  created_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now()
);
create index job_application_notes_app on public.job_application_notes (application_id, created_at desc);
create trigger job_application_notes_created before insert on public.job_application_notes for each row execute function private.set_created_by();

create table public.job_application_events (
  id              bigint generated always as identity primary key,
  application_id  uuid not null references public.job_applications (id) on delete cascade,
  at              timestamptz not null default now(),
  actor_id        uuid references auth.users (id) on delete set null,
  action          text not null check (length(action) <= 40),
  from_status     public.application_status,
  to_status       public.application_status,
  note            text check (note is null or length(note) <= 500)
);
create index job_application_events_app on public.job_application_events (application_id, at);

-- history is immutable; rows disappear only together with the application (authorised erasure)
create function private.guard_application_events()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and (coalesce(current_setting('app.application_erasure', true), '') = 'on'
                           or coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on') then
    return old;
  end if;
  raise exception 'Der Bewerbungsverlauf kann nicht geändert werden.' using errcode = '42501';
end $$;
create trigger job_application_events_immutable before update or delete on public.job_application_events
  for each row execute function private.guard_application_events();

-- allowed status changes (also enforced for direct SQL)
create function private.application_transition_ok(p_from public.application_status, p_to public.application_status)
returns boolean language sql immutable set search_path = '' as $$
  select case p_from
    when 'neu'            then p_to in ('in_pruefung', 'gespraech', 'abgelehnt', 'zurueckgezogen')
    when 'in_pruefung'    then p_to in ('gespraech', 'angenommen', 'abgelehnt', 'zurueckgezogen')
    when 'gespraech'      then p_to in ('in_pruefung', 'angenommen', 'abgelehnt', 'zurueckgezogen')
    when 'angenommen'     then p_to in ('archiviert', 'zurueckgezogen')
    when 'abgelehnt'      then p_to = 'archiviert'
    when 'zurueckgezogen' then p_to = 'archiviert'
    else false
  end
$$;

create function private.guard_application_status()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status is distinct from old.status then
    if not private.application_transition_ok(old.status, new.status) then
      raise exception 'UEBERGANG: Dieser Statuswechsel ist nicht möglich.' using errcode = 'P0001';
    end if;
    if new.status = 'zurueckgezogen' and old.employee_id is not null then
      raise exception 'UEBERGANG: Bereits als Mitarbeiter übernommen.' using errcode = 'P0001';
    end if;
    if new.status in ('angenommen', 'abgelehnt', 'zurueckgezogen') then
      new.decided_at := now();
    end if;
  end if;
  return new;
end $$;
create trigger job_applications_status_guard before update on public.job_applications
  for each row execute function private.guard_application_status();


-- -------------------------------------------------------------------------------------
-- 4. Upload slots, access grants, notification events
-- -------------------------------------------------------------------------------------
create table private.cv_upload_slots (
  path            text primary key,
  application_id  uuid not null references public.job_applications (id) on delete cascade,
  token           uuid not null default gen_random_uuid(),
  expires_at      timestamptz not null default now() + interval '15 minutes',
  used_at         timestamptz
);
create table private.cv_access_grants (
  id          bigint generated always as identity primary key,
  user_id     uuid not null,
  path        text not null,
  purpose     text not null check (purpose in ('lesen', 'loeschen')),
  expires_at  timestamptz not null default now() + interval '2 minutes'
);
create index cv_access_grants_lookup on private.cv_access_grants (path, user_id, expires_at);
alter table private.cv_upload_slots  enable row level security;
alter table private.cv_access_grants enable row level security;

alter table public.notification_events drop constraint notification_events_kind_check;
alter table public.notification_events
  add column application_id uuid references public.job_applications (id) on delete cascade,
  add constraint notification_events_kind_check check (kind in (
    'appointment_requested', 'appointment_confirmed', 'appointment_rejected', 'appointment_rescheduled',
    'appointment_cancelled', 'appointment_assigned', 'application_received', 'application_status_changed'));


-- -------------------------------------------------------------------------------------
-- 5. Storage bucket + policy helpers
-- -------------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('applications', 'applications', false, 5242880, array['application/pdf'])
on conflict (id) do nothing;

-- anon may insert exactly a reserved, unused, unexpired path
create function private.cv_upload_allowed(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.cv_upload_slots s
                  where s.path = p_name and s.used_at is null and s.expires_at > now())
$$;

-- read needs the permission AND a fresh grant created by application_cv_access (logged)
create function private.cv_read_allowed(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.has_permission('applications.manage')
     and exists (select 1 from private.cv_access_grants g
                  where g.path = p_name and g.user_id = (select auth.uid()) and g.expires_at > now())
$$;

-- delete: erasure requested, aborted submission or orphan — never a live CV
create function private.cv_delete_allowed(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.has_permission('applications.manage')
     and exists (select 1 from private.cv_access_grants g
                  where g.path = p_name and g.user_id = (select auth.uid()) and g.purpose = 'loeschen' and g.expires_at > now())
     and (not exists (select 1 from public.job_applications a where a.cv_path = p_name)
          or exists (select 1 from public.job_applications a
                      where a.cv_path = p_name and (a.erasure_requested_at is not null or a.intake = 'abgebrochen')))
$$;

create function private.cv_object_exists(p_path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_path is not null and exists (select 1 from storage.objects o where o.bucket_id = 'applications' and o.name = p_path)
$$;

create policy applications_cv_insert on storage.objects for insert to anon
  with check (bucket_id = 'applications' and private.cv_upload_allowed(name));
create policy applications_cv_read on storage.objects for select to authenticated
  using (bucket_id = 'applications' and private.cv_read_allowed(name));
create policy applications_cv_delete on storage.objects for delete to authenticated
  using (bucket_id = 'applications' and private.cv_delete_allowed(name));


-- -------------------------------------------------------------------------------------
-- 6. Shared helpers
-- -------------------------------------------------------------------------------------
create function private.require_recruiter()
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_permission('applications.manage') then
    raise exception 'Keine Berechtigung.' using errcode = '42501';
  end if;
end $$;

create function private.application_event(p_app uuid, p_action text, p_from public.application_status default null,
                                          p_to public.application_status default null, p_note text default null)
returns void language sql volatile security definer set search_path = '' as $$
  insert into public.job_application_events (application_id, actor_id, action, from_status, to_status, note)
  values (p_app, (select auth.uid()), p_action, p_from, p_to, left(p_note, 500));
$$;

create function private.application_notify(p_app uuid, p_kind text, p_payload jsonb)
returns void language sql volatile security definer set search_path = '' as $$
  insert into public.notification_events (kind, application_id, recipient_scope, payload)
  values (p_kind, p_app, 'admins', p_payload);
$$;


-- -------------------------------------------------------------------------------------
-- 7. Public submission (secret key only; the server checked origin, honeypot, rate limit,
--    Turnstile and the PDF before)
-- -------------------------------------------------------------------------------------
create function public.submit_job_application(p jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_settings public.recruitment_settings;
  v_vacancy  uuid := nullif(p ->> 'vacancy_id', '')::uuid;
  v_title    text;
  v_email    text := lower(trim(p ->> 'email'));
  v_has_cv   boolean := coalesce((p ->> 'has_cv')::boolean, false);
  v_keep     boolean := coalesce((p ->> 'keep_on_file')::boolean, false);
  v_existing public.job_applications;
  v_id       uuid;
  v_path     text;
  v_token    uuid;
begin
  select * into v_settings from public.recruitment_settings;
  if v_settings.privacy_notice_version is null then
    raise exception 'BEWERBUNG_DISABLED' using errcode = 'P0001';
  end if;
  if coalesce(p ->> 'privacy_version', '') <> v_settings.privacy_notice_version then
    raise exception 'BEWERBUNG_PRIVACY_OUTDATED' using errcode = 'P0001';
  end if;
  if v_vacancy is null then
    if not v_settings.unsolicited_enabled then raise exception 'BEWERBUNG_NO_UNSOLICITED' using errcode = 'P0001'; end if;
    v_title := 'Initiativbewerbung';
  else
    if not private.vacancy_is_open(v_vacancy) then raise exception 'BEWERBUNG_VACANCY_CLOSED' using errcode = 'P0001'; end if;
    select title into v_title from public.job_vacancies where id = v_vacancy;
  end if;
  if v_keep and v_settings.keep_on_file_months is null then
    raise exception 'BEWERBUNG_KEEP_NOT_OFFERED' using errcode = 'P0001';
  end if;
  if v_has_cv and (coalesce((p ->> 'cv_size')::int, 0) not between 1 and 5242880
                   or coalesce(p ->> 'cv_sha256', '') !~ '^[0-9a-f]{64}$'
                   or coalesce(p ->> 'cv_scan', '') not in ('ungeprueft', 'verdaechtig')) then
    raise exception 'BEWERBUNG_CV_INVALID' using errcode = 'P0001';
  end if;

  -- duplicate submission: same e-mail and same vacancy within 24 h → existing reference
  select * into v_existing from public.job_applications a
   where a.email = v_email and a.vacancy_id is not distinct from v_vacancy and a.intake <> 'abgebrochen'
     and a.received_at > now() - interval '24 hours'
   order by a.received_at desc limit 1;
  if found then return jsonb_build_object('status', 'duplicate', 'reference', v_existing.reference); end if;

  insert into public.job_applications (vacancy_id, vacancy_title, first_name, last_name, email, phone, employment_preference,
                                       experience, message, intake, privacy_notice_version, keep_on_file_consent_at)
  values (v_vacancy, v_title, trim(p ->> 'first_name'), trim(p ->> 'last_name'), v_email, trim(p ->> 'phone'),
          nullif(trim(p ->> 'employment'), ''), nullif(trim(p ->> 'experience'), ''), nullif(trim(p ->> 'message'), ''),
          case when v_has_cv then 'upload_ausstehend' else 'vollstaendig' end, v_settings.privacy_notice_version,
          case when v_keep then now() end)
  returning id into v_id;

  if v_has_cv then
    v_path := v_id::text || '/' || replace(gen_random_uuid()::text, '-', '') || '.pdf';
    update public.job_applications set cv_path = v_path, cv_size = (p ->> 'cv_size')::int, cv_sha256 = p ->> 'cv_sha256',
           cv_scan_status = p ->> 'cv_scan' where id = v_id;
    insert into private.cv_upload_slots (path, application_id) values (v_path, v_id) returning token into v_token;
    return jsonb_build_object('status', 'upload', 'id', v_id, 'path', v_path, 'token', v_token,
                              'reference', (select reference from public.job_applications where id = v_id));
  end if;

  perform private.application_event(v_id, 'eingegangen', null, 'neu', null);
  perform private.application_notify(v_id, 'application_received', jsonb_build_object('reference', (select reference from public.job_applications where id = v_id), 'vacancy', v_title));
  return jsonb_build_object('status', 'created', 'reference', (select reference from public.job_applications where id = v_id));
end $$;

-- after the upload (p_ok = true) or when it failed (false). Verifies the stored object.
create function public.finalize_job_application(p_id uuid, p_token uuid, p_ok boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_app  public.job_applications;
  v_slot private.cv_upload_slots;
  v_meta jsonb;
begin
  select * into v_app from public.job_applications where id = p_id and intake = 'upload_ausstehend' for update;
  if not found then raise exception 'BEWERBUNG_NOT_FOUND' using errcode = 'P0001'; end if;
  select * into v_slot from private.cv_upload_slots where application_id = p_id and token = p_token;
  if not found then raise exception 'BEWERBUNG_NOT_FOUND' using errcode = 'P0001'; end if;
  select o.metadata into v_meta from storage.objects o where o.bucket_id = 'applications' and o.name = v_app.cv_path;

  if p_ok and v_meta is not null and (v_meta ->> 'size')::bigint = v_app.cv_size and v_meta ->> 'mimetype' = 'application/pdf' then
    update private.cv_upload_slots set used_at = now() where path = v_slot.path;
    update public.job_applications set intake = 'vollstaendig', received_at = now() where id = p_id;
    perform private.application_event(p_id, 'eingegangen', null, 'neu', case when v_app.cv_scan_status = 'verdaechtig' then 'Lebenslauf in Quarantäne' end);
    perform private.application_notify(p_id, 'application_received', jsonb_build_object('reference', v_app.reference, 'vacancy', v_app.vacancy_title));
    return jsonb_build_object('status', 'created', 'reference', v_app.reference);
  end if;

  -- failed: without a stored file the row goes away; with one it waits for the cleanup
  update private.cv_upload_slots set used_at = now() where path = v_slot.path;
  if v_meta is null then
    delete from public.job_applications where id = p_id;
  else
    update public.job_applications set intake = 'abgebrochen' where id = p_id;
  end if;
  return jsonb_build_object('status', 'aborted');
end $$;


-- -------------------------------------------------------------------------------------
-- 8. Dashboard RPCs (applications.manage; admins additionally need MFA via has_permission)
-- -------------------------------------------------------------------------------------
create function public.search_applications(p_query text default null, p_status text default null, p_vacancy text default null,
                                           p_limit int default 25, p_offset int default 0)
returns table (id uuid, reference text, vacancy_id uuid, vacancy_title text, first_name text, last_name text, email text,
               status public.application_status, has_cv boolean, cv_scan_status text, interview_at timestamptz,
               received_at timestamptz, keep_on_file boolean, employee_id uuid, total bigint)
language sql stable set search_path = '' as $$
  with f as (
    select a.* from public.job_applications a
     where a.intake = 'vollstaendig'
       and (p_status is null or p_status = '' or a.status::text = p_status)
       and (p_vacancy is null or p_vacancy = '' or (p_vacancy = 'initiativ' and a.vacancy_id is null) or a.vacancy_id::text = p_vacancy)
       and (p_query is null or trim(p_query) = '' or
            (a.first_name || ' ' || a.last_name || ' ' || a.email || ' ' || a.reference || ' ' || a.vacancy_title) ilike '%' || trim(p_query) || '%')
  )
  select f.id, f.reference, f.vacancy_id, f.vacancy_title, f.first_name, f.last_name, f.email, f.status, f.cv_path is not null,
         f.cv_scan_status, f.interview_at, f.received_at,
         f.keep_on_file_consent_at is not null and f.keep_on_file_withdrawn_at is null, f.employee_id, count(*) over ()
    from f order by f.received_at desc
   limit least(greatest(p_limit, 1), 100) offset greatest(p_offset, 0)
$$;

create function public.recruitment_stats()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'by_status', coalesce((select jsonb_object_agg(s, n) from (select status::text s, count(*) n from public.job_applications
                                                                 where intake = 'vollstaendig' group by status) x), '{}'::jsonb),
    'last_30_days', (select count(*) from public.job_applications where intake = 'vollstaendig' and received_at > now() - interval '30 days'),
    'open_vacancies', (select count(*) from public.job_vacancies v where private.vacancy_is_open(v.id)),
    'interviews_upcoming', (select count(*) from public.job_applications where intake = 'vollstaendig' and interview_at > now()
                              and status = 'gespraech'),
    'incomplete', (select count(*) from public.job_applications where intake <> 'vollstaendig'))
  where private.has_permission('applications.manage')
$$;

-- status, interview, consent withdrawal, CV release
create function public.application_action(p_id uuid, p_action text, p jsonb default '{}'::jsonb)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_app  public.job_applications;
  v_to   public.application_status;
  v_note text := nullif(trim(p ->> 'note'), '');
  v_at   timestamptz;
begin
  perform private.require_recruiter();
  select * into v_app from public.job_applications where id = p_id and intake = 'vollstaendig' for update;
  if not found then raise exception 'Bewerbung nicht gefunden.' using errcode = '22023'; end if;

  case p_action
  when 'status' then
    v_to := (p ->> 'status')::public.application_status;
    update public.job_applications set status = v_to where id = p_id;
    perform private.application_event(p_id, 'status', v_app.status, v_to, v_note);
    perform private.application_notify(p_id, 'application_status_changed',
      jsonb_build_object('reference', v_app.reference, 'from', v_app.status, 'to', v_to));
  when 'interview' then
    if v_app.status not in ('neu', 'in_pruefung', 'gespraech') then
      raise exception 'UEBERGANG: Ein Gespräch kann in diesem Status nicht geplant werden.' using errcode = 'P0001';
    end if;
    v_at := private.local_to_utc((p ->> 'date')::date, (p ->> 'time')::time);
    if v_at < now() then raise exception 'TERMIN: Der Gesprächstermin liegt in der Vergangenheit.' using errcode = 'P0001'; end if;
    update public.job_applications set interview_at = v_at, interview_note = left(v_note, 500),
           status = case when status <> 'gespraech' then 'gespraech'::public.application_status else status end
     where id = p_id;
    perform private.application_event(p_id, 'gespraech_geplant', v_app.status, 'gespraech', to_char(v_at at time zone 'Europe/Berlin', 'DD.MM.YYYY HH24:MI'));
    if v_app.status <> 'gespraech' then
      perform private.application_notify(p_id, 'application_status_changed',
        jsonb_build_object('reference', v_app.reference, 'from', v_app.status, 'to', 'gespraech'));
    end if;
  when 'interview_cancel' then
    update public.job_applications set interview_at = null, interview_note = null where id = p_id;
    perform private.application_event(p_id, 'gespraech_abgesagt', null, null, v_note);
  when 'consent_withdraw' then
    if v_app.keep_on_file_consent_at is null or v_app.keep_on_file_withdrawn_at is not null then
      raise exception 'Es liegt keine aktive Einwilligung vor.' using errcode = '22023';
    end if;
    update public.job_applications set keep_on_file_withdrawn_at = now() where id = p_id;
    perform private.application_event(p_id, 'einwilligung_widerrufen', null, null, null);
  when 'cv_release' then
    if v_app.cv_scan_status is distinct from 'verdaechtig' then raise exception 'Der Lebenslauf ist nicht in Quarantäne.' using errcode = '22023'; end if;
    if v_note is null or length(v_note) < 5 then raise exception 'Bitte eine Begründung angeben.' using errcode = '22023'; end if;
    perform set_config('app.audit_reason', v_note, true);
    update public.job_applications set cv_scan_status = 'freigegeben' where id = p_id;
    perform private.application_event(p_id, 'lebenslauf_freigegeben', null, null, v_note);
  else
    raise exception 'Unbekannte Aktion.' using errcode = '22023';
  end case;
end $$;

-- logged CV access: returns the storage path and a 2-minute read grant for the caller
create function public.application_cv_access(p_id uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare v_app public.job_applications;
begin
  perform private.require_recruiter();
  select * into v_app from public.job_applications where id = p_id and intake = 'vollstaendig';
  if not found or v_app.cv_path is null then raise exception 'Kein Lebenslauf vorhanden.' using errcode = '22023'; end if;
  if v_app.erasure_requested_at is not null then raise exception 'Die Löschung wurde beantragt.' using errcode = '22023'; end if;
  if v_app.cv_scan_status = 'verdaechtig' then
    raise exception 'QUARANTAENE: Der Lebenslauf ist in Quarantäne und kann erst nach Prüfung und Freigabe geöffnet werden.' using errcode = 'P0001';
  end if;
  delete from private.cv_access_grants where expires_at < now();
  insert into private.cv_access_grants (user_id, path, purpose) values ((select auth.uid()), v_app.cv_path, 'lesen');
  insert into audit.access_log (actor_id, action, table_name, record_id, detail)
  values ((select auth.uid()), 'cv_download', 'public.job_applications', p_id::text, jsonb_build_object('reference', v_app.reference));
  return v_app.cv_path;
end $$;

-- accepted applicant → employee (explicit confirmation; only the minimum data)
create function public.convert_application_to_employee(p_id uuid, p jsonb)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_app  public.job_applications;
  v_vac  public.job_vacancies;
  v_emp  uuid;
  v_type text;
begin
  perform private.require_recruiter();
  if not private.has_permission('employees.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if coalesce((p ->> 'confirm')::boolean, false) is not true then
    raise exception 'BESTAETIGUNG: Bitte die Übernahme ausdrücklich bestätigen.' using errcode = 'P0001';
  end if;
  select * into v_app from public.job_applications where id = p_id and intake = 'vollstaendig' for update;
  if not found then raise exception 'Bewerbung nicht gefunden.' using errcode = '22023'; end if;
  if v_app.status <> 'angenommen' then raise exception 'UEBERNAHME: Nur angenommene Bewerbungen können übernommen werden.' using errcode = 'P0001'; end if;
  if v_app.employee_id is not null then raise exception 'UEBERNAHME: Diese Bewerbung wurde bereits übernommen.' using errcode = 'P0001'; end if;
  if exists (select 1 from public.employees e where lower(e.email) = v_app.email) then
    raise exception 'UEBERNAHME: Es gibt bereits einen Mitarbeiter mit dieser E-Mail-Adresse.' using errcode = 'P0001';
  end if;
  if v_app.vacancy_id is not null then select * into v_vac from public.job_vacancies where id = v_app.vacancy_id; end if;
  v_type := coalesce(nullif(p ->> 'employment_type', ''), v_vac.employment_type);

  insert into public.employees (first_name, last_name, email, phone, position, employment_type, employment_start, home_location_id)
  values (v_app.first_name, v_app.last_name, v_app.email, v_app.phone,
          coalesce(nullif(trim(p ->> 'position'), ''), case when v_app.vacancy_id is not null then v_app.vacancy_title end),
          v_type, nullif(p ->> 'employment_start', '')::date, coalesce(v_vac.location_id, private.default_location_id()))
  returning id into v_emp;

  update public.job_applications set employee_id = v_emp, converted_at = now(), converted_by = (select auth.uid()) where id = p_id;
  perform private.application_event(p_id, 'uebernommen', null, null, 'Als Mitarbeiter angelegt (ohne Notizen und Dokumente)');
  insert into audit.log (actor_id, actor_role, db_role, action, table_name, record_id, new_data)
  values ((select auth.uid()), private.current_app_role(), current_setting('role', true), 'application_converted',
          'public.job_applications', p_id::text, jsonb_build_object('employee_id', v_emp));
  return v_emp;
end $$;

-- erasure, step 1: mark + grant deletion of the file (the app removes it via the Storage API)
create function public.request_application_erasure(p_id uuid, p_reason text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare v_app public.job_applications;
begin
  perform private.require_recruiter();
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'Bitte eine Begründung angeben.' using errcode = '22023'; end if;
  select * into v_app from public.job_applications where id = p_id for update;
  if not found then raise exception 'Bewerbung nicht gefunden.' using errcode = '22023'; end if;
  perform set_config('app.audit_reason', trim(p_reason), true);
  update public.job_applications set erasure_requested_at = coalesce(erasure_requested_at, now()),
         erasure_requested_by = coalesce(erasure_requested_by, (select auth.uid())), erasure_reason = coalesce(erasure_reason, trim(p_reason))
   where id = p_id;
  if private.cv_object_exists(v_app.cv_path) then
    insert into private.cv_access_grants (user_id, path, purpose) values ((select auth.uid()), v_app.cv_path, 'loeschen');
    return v_app.cv_path;
  end if;
  return null;
end $$;

-- erasure, step 2: delete the row once the file is gone (notes, history, notifications cascade)
create function public.erase_application(p_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_app public.job_applications;
begin
  perform private.require_recruiter();
  select * into v_app from public.job_applications where id = p_id for update;
  if not found then raise exception 'Bewerbung nicht gefunden.' using errcode = '22023'; end if;
  if v_app.erasure_requested_at is null then raise exception 'Bitte zuerst die Löschung beantragen.' using errcode = '22023'; end if;
  if private.cv_object_exists(v_app.cv_path) then
    raise exception 'DATEI: Der Lebenslauf ist noch gespeichert. Bitte erneut versuchen.' using errcode = 'P0001';
  end if;
  perform set_config('app.application_erasure', 'on', true);
  perform set_config('app.audit_reason', v_app.erasure_reason, true);
  delete from public.job_applications where id = p_id;
  perform set_config('app.application_erasure', '', true);
  insert into audit.log (actor_id, actor_role, db_role, action, table_name, record_id, reason)
  values ((select auth.uid()), private.current_app_role(), current_setting('role', true), 'application_erased',
          'public.job_applications', p_id::text, v_app.erasure_reason);
end $$;

-- retention REPORT (no deletion). p_months is used only while no period is approved.
create function public.application_retention_candidates(p_months int default 6)
returns table (id uuid, reference text, status public.application_status, decided_at timestamptz, due_at timestamptz,
               keep_on_file boolean, period_approved boolean)
language sql stable set search_path = '' as $$
  select a.id, a.reference, a.status, coalesce(a.decided_at, a.updated_at), d.due,
         d.keep, s.retention_months is not null
    from public.job_applications a
    cross join public.recruitment_settings s
    cross join lateral (
      select (a.keep_on_file_consent_at is not null and a.keep_on_file_withdrawn_at is null) as keep) k
    cross join lateral (
      select k.keep,
             coalesce(a.decided_at, a.updated_at) + make_interval(months => case
               when k.keep and s.keep_on_file_months is not null then s.keep_on_file_months
               else coalesce(s.retention_months, greatest(p_months, 1)) end) as due) d
   where a.intake = 'vollstaendig' and a.erasure_requested_at is null
     and a.status in ('abgelehnt', 'zurueckgezogen', 'archiviert')
     and d.due < now()
     and private.has_permission('applications.manage')
   order by d.due
$$;

-- stale/aborted submissions + orphaned files. Returns the paths the caller may delete now
-- (grants created); call again after deleting to remove the rows.
create function public.application_intake_cleanup()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_paths  text[];
  v_purged int;
begin
  perform private.require_recruiter();
  update public.job_applications set intake = 'abgebrochen'
   where intake = 'upload_ausstehend' and received_at < now() - interval '1 hour';
  with gone as (
    delete from public.job_applications a
     where a.intake = 'abgebrochen' and not private.cv_object_exists(a.cv_path)
     returning 1)
  select count(*) into v_purged from gone;
  select coalesce(array_agg(o.name), '{}') into v_paths
    from storage.objects o
   where o.bucket_id = 'applications'
     and (not exists (select 1 from public.job_applications a where a.cv_path = o.name)
          or exists (select 1 from public.job_applications a where a.cv_path = o.name and a.intake = 'abgebrochen'));
  delete from private.cv_access_grants where expires_at < now();
  insert into private.cv_access_grants (user_id, path, purpose) select (select auth.uid()), x, 'loeschen' from unnest(v_paths) x;
  return jsonb_build_object('delete_paths', to_jsonb(v_paths), 'purged', v_purged);
end $$;


-- -------------------------------------------------------------------------------------
-- 9. Audit (personal values redacted)
-- -------------------------------------------------------------------------------------
create trigger audit_recruitment_settings after insert or update or delete on public.recruitment_settings for each row execute function audit.capture();
create trigger recruitment_settings_updated before update on public.recruitment_settings for each row execute function private.set_updated_by();
create trigger audit_job_vacancies after insert or update or delete on public.job_vacancies for each row execute function audit.capture();
create trigger audit_job_applications after insert or update or delete on public.job_applications for each row
  execute function audit.capture('first_name', 'last_name', 'email', 'phone', 'message', 'interview_note', 'employment_preference', 'experience', 'cv_sha256');
create trigger audit_job_application_notes after insert or update or delete on public.job_application_notes for each row execute function audit.capture('text');


-- -------------------------------------------------------------------------------------
-- 10. RLS
-- -------------------------------------------------------------------------------------
alter table public.recruitment_settings   enable row level security;
alter table public.job_vacancies          enable row level security;
alter table public.job_applications       enable row level security;
alter table public.job_application_notes  enable row level security;
alter table public.job_application_events enable row level security;

create policy recruitment_settings_read on public.recruitment_settings for select to anon, authenticated using (true);
create policy recruitment_settings_update on public.recruitment_settings for update to authenticated
  using ((select private.has_permission('applications.manage'))) with check ((select private.has_permission('applications.manage')));

create policy job_vacancies_public on public.job_vacancies for select to anon
  using (status = 'veroeffentlicht' and is_public
         and published_at <= (now() at time zone 'Europe/Berlin')::date
         and (deadline is null or deadline >= (now() at time zone 'Europe/Berlin')::date));
create policy job_vacancies_read on public.job_vacancies for select to authenticated
  using ((select private.has_permission('applications.manage'))
         or (status = 'veroeffentlicht' and is_public and published_at <= (now() at time zone 'Europe/Berlin')::date
             and (deadline is null or deadline >= (now() at time zone 'Europe/Berlin')::date)));
create policy job_vacancies_insert on public.job_vacancies for insert to authenticated
  with check ((select private.has_permission('applications.manage')));
create policy job_vacancies_update on public.job_vacancies for update to authenticated
  using ((select private.has_permission('applications.manage'))) with check ((select private.has_permission('applications.manage')));
create policy job_vacancies_delete on public.job_vacancies for delete to authenticated
  using (status = 'entwurf' and (select private.has_permission('applications.manage')));

create policy job_applications_read on public.job_applications for select to authenticated
  using (intake = 'vollstaendig' and (select private.has_permission('applications.manage')));
create policy job_application_notes_read on public.job_application_notes for select to authenticated
  using ((select private.has_permission('applications.manage')));
create policy job_application_notes_insert on public.job_application_notes for insert to authenticated
  with check ((select private.has_permission('applications.manage'))
              and exists (select 1 from public.job_applications a where a.id = application_id and a.erasure_requested_at is null));
create policy job_application_events_read on public.job_application_events for select to authenticated
  using ((select private.has_permission('applications.manage')));

-- notification events: application events only for recruiters
drop policy notification_events_read on public.notification_events;
create policy notification_events_read on public.notification_events for select to authenticated
  using (case when application_id is not null then (select private.has_permission('applications.manage'))
              else (select private.has_permission('appointments.view_all'))
                   or recipient_employee_id = (select private.current_employee_id()) end);

-- employment type labels are shown with public vacancies
create policy employment_types_public on public.employment_types for select to anon using (is_active);


-- -------------------------------------------------------------------------------------
-- 11. Grants
-- -------------------------------------------------------------------------------------
grant select (unsolicited_enabled, privacy_notice_version, keep_on_file_months) on public.recruitment_settings to anon;
grant select on public.recruitment_settings to authenticated;
grant update (unsolicited_enabled, privacy_notice_version, retention_months, retention_approved_at, retention_approved_by,
              keep_on_file_months) on public.recruitment_settings to authenticated;
grant select (privacy_notice_version) on public.booking_settings to anon;
grant update (privacy_notice_version) on public.booking_settings to authenticated;

grant select (id, title, description, requirements, employment_type, published_at, deadline, sort_order) on public.job_vacancies to anon;
grant select on public.job_vacancies to authenticated;
grant insert (title, description, requirements, employment_type, location_id, status, is_public, published_at, deadline, sort_order)
  on public.job_vacancies to authenticated;
grant update (title, description, requirements, employment_type, location_id, status, is_public, published_at, deadline, sort_order)
  on public.job_vacancies to authenticated;
grant delete on public.job_vacancies to authenticated;
grant select (key, label, sort_order) on public.employment_types to anon;

grant select on public.job_applications, public.job_application_events to authenticated;
grant select on public.job_application_notes to authenticated;
grant insert (application_id, text) on public.job_application_notes to authenticated;

revoke execute on function
  private.vacancy_defaults(), private.vacancy_is_open(uuid), private.guard_application_events(),
  private.application_transition_ok(public.application_status, public.application_status), private.guard_application_status(),
  private.cv_upload_allowed(text), private.cv_read_allowed(text), private.cv_delete_allowed(text), private.cv_object_exists(text),
  private.require_recruiter(), private.application_event(uuid, text, public.application_status, public.application_status, text),
  private.application_notify(uuid, text, jsonb),
  public.submit_job_application(jsonb), public.finalize_job_application(uuid, uuid, boolean),
  public.search_applications(text, text, text, int, int), public.recruitment_stats(),
  public.application_action(uuid, text, jsonb), public.application_cv_access(uuid),
  public.convert_application_to_employee(uuid, jsonb), public.request_application_erasure(uuid, text),
  public.erase_application(uuid), public.application_retention_candidates(int), public.application_intake_cleanup()
from public, anon, authenticated, service_role;

-- Storage policies evaluate these with the caller's rights. The private schema is not exposed by the
-- API; anon gets USAGE on it but can execute exactly this one function and reads no private table.
grant usage on schema private to anon;
grant execute on function private.cv_upload_allowed(text) to anon;
grant execute on function private.cv_read_allowed(text), private.cv_delete_allowed(text) to authenticated;

grant execute on function
  public.search_applications(text, text, text, int, int), public.recruitment_stats(),
  public.application_action(uuid, text, jsonb), public.application_cv_access(uuid),
  public.convert_application_to_employee(uuid, jsonb), public.request_application_erasure(uuid, text),
  public.erase_application(uuid), public.application_retention_candidates(int), public.application_intake_cleanup()
to authenticated;
grant execute on function public.submit_job_application(jsonb), public.finalize_job_application(uuid, uuid, boolean) to service_role;
