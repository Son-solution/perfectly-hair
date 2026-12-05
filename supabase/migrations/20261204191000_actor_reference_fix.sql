-- =====================================================================================
-- Phase 5B · Step 8 · Fix: immutable history vs. "ON DELETE SET NULL" of person references.
-- Deleting an auth user sets created_by / decided_by / actor_id … to NULL. That is an UPDATE,
-- which the immutability guards refused, so a user with history could not be deleted (found
-- while preparing the end-to-end clean-up; same class as fix 20261204174000).
-- The guards now allow exactly this: person reference columns becoming NULL, every other
-- column unchanged. Any real change stays forbidden.
-- =====================================================================================
create function private.only_actor_nulled(p_old jsonb, p_new jsonb, p_keys text[])
returns boolean language sql immutable set search_path = '' as $$
  select (p_old - p_keys) = (p_new - p_keys)
     and not exists (select 1 from unnest(p_keys) k
                      where p_new -> k is distinct from p_old -> k and p_new -> k <> 'null'::jsonb)
$$;
revoke execute on function private.only_actor_nulled(jsonb, jsonb, text[]) from public, anon, authenticated, service_role;

-- Step 7: application history (actor_id)
create or replace function private.guard_application_events()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and private.only_actor_nulled(to_jsonb(old), to_jsonb(new), array['actor_id']) then
    return new;
  end if;
  if tg_op = 'DELETE' and (coalesce(current_setting('app.application_erasure', true), '') = 'on'
                           or coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on') then
    return old;
  end if;
  raise exception 'Der Bewerbungsverlauf kann nicht geändert werden.' using errcode = '42501';
end $$;

-- Step 8: adjustments (created_by) and account history (actor_id)
create or replace function private.guard_immutable_log()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and private.only_actor_nulled(to_jsonb(old), to_jsonb(new), array['created_by', 'actor_id']) then
    return new;
  end if;
  if tg_op = 'DELETE' and coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on' then return old; end if;
  raise exception 'Dieser Verlauf kann nicht geändert werden.' using errcode = '42501';
end $$;

-- Step 8: corrections (requested_by, decided_by)
create or replace function private.guard_correction()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on' then return old; end if;
    raise exception 'Korrekturanträge können nicht gelöscht werden.' using errcode = '42501';
  end if;
  if private.only_actor_nulled(to_jsonb(old), to_jsonb(new), array['requested_by', 'decided_by']) then
    return new;
  end if;
  if old.status <> 'offen' then raise exception 'Der Antrag ist bereits entschieden.' using errcode = 'P0001'; end if;
  if new.employee_id <> old.employee_id or new.kind <> old.kind or new.reason <> old.reason or new.requested_at <> old.requested_at
     or new.proposed_start is distinct from old.proposed_start or new.proposed_end is distinct from old.proposed_end then
    raise exception 'Der Antrag kann nicht geändert werden.' using errcode = '42501';
  end if;
  return new;
end $$;

-- Step 8: stamps (created_by, ended_by) — also inside closed months
create or replace function private.guard_attendance_row()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_clock boolean := coalesce(current_setting('app.attendance_clock', true), '') = 'on';
  v_corr  boolean := coalesce(current_setting('app.attendance_correction', true), '') = 'on';
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on' then return old; end if;
    raise exception 'Zeiterfassungseinträge können nicht gelöscht werden (nur über eine genehmigte Korrektur ungültig machen).' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if not (v_clock or v_corr) then raise exception 'Zeiterfassung nur über die Stempeluhr oder eine genehmigte Korrektur.' using errcode = '42501'; end if;
    if private.month_closed(new.employee_id, private.local_day(coalesce(new.corrected_started_at, new.started_at))) then
      raise exception 'ZEITRAUM_ABGESCHLOSSEN: Der Monat ist abgeschlossen.' using errcode = 'P0001';
    end if;
    return new;
  end if;
  if private.only_actor_nulled(to_jsonb(old) - 'eff_range', to_jsonb(new) - 'eff_range', array['created_by', 'ended_by']) then
    return new;
  end if;
  -- UPDATE: the original start is never changed, the original end is set exactly once by the clock
  if new.started_at is distinct from old.started_at or new.employee_id is distinct from old.employee_id
     or new.created_at is distinct from old.created_at or new.source is distinct from old.source then
    raise exception 'Originalzeiten werden nie überschrieben.' using errcode = '42501';
  end if;
  if new.ended_at is distinct from old.ended_at and not (v_clock and old.ended_at is null) then
    raise exception 'Originalzeiten werden nie überschrieben.' using errcode = '42501';
  end if;
  if (new.corrected_started_at is distinct from old.corrected_started_at or new.corrected_ended_at is distinct from old.corrected_ended_at
      or new.voided_at is distinct from old.voided_at) and not v_corr then
    raise exception 'Änderungen nur über eine genehmigte Korrektur.' using errcode = '42501';
  end if;
  if private.month_closed(old.employee_id, private.local_day(coalesce(old.corrected_started_at, old.started_at)))
     or private.month_closed(new.employee_id, private.local_day(coalesce(new.corrected_started_at, new.started_at))) then
    raise exception 'ZEITRAUM_ABGESCHLOSSEN: Der Monat ist abgeschlossen.' using errcode = 'P0001';
  end if;
  return new;
end $$;
