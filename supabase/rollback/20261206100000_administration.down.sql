-- Rollback for 20261206100000_administration.sql (Step 11).
-- Removes CMS documents/versions, media metadata (files in the bucket must be removed first),
-- planned breaks, retention/privacy-notice tables and the Step-11 functions; restores the
-- Step-5/6 versions of set_work_schedule, appointment_issues and issue_message.
-- Run only without real data (CMS versions, planned breaks and settings are lost).

drop policy if exists website_media_write on storage.objects;
drop policy if exists website_media_update on storage.objects;
drop policy if exists website_media_delete on storage.objects;
drop policy if exists website_media_select on storage.objects;
-- The bucket "website-media" itself cannot be removed with SQL (Supabase blocks direct storage-table
-- deletes): remove its files and the bucket through the Storage API / dashboard if required.

drop function if exists public.storage_usage();
drop function if exists public.delete_media(text);
drop function if exists public.replace_media_file(text, text, int, int, int, text);
drop function if exists public.media_overview();
drop function if exists private.media_usage(text);
drop function if exists public.restore_content_version(text, int);
drop function if exists public.publish_content(text, text, boolean);
drop function if exists public.discard_content_draft(text);
drop function if exists public.save_content_draft(text, jsonb);
drop function if exists private.require_website();
drop table if exists public.media_assets;
drop table if exists public.site_content_versions;
drop table if exists public.site_content;

drop function if exists public.my_payroll_history();
drop function if exists public.log_report_export(text, text, date, date);
drop function if exists public.admin_report(text, date, date, uuid, uuid);
drop function if exists private.emp_name(uuid);

drop trigger if exists public_profile_guard on public.employee_public_profiles;
drop function if exists private.guard_public_profile();
alter table public.employee_public_profiles
  drop constraint if exists public_profile_consent_not_future,
  drop column if exists consent_withdrawn_at,
  drop column if exists consent_recorded_by,
  drop column if exists consent_note;
drop function if exists public.delete_employee_document(uuid, text);
drop function if exists public.document_access_log(uuid);
drop function if exists public.document_access(uuid);
alter table public.employee_documents drop column if exists retain_until;
alter table public.employees drop column if exists photo_path;

drop function if exists public.save_service(jsonb);
drop function if exists private.slugify(text);

drop function if exists public.employee_planned_breaks(uuid, date, date);
drop function if exists public.delete_schedule_exception(uuid, text);
drop function if exists public.set_schedule_exception(uuid, date, boolean, jsonb, text, text);
drop function if exists public.set_work_schedule(uuid, date, jsonb, text, text);

create or replace function private.appointment_issues(p_location uuid, p_audience public.audience, p_employee uuid,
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
  if private.is_walk_in_only(p_location, p_audience, v_date) and p_source <> 'walk_in' then v_out := array_append(v_out, 'WALK_IN_ONLY'::text); end if;
  if p_source = 'walk_in' and v_date <> private.salon_today() then v_out := array_append(v_out, 'WALK_IN_NOT_TODAY'::text); end if;
  if p_source <> 'walk_in' and p_starts < now() then v_out := array_append(v_out, 'IN_THE_PAST'::text); end if;

  -- salon opening hours / closures / holidays
  if not exists (select 1 from private.opening_intervals(p_location, v_date) i
                  where v_from >= (extract(hour from i.opens) * 60 + extract(minute from i.opens))::int
                    and v_to <= (extract(hour from i.closes) * 60 + extract(minute from i.closes))::int) then
    v_out := array_append(v_out, 'SALON_CLOSED'::text);
  end if;

  if p_employee is not null then
    if not exists (select 1 from public.employees e where e.id = p_employee and e.is_active and e.employment_status = 'active') then
      v_out := array_append(v_out, 'EMPLOYEE_INACTIVE'::text);
    end if;
    if not exists (select 1 from public.employee_locations l where l.employee_id = p_employee and l.location_id = p_location) then
      v_out := array_append(v_out, 'EMPLOYEE_OTHER_LOCATION'::text);
    end if;
    if exists (select 1 from unnest(p_services) s(id)
                where not exists (select 1 from public.employee_services es where es.employee_id = p_employee and es.service_id = s.id)) then
      v_out := array_append(v_out, 'EMPLOYEE_NOT_QUALIFIED'::text);
    end if;
    if not exists (select 1 from private.employee_shifts(p_employee, v_date) sh
                    where (sh.location_id = p_location)
                      and v_from >= (extract(hour from sh.starts) * 60 + extract(minute from sh.starts))::int
                      and v_to <= (extract(hour from sh.ends) * 60 + extract(minute from sh.ends))::int) then
      v_out := array_append(v_out, 'EMPLOYEE_NO_SHIFT'::text);
    end if;
    if exists (select 1 from public.leave_requests r where r.employee_id = p_employee and r.status = 'genehmigt'
                and v_date between r.starts_on and r.ends_on) then
      v_out := array_append(v_out, 'EMPLOYEE_ABSENT'::text);
    end if;
    if exists (select 1 from public.appointments a where a.employee_id = p_employee and a.status = 'confirmed'
                and a.id is distinct from p_ignore and a.slot && tstzrange(p_starts, p_ends, '[)')) then
      v_out := array_append(v_out, 'OVERLAP'::text);
    end if;
  end if;
  return v_out;
end $$;

create or replace function private.issue_message(p_code text)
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

drop function if exists private.resolve_plan_conflicts(uuid, text, text);
drop function if exists private.plan_conflicts(uuid);
drop function if exists private.plan_issue(uuid, uuid, timestamptz, timestamptz);
drop function if exists private.employee_breaks(uuid, date);
drop table if exists public.schedule_exception_breaks;
drop table if exists public.work_schedule_breaks;
drop function if exists private.guard_planned_break();

create function public.set_work_schedule(p_employee uuid, p_valid_from date, p_shifts jsonb, p_note text default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_current public.work_schedules;
  v_id      uuid;
  s         jsonb;
begin
  if not private.has_permission('employees.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if jsonb_typeof(p_shifts) <> 'array' or jsonb_array_length(p_shifts) > 50 then raise exception 'Ungültige Schichten.' using errcode = '22023'; end if;
  if not exists (select 1 from public.employees where id = p_employee) then raise exception 'Mitarbeiter nicht gefunden.' using errcode = '22023'; end if;
  if exists (select 1 from public.work_schedules where employee_id = p_employee and valid_from > p_valid_from) then
    raise exception 'Es gibt bereits einen späteren Dienstplan. Bitte diesen anpassen.' using errcode = 'P0001';
  end if;
  perform set_config('app.change_reason', coalesce(p_note, ''), true);

  select * into v_current from public.work_schedules
   where employee_id = p_employee and valid_from <= p_valid_from and (valid_to is null or valid_to >= p_valid_from)
   for update;
  if found and v_current.valid_from = p_valid_from then
    -- correction of this version (audited: deleted + inserted shift rows)
    delete from public.work_schedule_shifts where schedule_id = v_current.id;
    update public.work_schedules set note = nullif(trim(p_note), '') where id = v_current.id;
    v_id := v_current.id;
  else
    if found then
      update public.work_schedules set valid_to = p_valid_from - 1 where id = v_current.id;
    end if;
    insert into public.work_schedules (employee_id, valid_from, note, created_by)
    values (p_employee, p_valid_from, nullif(trim(p_note), ''), (select auth.uid()))
    returning id into v_id;
  end if;

  for s in select * from jsonb_array_elements(p_shifts) loop
    insert into public.work_schedule_shifts (schedule_id, weekday, starts, ends, break_minutes, location_id)
    values (v_id, (s ->> 'weekday')::smallint, (s ->> 'starts')::time, (s ->> 'ends')::time,
            coalesce((s ->> 'break_minutes')::int, 0),
            coalesce(nullif(s ->> 'location_id', '')::uuid, private.default_location_id()));
  end loop;
  return v_id;
exception when exclusion_violation then
  raise exception 'UEBERSCHNEIDUNG: Schichten dürfen sich nicht überschneiden.' using errcode = 'P0001';
end $$;

revoke execute on function public.set_work_schedule(uuid, date, jsonb, text) from public, anon, authenticated, service_role;
grant execute on function public.set_work_schedule(uuid, date, jsonb, text) to authenticated;

drop function if exists public.account_history(uuid, int);
drop function if exists public.set_permission_override(uuid, text, text, text);
drop function if exists public.set_user_role(uuid, public.app_role, text);
drop function if exists public.admin_user_overview();
drop function if exists public.activate_privacy_notice(uuid);
drop table if exists public.privacy_notice_versions;
drop table if exists public.retention_settings;

drop trigger if exists locations_init on public.locations;
drop function if exists private.init_location();
revoke insert (slug, name, timezone, street, postal_code, city, country, phone_display, phone_e164, email,
               holiday_region, closed_on_public_holidays) on public.locations from authenticated;
drop policy if exists locations_insert on public.locations;

drop function if exists private.tmin(time);
