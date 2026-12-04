-- =====================================================================================
-- Phase 5B · Step 6b · Fix: public.create_appointment inserted a CASE text expression into the
-- enum column customers.source (42804). Found by suite 0006 before any real use. Same logic,
-- explicit cast.
-- =====================================================================================
create or replace function public.create_appointment(p jsonb)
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
            (case v_src when 'walk_in' then 'vor_ort' else 'telefon' end)::public.customer_source, 'vertragsanbahnung', (select auth.uid()))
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

revoke execute on function public.create_appointment(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_appointment(jsonb) to authenticated;
