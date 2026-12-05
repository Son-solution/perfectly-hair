-- =====================================================================================
-- Phase 5B · Step 10 · Notifications, internal messaging, announcements, e-mail outbox
-- See docs/PHASE_5B_ARCHITECTURE.md §24.
--
-- * Notifications are delivered per user, idempotently (unique user + event key), only to
--   active accounts that hold the required permission AT DELIVERY; the permission is checked
--   again when reading (RLS). Titles/bodies never contain amounts, salaries, health data,
--   CV content or message text.
-- * The actor of an action is never notified about their own action.
-- * Messages are plain text; membership and sender come only from the database session.
-- * E-mail: outbox prepared, disabled. While disabled NOTHING is queued (no stale backlog).
--   Sending requires owner approval + provider configuration (not done).
-- * No new permission (the Step-1 catalogue stays at 24): communication administration
--   uses settings.manage.
-- =====================================================================================


-- -------------------------------------------------------------------------------------
-- 1. Tables
-- -------------------------------------------------------------------------------------
create table public.notifications (
  id                   bigint generated always as identity primary key,
  user_id              uuid not null references auth.users (id) on delete cascade,
  event_key            text not null check (length(event_key) <= 200),
  category             text not null check (category in ('termine', 'personal', 'abwesenheit', 'zeiterfassung', 'bewerbungen', 'lohn', 'nachrichten', 'ankuendigungen', 'konto')),
  priority             text not null default 'normal' check (priority in ('niedrig', 'normal', 'hoch')),
  title                text not null check (length(trim(title)) between 2 and 120),
  body                 text check (body is null or length(body) <= 240),
  link                 text check (link is null or link ~ '^/(admin|staff)(/[A-Za-z0-9/_-]*)?(\?[A-Za-z0-9=&_.-]*)?$'),
  required_permission  text references public.permissions (key),
  created_at           timestamptz not null default now(),
  read_at              timestamptz,
  unique (user_id, event_key)
);
create index notifications_user on public.notifications (user_id, id desc);
create index notifications_unread on public.notifications (user_id) where read_at is null;

create table public.notification_preferences (
  user_id   uuid not null references auth.users (id) on delete cascade,
  category  text not null check (category in ('termine', 'personal', 'abwesenheit', 'zeiterfassung', 'bewerbungen', 'lohn', 'nachrichten', 'ankuendigungen', 'konto')),
  in_app    boolean not null default true,
  email     boolean not null default false,
  primary key (user_id, category)
);

create table public.communication_settings (
  id                            boolean primary key default true check (id),
  staff_to_staff_messages       boolean not null default false,
  message_retention_months      int check (message_retention_months between 1 and 120),        -- NULL = not decided
  notification_retention_months int check (notification_retention_months between 1 and 120),
  updated_at                    timestamptz not null default now(),
  updated_by                    uuid references auth.users (id) on delete set null
);
insert into public.communication_settings (id) values (true);

create table public.conversations (
  id               uuid primary key default gen_random_uuid(),
  pair_key         text not null unique,                     -- direct conversation of exactly two users
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  last_message_at  timestamptz
);
create table public.conversation_members (
  conversation_id  uuid not null references public.conversations (id) on delete cascade,
  user_id          uuid not null references auth.users (id) on delete cascade,
  last_read_at     timestamptz,
  archived_at      timestamptz,
  primary key (conversation_id, user_id)
);
create index conversation_members_user on public.conversation_members (user_id);
create table public.messages (
  id               bigint generated always as identity primary key,
  conversation_id  uuid not null references public.conversations (id) on delete cascade,
  sender_id        uuid references auth.users (id) on delete set null,
  body             text not null check (length(trim(body)) between 1 and 4000),
  created_at       timestamptz not null default now()
);
create index messages_conversation on public.messages (conversation_id, id desc);

create table public.announcements (
  id            uuid primary key default gen_random_uuid(),
  title         text not null check (length(trim(title)) between 2 and 120),
  body          text not null check (length(trim(body)) between 2 and 5000),
  audience      text not null default 'alle' check (audience in ('alle', 'ausgewaehlt', 'standort')),
  location_id   uuid references public.locations (id),
  selected      uuid[] not null default '{}',               -- user ids for audience 'ausgewaehlt'
  status        text not null default 'entwurf' check (status in ('entwurf', 'veroeffentlicht', 'archiviert')),
  publish_at    timestamptz,
  expires_at    timestamptz,
  requires_ack  boolean not null default false,
  created_by    uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  published_by  uuid references auth.users (id) on delete set null,
  published_at  timestamptz,
  constraint announcements_location check (audience <> 'standort' or location_id is not null),
  constraint announcements_period check (expires_at is null or publish_at is null or expires_at > publish_at)
);
create table public.announcement_recipients (
  announcement_id  uuid not null references public.announcements (id) on delete cascade,
  user_id          uuid not null references auth.users (id) on delete cascade,
  read_at          timestamptz,
  acknowledged_at  timestamptz,
  primary key (announcement_id, user_id)
);
create index announcement_recipients_user on public.announcement_recipients (user_id);

create table public.email_settings (
  id                 boolean primary key default true check (id),
  enabled            boolean not null default false,
  provider           text not null default 'resend' check (provider in ('resend')),
  from_address       text check (from_address is null or from_address ~* '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$'),
  daily_limit        int not null default 100 check (daily_limit between 0 and 100000),    -- Resend free plan: 100/day
  monthly_limit      int not null default 3000 check (monthly_limit between 0 and 1000000), -- Resend free plan: 3,000/month
  max_attempts       int not null default 5 check (max_attempts between 1 and 10),
  stale_after_hours  int not null default 48 check (stale_after_hours between 1 and 720),
  approved_by        uuid references auth.users (id) on delete set null,
  approved_at        timestamptz,
  updated_at         timestamptz not null default now(),
  updated_by         uuid references auth.users (id) on delete set null,
  constraint email_enable_needs_approval check (not enabled or (approved_at is not null and from_address is not null))
);
insert into public.email_settings (id) values (true);

create table public.email_outbox (
  id                     uuid primary key default gen_random_uuid(),
  idempotency_key        text not null unique check (length(idempotency_key) <= 250),
  user_id                uuid not null references auth.users (id) on delete cascade,  -- address resolved at send time
  template               text not null check (template ~ '^[a-z_]{2,40}$'),
  params                 jsonb not null default '{}'::jsonb,                           -- no sensitive data
  status                 text not null default 'pending' check (status in ('pending', 'processing', 'sent', 'failed', 'cancelled')),
  attempts               int not null default 0,
  next_attempt_at        timestamptz not null default now(),
  processing_started_at  timestamptz,
  last_error             text check (last_error is null or length(last_error) <= 300),
  provider_message_id    text check (provider_message_id is null or length(provider_message_id) <= 200),
  created_at             timestamptz not null default now(),
  sent_at                timestamptz
);
create index email_outbox_due on public.email_outbox (status, next_attempt_at);


-- -------------------------------------------------------------------------------------
-- 2. Recipient helpers (delivery-time permission check, ignores MFA: MFA is checked on read)
-- -------------------------------------------------------------------------------------
create function private.user_has_permission(p_user uuid, p_permission text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case when o.effect = 'revoke' then false when o.effect = 'grant' then true
                else exists (select 1 from public.role_permissions rp where rp.role = p.role and rp.permission = p_permission) end
      from public.profiles p
      left join public.profile_permission_overrides o on o.profile_id = p.id and o.permission = p_permission
     where p.id = p_user and p.is_active), false)
$$;

create function private.users_with_permission(p_permission text, p_location uuid default null)
returns uuid[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(p.id), '{}') from public.profiles p
   where p.is_active and private.user_has_permission(p.id, p_permission)
     and (p_location is null or p.employee_id is null
          or exists (select 1 from public.employees e where e.id = p.employee_id and e.home_location_id = p_location)
          or exists (select 1 from public.employee_locations l where l.employee_id = p.employee_id and l.location_id = p_location))
$$;

create function private.user_of_employee(p_employee uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select p.id from public.profiles p where p.employee_id = p_employee and p.is_active limit 1
$$;

-- central, idempotent delivery (+ optional e-mail queueing when enabled)
create function private.notify(p_users uuid[], p_event_key text, p_category text, p_priority text, p_title text, p_body text,
                               p_link text, p_permission text default null)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare
  u uuid; v_n int := 0; v_pref public.notification_preferences; v_email boolean;
  v_actor uuid := (select auth.uid());
begin
  select enabled into v_email from public.email_settings;
  foreach u in array coalesce(p_users, '{}') loop
    continue when u is null or u = v_actor;
    continue when not exists (select 1 from public.profiles p where p.id = u and p.is_active);
    continue when p_permission is not null and not private.user_has_permission(u, p_permission);
    select * into v_pref from public.notification_preferences where user_id = u and category = p_category;
    if coalesce(v_pref.in_app, true) or p_priority = 'hoch' then
      insert into public.notifications (user_id, event_key, category, priority, title, body, link, required_permission)
      values (u, p_event_key, p_category, p_priority, p_title, p_body, p_link, p_permission)
      on conflict (user_id, event_key) do nothing;
      if found then v_n := v_n + 1; end if;
    end if;
    if coalesce(v_email, false) and coalesce(v_pref.email, false) then
      insert into public.email_outbox (idempotency_key, user_id, template, params)
      values (p_event_key || ':' || u::text, u, 'benachrichtigung', jsonb_build_object('titel', p_title, 'link', p_link))
      on conflict (idempotency_key) do nothing;
    end if;
  end loop;
  return v_n;
end $$;


-- -------------------------------------------------------------------------------------
-- 3. Automatic business notifications
-- -------------------------------------------------------------------------------------
-- prepared events of Steps 6–8 (appointments, applications, attendance corrections)
create function private.fanout_notification_event()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  a public.appointments; v_emp_user uuid; v_day text; c public.attendance_corrections;
begin
  if new.appointment_id is not null then
    select * into a from public.appointments where id = new.appointment_id;
    v_day := coalesce(to_char(a.starts_at at time zone 'Europe/Berlin', 'DD.MM. HH24:MI'), to_char(a.preferred_date, 'DD.MM.'));
    v_emp_user := private.user_of_employee(a.employee_id);
    case new.kind
    when 'appointment_requested' then
      perform private.notify(private.users_with_permission('appointments.manage', a.location_id), 'ne:' || new.id, 'termine', 'normal',
        'Neue Terminanfrage', 'Wunschtermin ' || coalesce(v_day, '–') || ' · ' || a.reference, '/admin/callbacks', 'appointments.manage');
    when 'appointment_assigned' then
      perform private.notify(array[private.user_of_employee(new.recipient_employee_id)], 'ne:' || new.id, 'termine', 'normal',
        'Termin zugewiesen', coalesce(v_day, '') || ' · ' || a.reference, '/staff/appointments', 'appointments.view_own');
    when 'appointment_confirmed', 'appointment_rejected', 'appointment_rescheduled', 'appointment_cancelled' then
      perform private.notify(array[v_emp_user], 'ne:' || new.id || ':ma', 'termine', 'normal',
        case new.kind when 'appointment_confirmed' then 'Termin bestätigt' when 'appointment_rejected' then 'Anfrage abgelehnt'
                      when 'appointment_rescheduled' then 'Termin verschoben' else 'Termin storniert' end,
        coalesce(v_day, '') || ' · ' || a.reference, '/staff/appointments', 'appointments.view_own');
      perform private.notify(private.users_with_permission('appointments.manage', a.location_id), 'ne:' || new.id || ':ad', 'termine', 'niedrig',
        case new.kind when 'appointment_confirmed' then 'Termin bestätigt' when 'appointment_rejected' then 'Anfrage abgelehnt'
                      when 'appointment_rescheduled' then 'Termin verschoben' else 'Termin storniert' end,
        coalesce(v_day, '') || ' · ' || a.reference, '/admin/appointments', 'appointments.manage');
    else null;
    end case;
  elsif new.application_id is not null then
    perform private.notify(private.users_with_permission('applications.manage'), 'ne:' || new.id, 'bewerbungen',
      case when new.kind = 'application_received' then 'normal' else 'niedrig' end,
      case when new.kind = 'application_received' then 'Neue Bewerbung' else 'Bewerbungsstatus geändert' end,
      new.payload ->> 'reference', '/admin/applications?bewerbung=' || new.application_id, 'applications.manage');
  elsif new.attendance_correction_id is not null then
    select * into c from public.attendance_corrections where id = new.attendance_correction_id;
    if new.kind = 'attendance_correction_requested' then
      perform private.notify(private.users_with_permission('attendance.correct'), 'ne:' || new.id, 'zeiterfassung', 'normal',
        'Korrekturantrag Zeiterfassung', 'für den ' || to_char(c.work_date, 'DD.MM.YYYY'), '/admin/attendance?bereich=korrekturen', 'attendance.correct');
    else
      perform private.notify(array[private.user_of_employee(c.employee_id)], 'ne:' || new.id, 'zeiterfassung', 'normal',
        case when new.payload ->> 'result' = 'genehmigt' then 'Korrektur genehmigt' else 'Korrektur abgelehnt' end,
        'für den ' || to_char(c.work_date, 'DD.MM.YYYY'), '/staff/attendance', 'attendance.track_own');
    end if;
  end if;
  return null;
end $$;
create trigger notification_events_fanout after insert on public.notification_events for each row execute function private.fanout_notification_event();

-- leave requests: new → managers; decision → employee
create function private.notify_leave()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_period text := to_char(new.starts_on, 'DD.MM.') || '–' || to_char(new.ends_on, 'DD.MM.YYYY');
begin
  if tg_op = 'INSERT' and new.status = 'beantragt' then
    perform private.notify(private.users_with_permission('leave.manage'), 'leave:' || new.id || ':neu', 'abwesenheit', 'normal',
      'Neuer Abwesenheitsantrag', v_period, '/admin/leave', 'leave.manage');
  elsif tg_op = 'UPDATE' and new.status is distinct from old.status and new.status in ('genehmigt', 'abgelehnt', 'storniert') then
    perform private.notify(array[private.user_of_employee(new.employee_id)], 'leave:' || new.id || ':' || new.status, 'abwesenheit', 'normal',
      case new.status when 'genehmigt' then 'Abwesenheit genehmigt' when 'abgelehnt' then 'Abwesenheit abgelehnt' else 'Abwesenheit storniert' end,
      v_period, '/staff/leave', 'leave.request_own');
  end if;
  return null;
end $$;
create trigger leave_requests_notify after insert or update of status on public.leave_requests for each row execute function private.notify_leave();

-- schedule change → employee
create function private.notify_schedule()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.notify(array[private.user_of_employee(new.employee_id)], 'schedule:' || new.id, 'personal', 'normal',
    'Dienstplan geändert', 'gültig ab ' || to_char(new.valid_from, 'DD.MM.YYYY'), '/staff/schedule', null);
  return null;
end $$;
create trigger work_schedules_notify after insert on public.work_schedules for each row execute function private.notify_schedule();

-- account activated (invitation accepted) → staff managers; role change → the user
create function private.notify_account()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform private.notify(private.users_with_permission('employees.manage'), 'account:' || new.id || ':aktiv', 'konto', 'niedrig',
      'Konto aktiviert', 'Eine Einladung wurde angenommen.', case when new.employee_id is not null then '/admin/employees/' || new.employee_id else '/admin/employees' end,
      'employees.manage');
  elsif new.role is distinct from old.role and new.is_active then
    perform private.notify(array[new.id], 'account:' || new.id || ':rolle:' || new.role || ':' || extract(epoch from now())::bigint, 'konto', 'hoch',
      'Deine Rolle wurde geändert', null, case when new.role = 'staff' then '/staff' else '/admin' end, null);
  end if;
  return null;
end $$;
create trigger profiles_notify after insert or update of role on public.profiles for each row execute function private.notify_account();

-- overtime approval → employee
create function private.notify_adjustment()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.kind = 'ueberstunden_freigabe' then
    perform private.notify(array[private.user_of_employee(new.employee_id)], 'adj:' || new.id, 'zeiterfassung', 'normal',
      'Überstunden freigegeben', 'Monat ' || to_char(new.month, 'MM/YYYY'), '/staff/attendance', 'attendance.track_own');
  end if;
  return null;
end $$;
create trigger working_time_adjustments_notify after insert on public.working_time_adjustments for each row execute function private.notify_adjustment();

-- monthly review: closed → employee; reopened with payroll → payroll managers
create function private.notify_account_month()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'abgeschlossen' and old.status is distinct from 'abgeschlossen' then
    perform private.notify(array[private.user_of_employee(new.employee_id)], 'wta:' || new.employee_id || ':' || new.month || ':' || extract(epoch from now())::bigint,
      'zeiterfassung', 'niedrig', 'Arbeitszeitkonto abgeschlossen', 'Monat ' || to_char(new.month, 'MM/YYYY'), '/staff/attendance', 'attendance.track_own');
  elsif new.status = 'offen' and old.status = 'abgeschlossen'
        and exists (select 1 from public.payroll_records r where r.employee_id = new.employee_id and r.month = new.month and r.superseded_at is null) then
    perform private.notify(private.users_with_permission('payroll.manage'), 'wta-reopen:' || new.employee_id || ':' || new.month || ':' || extract(epoch from now())::bigint,
      'lohn', 'hoch', 'Lohnvorbereitung prüfen', 'Zeitkonto ' || to_char(new.month, 'MM/YYYY') || ' wurde wieder geöffnet',
      '/admin/payroll?monat=' || to_char(new.month, 'YYYY-MM') || '&mitarbeiter=' || new.employee_id, 'payroll.manage');
  end if;
  return null;
end $$;
create trigger working_time_accounts_notify after insert or update of status on public.working_time_accounts for each row execute function private.notify_account_month();

-- recruitment: interview planned → recruiters
create function private.notify_application_event()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.action = 'gespraech_geplant' then
    perform private.notify(private.users_with_permission('applications.manage'), 'jae:' || new.id, 'bewerbungen', 'normal',
      'Vorstellungsgespräch geplant', new.note, '/admin/applications?bewerbung=' || new.application_id, 'applications.manage');
  end if;
  return null;
end $$;
create trigger job_application_events_notify after insert on public.job_application_events for each row execute function private.notify_application_event();

-- payroll: review/approval → payroll managers; release → employee (never amounts)
create function private.notify_payroll_event()
returns trigger language plpgsql security definer set search_path = '' as $$
declare r public.payroll_records; v_link text;
begin
  if new.record_id is null then return null; end if;
  select * into r from public.payroll_records where id = new.record_id;
  v_link := '/admin/payroll?monat=' || to_char(r.month, 'YYYY-MM') || '&mitarbeiter=' || r.employee_id;
  case new.action
  when 'zur_pruefung' then
    perform private.notify(private.users_with_permission('payroll.manage'), 'pe:' || new.id, 'lohn', 'normal', 'Lohnvorbereitung zur Prüfung',
      'Monat ' || to_char(r.month, 'MM/YYYY'), v_link, 'payroll.manage');
  when 'freigabe', 'freigabe_einzeln' then
    perform private.notify(private.users_with_permission('payroll.manage'), 'pe:' || new.id, 'lohn', 'niedrig', 'Lohnvorbereitung freigegeben',
      'Monat ' || to_char(r.month, 'MM/YYYY'), v_link, 'payroll.manage');
  when 'fuer_mitarbeiter_freigegeben' then
    perform private.notify(array[private.user_of_employee(r.employee_id)], 'pe:' || new.id, 'lohn', 'normal', 'Vergütungsübersicht verfügbar',
      'Monat ' || to_char(r.month, 'MM/YYYY'), '/staff/compensation', 'payroll.view_own');
  else null;
  end case;
  return null;
end $$;
create trigger payroll_events_notify after insert on public.payroll_events for each row execute function private.notify_payroll_event();

-- missing check-outs (daily job; idempotent per session)
create function private.notify_missing_checkouts()
returns int language plpgsql volatile security definer set search_path = '' as $$
declare s record; v_alert int; v_n int := 0;
begin
  select open_session_alert_min into v_alert from public.attendance_settings;
  for s in select x.id, x.employee_id, lower(x.eff_range) st from public.attendance_sessions x
            where x.voided_at is null and upper(x.eff_range) is null and now() - lower(x.eff_range) > make_interval(mins => coalesce(v_alert, 720)) loop
    v_n := v_n + private.notify(array[private.user_of_employee(s.employee_id)], 'checkout:' || s.id, 'zeiterfassung', 'hoch',
      'Ausstempeln fehlt', 'seit ' || to_char(s.st at time zone 'Europe/Berlin', 'DD.MM. HH24:MI'), '/staff/attendance', 'attendance.track_own');
    v_n := v_n + private.notify(private.users_with_permission('attendance.view_all'), 'checkout:' || s.id || ':ad', 'zeiterfassung', 'normal',
      'Ausstempeln fehlt', 'seit ' || to_char(s.st at time zone 'Europe/Berlin', 'DD.MM. HH24:MI'), '/admin/attendance', 'attendance.view_all');
  end loop;
  return v_n;
end $$;

create function private.cancel_stale_emails()
returns int language plpgsql volatile security definer set search_path = '' as $$
declare v_n int; v_h int;
begin
  select stale_after_hours into v_h from public.email_settings;
  update public.email_outbox set status = 'cancelled', last_error = 'Veraltet – nicht mehr gesendet'
   where status = 'pending' and created_at < now() - make_interval(hours => v_h);
  get diagnostics v_n = row_count;
  update public.email_outbox set status = 'pending', processing_started_at = null, last_error = 'Verarbeitung abgebrochen – erneut eingeplant'
   where status = 'processing' and processing_started_at < now() - interval '15 minutes';
  return v_n;
end $$;

create function private.daily_communication_jobs()
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.notify_missing_checkouts();
  perform private.cancel_stale_emails();
end $$;


-- -------------------------------------------------------------------------------------
-- 4. Notification RPCs (own notifications only)
-- -------------------------------------------------------------------------------------
create function private.active_user()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.is_active)
$$;

create function public.notification_status()
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when not private.active_user() then jsonb_build_object('unread', 0, 'unread_messages', 0, 'ack_pending', 0, 'latest_id', 0) else
    jsonb_build_object(
      'unread', (select count(*) from public.notifications n where n.user_id = (select auth.uid()) and n.read_at is null
                  and (n.required_permission is null or private.has_permission(n.required_permission))),
      'unread_messages', (select count(*) from public.messages m join public.conversation_members cm on cm.conversation_id = m.conversation_id
                           where cm.user_id = (select auth.uid()) and m.sender_id is distinct from (select auth.uid())
                             and m.created_at > coalesce(cm.last_read_at, '-infinity'::timestamptz)),
      'ack_pending', (select count(*) from public.announcement_recipients r join public.announcements a on a.id = r.announcement_id
                       where r.user_id = (select auth.uid()) and a.status = 'veroeffentlicht' and a.requires_ack and r.acknowledged_at is null
                         and (a.expires_at is null or a.expires_at > now())),
      'latest_id', coalesce((select max(id) from public.notifications n where n.user_id = (select auth.uid())), 0)) end
$$;

create function public.my_notifications(p_limit int default 20, p_before bigint default null, p_category text default null, p_unread_only boolean default false)
returns table (id bigint, category text, priority text, title text, body text, link text, created_at timestamptz, read_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select n.id, n.category, n.priority, n.title, n.body, n.link, n.created_at, n.read_at
    from public.notifications n
   where n.user_id = (select auth.uid()) and private.active_user()
     and (n.required_permission is null or private.has_permission(n.required_permission))
     and (p_before is null or n.id < p_before) and (p_category is null or n.category = p_category)
     and (not p_unread_only or n.read_at is null)
   order by n.id desc limit least(greatest(p_limit, 1), 100)
$$;

create function public.mark_notifications_read(p_ids bigint[] default null)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare v_n int;
begin
  if not private.active_user() then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  update public.notifications set read_at = now()
   where user_id = (select auth.uid()) and read_at is null and (p_ids is null or id = any(p_ids));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create function public.set_notification_preference(p_category text, p_in_app boolean, p_email boolean)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if not private.active_user() then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  insert into public.notification_preferences (user_id, category, in_app, email) values ((select auth.uid()), p_category, p_in_app, p_email)
  on conflict (user_id, category) do update set in_app = excluded.in_app, email = excluded.email;
end $$;


-- -------------------------------------------------------------------------------------
-- 5. Messaging
-- -------------------------------------------------------------------------------------
create function private.is_conversation_member(p_conversation uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.conversation_members m where m.conversation_id = p_conversation and m.user_id = (select auth.uid()))
$$;

create function private.may_message(p_from uuid, p_to uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_from <> p_to
     and exists (select 1 from public.profiles a where a.id = p_from and a.is_active)
     and exists (select 1 from public.profiles b where b.id = p_to and b.is_active)
     and ((select role from public.profiles where id = p_from) in ('admin', 'super_admin')
          or (select role from public.profiles where id = p_to) in ('admin', 'super_admin')
          or (select staff_to_staff_messages from public.communication_settings))
$$;

create function public.messaging_contacts()
returns table (user_id uuid, name text, role public.app_role)
language sql stable security definer set search_path = '' as $$
  select p.id, coalesce(e.first_name || ' ' || e.last_name, 'Konto'), p.role
    from public.profiles p left join public.employees e on e.id = p.employee_id
   where p.is_active and private.may_message((select auth.uid()), p.id)
   order by 2
$$;

create function public.start_conversation(p_user uuid)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_me uuid := (select auth.uid()); v_key text; v_id uuid;
begin
  if not private.may_message(v_me, p_user) then raise exception 'NICHT_ERLAUBT: Mit dieser Person ist keine Nachricht möglich.' using errcode = '42501'; end if;
  v_key := least(v_me::text, p_user::text) || ':' || greatest(v_me::text, p_user::text);
  insert into public.conversations (pair_key, created_by) values (v_key, v_me) on conflict (pair_key) do nothing returning id into v_id;
  if v_id is null then select id into v_id from public.conversations where pair_key = v_key;
  else insert into public.conversation_members (conversation_id, user_id) values (v_id, v_me), (v_id, p_user);
  end if;
  return v_id;
end $$;

create function public.send_message(p_conversation uuid, p_body text)
returns bigint language plpgsql volatile security definer set search_path = '' as $$
declare v_me uuid := (select auth.uid()); v_other uuid; v_id bigint; v_name text;
begin
  if not exists (select 1 from public.conversation_members where conversation_id = p_conversation and user_id = v_me) then
    raise exception 'Keine Berechtigung.' using errcode = '42501';
  end if;
  select user_id into v_other from public.conversation_members where conversation_id = p_conversation and user_id <> v_me;
  if not private.may_message(v_me, v_other) then raise exception 'NICHT_ERLAUBT: Nachrichten an diese Person sind nicht (mehr) möglich.' using errcode = '42501'; end if;
  if length(trim(coalesce(p_body, ''))) = 0 then raise exception 'LEER: Bitte eine Nachricht eingeben.' using errcode = 'P0001'; end if;
  if (select count(*) from public.messages where sender_id = v_me and created_at > now() - interval '1 minute') >= 20 then
    raise exception 'ZU_VIELE: Zu viele Nachrichten in kurzer Zeit.' using errcode = 'P0001';
  end if;
  insert into public.messages (conversation_id, sender_id, body) values (p_conversation, v_me, left(trim(p_body), 4000)) returning id into v_id;
  update public.conversations set last_message_at = now() where id = p_conversation;
  update public.conversation_members set last_read_at = now(), archived_at = null where conversation_id = p_conversation and user_id = v_me;
  update public.conversation_members set archived_at = null where conversation_id = p_conversation and user_id = v_other;
  select coalesce(e.first_name, 'Kollegium') into v_name from public.profiles p left join public.employees e on e.id = p.employee_id where p.id = v_me;
  perform private.notify(array[v_other], 'msg:' || v_id, 'nachrichten', 'normal', 'Neue Nachricht von ' || coalesce(v_name, 'Kollegium'), null,
    case when (select role from public.profiles where id = v_other) = 'staff' then '/staff/nachrichten?gespraech=' else '/admin/nachrichten?gespraech=' end || p_conversation, null);
  return v_id;
end $$;

create function public.my_conversations(p_archived boolean default false, p_limit int default 50, p_offset int default 0)
returns table (conversation_id uuid, other_user uuid, other_name text, last_message_at timestamptz, last_body text, last_from_me boolean,
               unread bigint, other_last_read_at timestamptz, archived boolean, may_send boolean)
language sql stable security definer set search_path = '' as $$
  select c.id, o.user_id, coalesce(e.first_name || ' ' || e.last_name, 'Konto'), c.last_message_at,
         (select left(m.body, 80) from public.messages m where m.conversation_id = c.id order by m.id desc limit 1),
         (select m.sender_id = (select auth.uid()) from public.messages m where m.conversation_id = c.id order by m.id desc limit 1),
         (select count(*) from public.messages m where m.conversation_id = c.id and m.sender_id is distinct from (select auth.uid())
            and m.created_at > coalesce(me.last_read_at, '-infinity'::timestamptz)),
         o.last_read_at, me.archived_at is not null, private.may_message((select auth.uid()), o.user_id)
    from public.conversation_members me
    join public.conversations c on c.id = me.conversation_id
    join public.conversation_members o on o.conversation_id = c.id and o.user_id <> me.user_id
    left join public.profiles op on op.id = o.user_id
    left join public.employees e on e.id = op.employee_id
   where me.user_id = (select auth.uid()) and private.active_user() and ((me.archived_at is not null) = p_archived)
   order by c.last_message_at desc nulls last limit least(greatest(p_limit, 1), 100) offset greatest(p_offset, 0)
$$;

create function public.mark_conversation_read(p_conversation uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.conversation_members set last_read_at = now() where conversation_id = p_conversation and user_id = (select auth.uid());
  if not found then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  update public.notifications set read_at = now() where user_id = (select auth.uid()) and category = 'nachrichten' and read_at is null
     and link like '%gespraech=' || p_conversation::text;
end $$;

create function public.archive_conversation(p_conversation uuid, p_archived boolean)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.conversation_members set archived_at = case when p_archived then now() end where conversation_id = p_conversation and user_id = (select auth.uid());
  if not found then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
end $$;

create function public.search_messages(p_query text, p_limit int default 20, p_offset int default 0)
returns table (message_id bigint, conversation_id uuid, body text, created_at timestamptz, from_me boolean)
language sql stable security definer set search_path = '' as $$
  select m.id, m.conversation_id, left(m.body, 200), m.created_at, m.sender_id = (select auth.uid())
    from public.messages m join public.conversation_members cm on cm.conversation_id = m.conversation_id and cm.user_id = (select auth.uid())
   where private.active_user() and length(trim(coalesce(p_query, ''))) >= 2 and m.body ilike '%' || trim(p_query) || '%'
   order by m.id desc limit least(greatest(p_limit, 1), 50) offset greatest(p_offset, 0)
$$;


-- -------------------------------------------------------------------------------------
-- 6. Announcements (settings.manage)
-- -------------------------------------------------------------------------------------
create function public.save_announcement(p jsonb)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_id uuid := nullif(p ->> 'id', '')::uuid;
begin
  if not private.has_permission('settings.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if v_id is null then
    insert into public.announcements (title, body, audience, location_id, selected, publish_at, expires_at, requires_ack, created_by)
    values (trim(p ->> 'title'), trim(p ->> 'body'), coalesce(p ->> 'audience', 'alle'), nullif(p ->> 'location_id', '')::uuid,
            coalesce(array(select jsonb_array_elements_text(p -> 'selected'))::uuid[], '{}'), nullif(p ->> 'publish_at', '')::timestamptz,
            nullif(p ->> 'expires_at', '')::timestamptz, coalesce((p ->> 'requires_ack')::boolean, false), (select auth.uid()))
    returning id into v_id;
  else
    update public.announcements set title = trim(p ->> 'title'), body = trim(p ->> 'body'), audience = coalesce(p ->> 'audience', 'alle'),
           location_id = nullif(p ->> 'location_id', '')::uuid, selected = coalesce(array(select jsonb_array_elements_text(p -> 'selected'))::uuid[], '{}'),
           publish_at = nullif(p ->> 'publish_at', '')::timestamptz, expires_at = nullif(p ->> 'expires_at', '')::timestamptz,
           requires_ack = coalesce((p ->> 'requires_ack')::boolean, false)
     where id = v_id and status = 'entwurf';
    if not found then raise exception 'NUR_ENTWURF: Veröffentlichte Ankündigungen werden nicht mehr geändert.' using errcode = 'P0001'; end if;
  end if;
  return v_id;
end $$;

create function public.publish_announcement(p_id uuid)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare a public.announcements; v_users uuid[]; v_n int;
begin
  if not private.has_permission('settings.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  select * into a from public.announcements where id = p_id and status = 'entwurf' for update;
  if not found then raise exception 'Ankündigung nicht gefunden oder bereits veröffentlicht.' using errcode = '22023'; end if;
  select coalesce(array_agg(p.id), '{}') into v_users from public.profiles p
   where p.is_active and (a.audience = 'alle'
      or (a.audience = 'ausgewaehlt' and p.id = any(a.selected))
      or (a.audience = 'standort' and p.employee_id is not null and (exists (select 1 from public.employees e where e.id = p.employee_id and e.home_location_id = a.location_id)
                                                                    or exists (select 1 from public.employee_locations l where l.employee_id = p.employee_id and l.location_id = a.location_id))));
  insert into public.announcement_recipients (announcement_id, user_id) select p_id, u from unnest(v_users) u on conflict do nothing;
  get diagnostics v_n = row_count;
  update public.announcements set status = 'veroeffentlicht', published_at = now(), published_by = (select auth.uid()), publish_at = coalesce(publish_at, now()) where id = p_id;
  perform private.notify(v_users, 'ann:' || p_id, 'ankuendigungen', case when a.requires_ack then 'hoch' else 'normal' end,
    case when a.requires_ack then 'Ankündigung – Bestätigung erbeten' else 'Neue Ankündigung' end, left(a.title, 120), null, null);
  update public.notifications set link = case when exists (select 1 from public.profiles p where p.id = user_id and p.role = 'staff') then '/staff/ankuendigungen' else '/admin/nachrichten?bereich=ankuendigungen' end
   where event_key = 'ann:' || p_id;
  return v_n;
end $$;

create function public.archive_announcement(p_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if not private.has_permission('settings.manage') then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  update public.announcements set status = 'archiviert' where id = p_id and status = 'veroeffentlicht';
  if not found then raise exception 'Nicht möglich.' using errcode = '22023'; end if;
end $$;

create function public.my_announcements()
returns table (id uuid, title text, body text, published_at timestamptz, expires_at timestamptz, requires_ack boolean, read_at timestamptz, acknowledged_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select a.id, a.title, a.body, a.published_at, a.expires_at, a.requires_ack, r.read_at, r.acknowledged_at
    from public.announcement_recipients r join public.announcements a on a.id = r.announcement_id
   where r.user_id = (select auth.uid()) and private.active_user() and a.status = 'veroeffentlicht'
     and (a.publish_at is null or a.publish_at <= now()) and (a.expires_at is null or a.expires_at > now())
   order by a.published_at desc
$$;

create function public.mark_announcement_read(p_id uuid, p_acknowledge boolean default false)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.announcement_recipients r set read_at = coalesce(r.read_at, now()),
         acknowledged_at = case when p_acknowledge then coalesce(r.acknowledged_at, now()) else r.acknowledged_at end
   where r.announcement_id = p_id and r.user_id = (select auth.uid()) and private.active_user()
     and exists (select 1 from public.announcements a where a.id = p_id and a.status = 'veroeffentlicht' and (not p_acknowledge or a.requires_ack));
  if not found then raise exception 'Ankündigung nicht gefunden.' using errcode = '22023'; end if;
  update public.notifications set read_at = now() where user_id = (select auth.uid()) and event_key = 'ann:' || p_id and read_at is null;
end $$;


-- -------------------------------------------------------------------------------------
-- 7. E-mail outbox worker functions (secret key; only when enabled; quota-limited)
-- -------------------------------------------------------------------------------------
create function public.claim_email_batch(p_limit int default 10)
returns table (id uuid, user_id uuid, email text, template text, params jsonb, attempts int)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare s public.email_settings; v_day int; v_month int; v_room int;
begin
  select * into s from public.email_settings;
  if not s.enabled then return; end if;
  select count(*) filter (where sent_at >= date_trunc('day', now())), count(*) filter (where sent_at >= date_trunc('month', now()))
    into v_day, v_month from public.email_outbox where status in ('sent', 'processing');
  v_room := least(greatest(p_limit, 0), 50, s.daily_limit - v_day, s.monthly_limit - v_month);
  if v_room <= 0 then return; end if;
  return query
    with c as (
      select o.id from public.email_outbox o where o.status = 'pending' and o.next_attempt_at <= now()
       order by o.created_at limit v_room for update skip locked)
    update public.email_outbox o set status = 'processing', processing_started_at = now(), attempts = o.attempts + 1
      from c where o.id = c.id
    returning o.id, o.user_id, (select u.email from auth.users u where u.id = o.user_id)::text, o.template, o.params, o.attempts;
end $$;

create function public.complete_email(p_id uuid, p_ok boolean, p_provider_id text default null, p_error text default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare s public.email_settings; o public.email_outbox;
begin
  select * into s from public.email_settings;
  select * into o from public.email_outbox where id = p_id and status = 'processing' for update;
  if not found then return; end if;                                 -- idempotent
  if p_ok then
    update public.email_outbox set status = 'sent', sent_at = now(), provider_message_id = left(p_provider_id, 200), last_error = null where id = p_id;
  elsif o.attempts >= s.max_attempts then
    update public.email_outbox set status = 'failed', last_error = left(p_error, 300) where id = p_id;
  else
    update public.email_outbox set status = 'pending', processing_started_at = null, last_error = left(p_error, 300),
           next_attempt_at = now() + make_interval(mins => (power(2, o.attempts))::int) where id = p_id;   -- 2, 4, 8, 16 … minutes
  end if;
end $$;

create function public.email_overview()
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when not private.has_permission('settings.manage') then null else jsonb_build_object(
    'settings', (select jsonb_build_object('enabled', enabled, 'provider', provider, 'from_address', from_address, 'daily_limit', daily_limit,
                  'monthly_limit', monthly_limit, 'max_attempts', max_attempts, 'stale_after_hours', stale_after_hours, 'approved_at', approved_at) from public.email_settings),
    'counts', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.email_outbox group by status) x),
    'sent_today', (select count(*) from public.email_outbox where sent_at >= date_trunc('day', now())),
    'sent_month', (select count(*) from public.email_outbox where sent_at >= date_trunc('month', now())),
    'recent', (select coalesce(jsonb_agg(jsonb_build_object('template', template, 'status', status, 'attempts', attempts, 'created_at', created_at, 'last_error', last_error)
                 order by created_at desc), '[]'::jsonb) from (select * from public.email_outbox order by created_at desc limit 20) r)) end
$$;


-- -------------------------------------------------------------------------------------
-- 8. Audit, RLS, grants, daily job
-- -------------------------------------------------------------------------------------
create trigger audit_communication_settings after insert or update or delete on public.communication_settings for each row execute function audit.capture();
create trigger communication_settings_updated before update on public.communication_settings for each row execute function private.set_updated_by();
create trigger audit_email_settings after insert or update or delete on public.email_settings for each row execute function audit.capture();
create trigger email_settings_updated before update on public.email_settings for each row execute function private.set_updated_by();
create trigger audit_announcements after insert or update or delete on public.announcements for each row execute function audit.capture('body');

alter table public.notifications             enable row level security;
alter table public.notification_preferences  enable row level security;
alter table public.communication_settings    enable row level security;
alter table public.conversations             enable row level security;
alter table public.conversation_members      enable row level security;
alter table public.messages                  enable row level security;
alter table public.announcements             enable row level security;
alter table public.announcement_recipients   enable row level security;
alter table public.email_settings            enable row level security;
alter table public.email_outbox              enable row level security;

create policy notifications_own on public.notifications for select to authenticated
  using (user_id = (select auth.uid()) and (select private.active_user())
         and (required_permission is null or private.has_permission(required_permission)));
create policy notification_preferences_own on public.notification_preferences for select to authenticated using (user_id = (select auth.uid()));
create policy communication_settings_read on public.communication_settings for select to authenticated using (true);
create policy communication_settings_update on public.communication_settings for update to authenticated
  using ((select private.has_permission('settings.manage'))) with check ((select private.has_permission('settings.manage')));
create policy conversations_member on public.conversations for select to authenticated
  using ((select private.active_user()) and private.is_conversation_member(id));
create policy conversation_members_member on public.conversation_members for select to authenticated
  using ((select private.active_user()) and private.is_conversation_member(conversation_id));
create policy messages_member on public.messages for select to authenticated
  using ((select private.active_user()) and private.is_conversation_member(conversation_id));
create policy announcements_admin on public.announcements for select to authenticated using ((select private.has_permission('settings.manage')));
create policy announcement_recipients_read on public.announcement_recipients for select to authenticated
  using (user_id = (select auth.uid()) or (select private.has_permission('settings.manage')));
create policy email_settings_read on public.email_settings for select to authenticated using ((select private.has_permission('settings.manage')));
create policy email_settings_update on public.email_settings for update to authenticated
  using ((select private.is_super_admin())) with check ((select private.is_super_admin()));
create policy email_outbox_read on public.email_outbox for select to authenticated using ((select private.has_permission('settings.manage')));

grant select on public.notifications, public.notification_preferences, public.communication_settings, public.conversations, public.conversation_members,
  public.messages, public.announcements, public.announcement_recipients, public.email_settings, public.email_outbox to authenticated;
grant update (staff_to_staff_messages, message_retention_months, notification_retention_months) on public.communication_settings to authenticated;
grant update (enabled, from_address, daily_limit, monthly_limit, max_attempts, stale_after_hours, approved_by, approved_at) on public.email_settings to authenticated;

revoke execute on function
  private.user_has_permission(uuid, text), private.users_with_permission(text, uuid), private.user_of_employee(uuid),
  private.notify(uuid[], text, text, text, text, text, text, text), private.fanout_notification_event(), private.notify_leave(), private.notify_schedule(),
  private.notify_account(), private.notify_adjustment(), private.notify_account_month(), private.notify_application_event(), private.notify_payroll_event(),
  private.notify_missing_checkouts(), private.cancel_stale_emails(), private.daily_communication_jobs(), private.active_user(), private.may_message(uuid, uuid),
  private.is_conversation_member(uuid),
  public.notification_status(), public.my_notifications(int, bigint, text, boolean), public.mark_notifications_read(bigint[]),
  public.set_notification_preference(text, boolean, boolean), public.messaging_contacts(), public.start_conversation(uuid), public.send_message(uuid, text),
  public.my_conversations(boolean, int, int), public.mark_conversation_read(uuid), public.archive_conversation(uuid, boolean), public.search_messages(text, int, int),
  public.save_announcement(jsonb), public.publish_announcement(uuid), public.archive_announcement(uuid), public.my_announcements(),
  public.mark_announcement_read(uuid, boolean), public.claim_email_batch(int), public.complete_email(uuid, boolean, text, text), public.email_overview()
from public, anon, authenticated, service_role;

-- used inside RLS policies (caller's rights)
grant execute on function private.active_user(), private.is_conversation_member(uuid) to authenticated;
grant execute on function
  public.notification_status(), public.my_notifications(int, bigint, text, boolean), public.mark_notifications_read(bigint[]),
  public.set_notification_preference(text, boolean, boolean), public.messaging_contacts(), public.start_conversation(uuid), public.send_message(uuid, text),
  public.my_conversations(boolean, int, int), public.mark_conversation_read(uuid), public.archive_conversation(uuid, boolean), public.search_messages(text, int, int),
  public.save_announcement(jsonb), public.publish_announcement(uuid), public.archive_announcement(uuid), public.my_announcements(),
  public.mark_announcement_read(uuid, boolean), public.email_overview()
to authenticated;
-- future e-mail worker (server cron with the secret key) — does nothing while e-mail is disabled
grant execute on function public.claim_email_batch(int), public.complete_email(uuid, boolean, text, text) to service_role;

-- one daily job (no polling, no heartbeat): missing check-outs + stale e-mails. 22:30 UTC ≈ 23:30/00:30 Berlin
create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('ph-communication-daily', '30 22 * * *', 'select private.daily_communication_jobs()');
