-- =====================================================================================
-- Phase 5B · Step 6a · Fix: private.appointment_issues built its code list with
-- "text[] || 'CODE'", which Postgres parses as array || array-literal (22P02). Found by
-- suite 0006 before any real use. Same rules, codes appended with array_append.
-- =====================================================================================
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

revoke execute on function private.appointment_issues(uuid, public.audience, uuid, timestamptz, timestamptz, text[], public.appointment_source, uuid)
  from public, anon, authenticated, service_role;
