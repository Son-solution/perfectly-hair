-- Rollback for 20261204191000_actor_reference_fix.sql: restores the stricter guards of
-- 180000/190000 (then auth users with history cannot be deleted again) and drops the helper.
create or replace function private.guard_application_events()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and (coalesce(current_setting('app.application_erasure', true), '') = 'on'
                           or coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on') then
    return old;
  end if;
  raise exception 'Der Bewerbungsverlauf kann nicht geändert werden.' using errcode = '42501';
end $$;

create or replace function private.guard_immutable_log()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on' then return old; end if;
  raise exception 'Dieser Verlauf kann nicht geändert werden.' using errcode = '42501';
end $$;

create or replace function private.guard_correction()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('app.maintenance_cleanup', true), '') = 'on' then return old; end if;
    raise exception 'Korrekturanträge können nicht gelöscht werden.' using errcode = '42501';
  end if;
  if old.status <> 'offen' then raise exception 'Der Antrag ist bereits entschieden.' using errcode = 'P0001'; end if;
  if new.employee_id <> old.employee_id or new.kind <> old.kind or new.reason <> old.reason or new.requested_at <> old.requested_at
     or new.proposed_start is distinct from old.proposed_start or new.proposed_end is distinct from old.proposed_end then
    raise exception 'Der Antrag kann nicht geändert werden.' using errcode = '42501';
  end if;
  return new;
end $$;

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

drop function if exists private.only_actor_nulled(jsonb, jsonb, text[]);
