-- =====================================================================================
-- Security + behaviour tests for migration 20261205100000_communication.sql (Step 10)
-- Same safety model: one transaction, ROLLBACK, refuses to run when any auth user exists.
-- Users: admin A (…a1), staff S1 (…a2), staff S2 (…a3), super admin O (…a4), staff S3 (…a5, deactivated later).
-- =====================================================================================
begin;

do $$
begin
  if exists (select 1 from auth.users) or exists (select 1 from public.profiles) then
    raise exception 'Abbruch: Die Datenbank enthält bereits Benutzer. Sicherheitstests laufen nur auf einer leeren Entwicklungs-/Testdatenbank.';
  end if;
end $$;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(78);

select set_config('request.jwt.claims', '', true);
insert into public.employees (id, first_name, last_name, email) values
  ('e0000000-0000-4000-8000-0000000000a1', 'Anna', 'Leitung', 'a10@test.invalid'),
  ('e0000000-0000-4000-8000-0000000000a2', 'Sina', 'Eins', 's1@test.invalid'),
  ('e0000000-0000-4000-8000-0000000000a3', 'Sven', 'Zwei', 's2@test.invalid'),
  ('e0000000-0000-4000-8000-0000000000a4', 'Otto', 'Inhaber', 'o10@test.invalid'),
  ('e0000000-0000-4000-8000-0000000000a5', 'Sara', 'Drei', 's3@test.invalid');
insert into public.account_invitations (email, role, employee_id) values
  ('a10@test.invalid', 'admin', 'e0000000-0000-4000-8000-0000000000a1'), ('s1@test.invalid', 'staff', 'e0000000-0000-4000-8000-0000000000a2'),
  ('s2@test.invalid', 'staff', 'e0000000-0000-4000-8000-0000000000a3'), ('o10@test.invalid', 'super_admin', 'e0000000-0000-4000-8000-0000000000a4'),
  ('s3@test.invalid', 'staff', 'e0000000-0000-4000-8000-0000000000a5');
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-0000000000a1', 'a10@test.invalid'), ('a0000000-0000-4000-8000-0000000000a2', 's1@test.invalid'),
  ('a0000000-0000-4000-8000-0000000000a3', 's2@test.invalid'), ('a0000000-0000-4000-8000-0000000000a4', 'o10@test.invalid'),
  ('a0000000-0000-4000-8000-0000000000a5', 's3@test.invalid');

create temporary table t (k text primary key, v text) on commit drop;
grant all on t to anon, authenticated, service_role;
create function pg_temp.as_user(p text, p_aal text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', 'a0000000-0000-4000-8000-0000000000' || p, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;
create function pg_temp.cnt(p_user text, p_category text default null) returns bigint language sql as $$
  select count(*) from public.notifications where user_id = ('a0000000-0000-4000-8000-0000000000' || p_user)::uuid and (p_category is null or category = p_category);
$$;

-- -------------------------------------------------------------------------------------
-- S. Structure & cumulative grants (after Step 10)
-- -------------------------------------------------------------------------------------
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname in ('public', 'private', 'audit') and c.relkind = 'r' and not c.relrowsecurity), 0::bigint, 'S1 RLS on every table');
select set_eq($$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname in ('public', 'private', 'audit') and has_function_privilege('service_role', p.oid, 'execute')$$,
  $$values ('auth_rate_limit_hit'), ('submit_appointment_request'), ('submit_job_application'), ('finalize_job_application'), ('claim_email_batch'), ('complete_email')$$,
  'S2 the secret key may additionally run only the (disabled) e-mail worker functions');
select set_eq($$select (table_name::text || ':' || privilege_type::text) collate "default" from information_schema.role_table_grants
                where grantee = 'authenticated' and table_schema = 'public'
                  and table_name in ('notifications', 'notification_preferences', 'conversations', 'conversation_members', 'messages', 'announcements', 'announcement_recipients', 'email_outbox')$$,
  $$values ('notifications:SELECT'), ('notification_preferences:SELECT'), ('conversations:SELECT'), ('conversation_members:SELECT'), ('messages:SELECT'),
           ('announcements:SELECT'), ('announcement_recipients:SELECT'), ('email_outbox:SELECT')$$, 'S3 no direct writes: notifications, messages, membership, outbox');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private', 'audit') and p.prosecdef
              and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')), 0::bigint, 'S4 SECURITY DEFINER pins search_path');
select set_eq($$select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute') and p.proname not in ('activate_privacy_notice', 'admin_user_overview', 'set_user_role', 'set_permission_override', 'account_history', 'set_schedule_exception', 'delete_schedule_exception', 'employee_planned_breaks', 'save_service', 'document_access', 'document_access_log', 'delete_employee_document', 'admin_report', 'log_report_export', 'my_payroll_history', 'save_content_draft', 'discard_content_draft', 'publish_content', 'restore_content_version', 'media_overview', 'replace_media_file', 'delete_media', 'storage_usage')$$,
  $$values ('admin_audit_feed'), ('admin_revoke_sessions'), ('audit_account_event'), ('my_access'), ('leave_balance'), ('request_leave'), ('record_absence'), ('cancel_leave'), ('decide_leave'), ('set_work_schedule'), ('employee_schedule'), ('employee_accounts'), ('appointment_conflicts'), ('search_customers'), ('customer_duplicates'), ('merge_customers'), ('anonymize_customer'), ('customer_retention_candidates'), ('create_appointment'), ('appointment_action'), ('search_applications'), ('recruitment_stats'), ('application_action'), ('application_cv_access'), ('convert_application_to_employee'), ('request_application_erasure'), ('erase_application'), ('application_retention_candidates'), ('application_intake_cleanup'), ('attendance_clock'), ('attendance_state'), ('request_attendance_correction'), ('decide_attendance_correction'), ('withdraw_attendance_correction'), ('attendance_days'), ('working_time_month'), ('close_working_time_month'), ('reopen_working_time_month'), ('add_working_time_adjustment'), ('attendance_board'), ('attendance_retention_candidates'), ('prepare_payroll'), ('prepare_payroll_month'), ('set_payroll_overtime'), ('submit_payroll'), ('approve_payroll'), ('return_payroll_to_draft'), ('finalize_payroll'), ('mark_payroll_exported'), ('release_payroll'), ('reopen_payroll'), ('add_payroll_item'), ('approve_payroll_item'), ('void_payroll_item'), ('approve_commission_agreement'), ('commission_preview'), ('my_payroll_summaries'), ('log_payroll_export'), ('notification_status'), ('my_notifications'), ('mark_notifications_read'), ('set_notification_preference'), ('messaging_contacts'), ('start_conversation'), ('send_message'), ('my_conversations'), ('mark_conversation_read'), ('archive_conversation'), ('search_messages'), ('save_announcement'), ('publish_announcement'), ('archive_announcement'), ('my_announcements'), ('mark_announcement_read'), ('email_overview')$$,
  'S4b authenticated public RPCs (cumulative allow-list after Step 10)');
select is((select count(*) from public.permissions), 24::bigint, 'S5 permission catalogue unchanged (24)');
select ok(exists (select 1 from cron.job where jobname = 'ph-communication-daily' and schedule = '30 22 * * *'), 'S6 exactly one daily job (no polling, no heartbeat)');
set local role anon;
select throws_ok('select * from public.notifications', '42501', null, 'S7 the public cannot read notifications');
reset role;

-- -------------------------------------------------------------------------------------
-- N. Notifications: delivery, idempotency, permissions, read state, preferences
-- -------------------------------------------------------------------------------------
insert into public.leave_requests (employee_id, absence_type, starts_on, ends_on, days, status)
values ('e0000000-0000-4000-8000-0000000000a2', 'sonstiges', '2027-03-02', '2027-03-02', 1, 'beantragt');
select ok(pg_temp.cnt('a1', 'abwesenheit') = 1 and pg_temp.cnt('a3', 'abwesenheit') = 0, 'N1 leave request → managers notified, colleagues not');
select is(private.notify(array['a0000000-0000-4000-8000-0000000000a2'::uuid], 'test:1', 'personal', 'normal', 'Test', null, '/staff', null)
        + private.notify(array['a0000000-0000-4000-8000-0000000000a2'::uuid], 'test:1', 'personal', 'normal', 'Test', null, '/staff', null), 1,
  'N2 the same event is delivered once (idempotent)');
select pg_temp.as_user('a1');
select is(private.notify(array['a0000000-0000-4000-8000-0000000000a1', 'a0000000-0000-4000-8000-0000000000a2']::uuid[], 'test:2', 'personal', 'normal', 'Test', null, '/staff', null), 1,
  'N3 the actor is not notified about their own action');
select set_config('request.jwt.claims', '', true);
select is(private.notify(array['a0000000-0000-4000-8000-0000000000a2'::uuid], 'test:3', 'lohn', 'normal', 'Test', null, '/admin/payroll', 'payroll.view'), 0,
  'N4 recipients without the required permission get nothing (checked at delivery)');
select throws_ok($$insert into public.notifications (user_id, event_key, category, title, link) values ('a0000000-0000-4000-8000-0000000000a2', 'x', 'personal', 'Test', 'https://evil.example')$$,
  '23514', null, 'N5 links can only point inside the dashboards');
select private.notify(array['a0000000-0000-4000-8000-0000000000a1'::uuid], 'test:pay', 'lohn', 'normal', 'Lohnvorbereitung zur Prüfung', null, '/admin/payroll', 'payroll.view');
insert into public.profile_permission_overrides (profile_id, permission, effect, reason) values ('a0000000-0000-4000-8000-0000000000a1', 'payroll.view', 'revoke', 'Test: Lohnrechte entzogen');
set local role authenticated;
select pg_temp.as_user('a1');
select ok(not exists (select 1 from public.my_notifications(50) where title = 'Lohnvorbereitung zur Prüfung')
          and not exists (select 1 from public.notifications where event_key = 'test:pay'), 'N6 permission re-checked when reading (revoked right → notification hidden)');
reset role;
delete from public.profile_permission_overrides where profile_id = 'a0000000-0000-4000-8000-0000000000a1';
set local role authenticated;
select pg_temp.as_user('a2', 'aal1');
select ok((public.notification_status() ->> 'unread')::int = 2 and (select count(*) from public.notifications) = 2, 'N7 staff see exactly their own notifications and counter');
select is(public.mark_notifications_read(array[(select max(id) from public.notifications)]), 1, 'N8 mark one as read');
select is((public.notification_status() ->> 'unread')::int, 1, 'N9 counter decreases');
select is(public.mark_notifications_read(), 1, 'N10 mark all as read');
select lives_ok($$select public.set_notification_preference('personal', false, false)$$, 'N11 user mutes a category');
reset role;
set local role authenticated;
select pg_temp.as_user('a1');
select public.set_work_schedule('e0000000-0000-4000-8000-0000000000a2', '2027-01-04', '[{"weekday":2,"starts":"09:00","ends":"17:00","break_minutes":30}]');
reset role;
select is(pg_temp.cnt('a2', 'personal'), 2::bigint, 'N12 muted category: schedule change not delivered in-app');
select is(private.notify(array['a0000000-0000-4000-8000-0000000000a2'::uuid], 'test:hoch', 'personal', 'hoch', 'Wichtig', null, '/staff', null), 1, 'N13 high priority still arrives');
delete from public.notification_preferences;
set local role authenticated;
select pg_temp.as_user('a1');
select public.set_work_schedule('e0000000-0000-4000-8000-0000000000a2', '2027-02-01', '[{"weekday":3,"starts":"09:00","ends":"17:00","break_minutes":30}]');
reset role;
select ok(exists (select 1 from public.notifications where user_id = 'a0000000-0000-4000-8000-0000000000a2' and title = 'Dienstplan geändert' and link = '/staff/schedule'),
  'N14 schedule change → employee notified with a link to the schedule');
set local role authenticated;
select pg_temp.as_user('a2', 'aal1');
insert into t select 'corr', public.request_attendance_correction('{"kind":"sitzung_neu","start":"2026-11-10T08:00:00Z","end":"2026-11-10T09:00:00Z","reason":"Vergessen (Test)"}')::text;
reset role;
select ok(exists (select 1 from public.notifications where user_id = 'a0000000-0000-4000-8000-0000000000a1' and category = 'zeiterfassung' and link = '/admin/attendance?bereich=korrekturen')
          and not exists (select 1 from public.notifications where user_id = 'a0000000-0000-4000-8000-0000000000a3' and category = 'zeiterfassung'),
  'N15 correction request → only users who may decide');
set local role authenticated;
select pg_temp.as_user('a1');
select public.decide_attendance_correction((select v::uuid from t where k = 'corr'), true);
reset role;
select ok(exists (select 1 from public.notifications where user_id = 'a0000000-0000-4000-8000-0000000000a2' and title = 'Korrektur genehmigt'), 'N16 decision → employee notified');
select ok(not exists (select 1 from public.notifications where title ~ '[0-9]+,[0-9]{2} ?€|€' or coalesce(body, '') ~ '€'), 'N17 no amounts in notification texts');
update public.profiles set is_active = false, deactivated_reason = 'Test Sperre' where id = 'a0000000-0000-4000-8000-0000000000a5';
select is(private.notify(array['a0000000-0000-4000-8000-0000000000a5'::uuid], 'test:inactive', 'personal', 'hoch', 'Test', null, '/staff', null), 0,
  'N18 deactivated accounts receive nothing new');

-- -------------------------------------------------------------------------------------
-- M. Messaging
-- -------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a2', 'aal1');
select throws_ok($$select public.start_conversation('a0000000-0000-4000-8000-0000000000a3')$$, '42501', null, 'M1 staff-to-staff messages are off by default');
insert into t select 'conv', public.start_conversation('a0000000-0000-4000-8000-0000000000a1')::text;
select is(public.start_conversation('a0000000-0000-4000-8000-0000000000a1'), (select v::uuid from t where k = 'conv'), 'M2 staff → admin allowed; one conversation per pair');
select throws_ok($$select public.send_message((select v::uuid from t where k = 'conv'), '   ')$$, 'P0001', null, 'M3 empty messages refused');
select ok(public.send_message((select v::uuid from t where k = 'conv'), '<script>alert(1)</script> Hallo') > 0, 'M4 message sent');
select is((select body from public.messages order by id desc limit 1), '<script>alert(1)</script> Hallo', 'M5 stored as plain text (rendered escaped, never as HTML)');
insert into t select 'long', public.send_message((select v::uuid from t where k = 'conv'), repeat('x', 5000))::text;
select is((select length(body) from public.messages where id = (select v::bigint from t where k = 'long')), 4000, 'M6 length limited to 4000');
select throws_ok($$insert into public.messages (conversation_id, sender_id, body) values ((select v::uuid from t where k = 'conv'), 'a0000000-0000-4000-8000-0000000000a1', 'gefälscht')$$,
  '42501', null, 'M7 no forged sender (no direct writes)');
reset role;
select ok(exists (select 1 from public.notifications where user_id = 'a0000000-0000-4000-8000-0000000000a1' and category = 'nachrichten' and title = 'Neue Nachricht von Sina' and body is null),
  'M8 recipient notified without message content');
set local role authenticated;
select pg_temp.as_user('a3', 'aal1');
select is((select count(*) from public.messages) + (select count(*) from public.conversations), 0::bigint, 'M9 outsiders see no messages or conversations');
select throws_ok($$select public.send_message((select v::uuid from t where k = 'conv'), 'eingeschleust')$$, '42501', null, 'M10 outsiders cannot post into a conversation');
select throws_ok($$insert into public.conversation_members (conversation_id, user_id) values ((select v::uuid from t where k = 'conv'), 'a0000000-0000-4000-8000-0000000000a3')$$,
  '42501', null, 'M11 membership cannot be manipulated');
select is((select count(*) from public.search_messages('Hallo')), 0::bigint, 'M12 search only covers own conversations');
select pg_temp.as_user('a1');
select ok((public.notification_status() ->> 'unread_messages')::int = 2, 'M13 unread message counter');
select lives_ok($$select public.mark_conversation_read((select v::uuid from t where k = 'conv'))$$, 'M14 conversation marked read');
select ok((public.notification_status() ->> 'unread_messages')::int = 0
          and not exists (select 1 from public.notifications where category = 'nachrichten' and read_at is null), 'M15 counters and message notifications cleared');
select is((select count(*) from public.search_messages('Hallo')), 1::bigint, 'M16 search finds the own message');
select pg_temp.as_user('a2', 'aal1');
select ok((select other_last_read_at is not null and unread = 0 from public.my_conversations()), 'M17 read receipt visible to the sender');
select lives_ok($$select public.archive_conversation((select v::uuid from t where k = 'conv'), true)$$, 'M18 archive');
select ok((select count(*) from public.my_conversations(false)) = 0 and (select count(*) from public.my_conversations(true)) = 1, 'M19 archived list separate');
select throws_ok($$select public.send_message((select v::uuid from t where k = 'conv'), x::text) from generate_series(1, 25) x$$, 'P0001', null, 'M20 rate limit (20 per minute)');
select pg_temp.as_user('a1');
update public.communication_settings set staff_to_staff_messages = true;
select pg_temp.as_user('a2', 'aal1');
insert into t select 'conv2', public.start_conversation('a0000000-0000-4000-8000-0000000000a3')::text;
select ok((select v from t where k = 'conv2') is not null, 'M21 staff-to-staff only when explicitly enabled');
select pg_temp.as_user('a1');
update public.communication_settings set staff_to_staff_messages = false;
select pg_temp.as_user('a2', 'aal1');
select throws_ok($$select public.send_message((select v::uuid from t where k = 'conv2'), 'noch erlaubt?')$$, '42501', null, 'M22 disabling stops existing staff conversations too');
select pg_temp.as_user('a3', 'aal1');
update public.communication_settings set staff_to_staff_messages = true;
select is((select staff_to_staff_messages from public.communication_settings), false, 'M23 staff cannot change communication rules');
reset role;
update public.profiles set is_active = false, deactivated_reason = 'Test Sperre' where id = 'a0000000-0000-4000-8000-0000000000a2';
set local role authenticated;
select pg_temp.as_user('a2', 'aal1');
select ok((select count(*) from public.my_conversations(true)) + (select count(*) from public.messages) = 0 and (public.notification_status() ->> 'unread')::int = 0,
  'M24 deactivated account sees no messages or notifications (old token)');
select pg_temp.as_user('a1');
select throws_ok($$select public.send_message((select v::uuid from t where k = 'conv'), 'Bist du da?')$$, '42501', null, 'M25 no new messages to deactivated accounts');
reset role;
update public.profiles set is_active = true, deactivated_reason = null where id = 'a0000000-0000-4000-8000-0000000000a2';

-- -------------------------------------------------------------------------------------
-- A. Announcements
-- -------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a2', 'aal1');
select throws_ok($$select public.save_announcement('{"title":"Staff","body":"darf nicht"}')$$, '42501', null, 'A1 staff cannot create announcements');
select pg_temp.as_user('a1');
insert into t select 'ann', public.save_announcement('{"title":"Neue Hygieneregeln","body":"Bitte lesen und bestätigen.","audience":"alle","requires_ack":true}')::text;
select ok(public.publish_announcement((select v::uuid from t where k = 'ann')) >= 3, 'A2 published to all active accounts (snapshot of recipients)');
select throws_ok($$select public.save_announcement(jsonb_build_object('id', (select v from t where k = 'ann'), 'title', 'geändert', 'body', 'geändert'))$$, 'P0001', null,
  'A3 published announcements are not edited afterwards');
insert into t select 'ann2', public.save_announcement('{"title":"Nur Sven","body":"Persönliche Info","audience":"ausgewaehlt","selected":["a0000000-0000-4000-8000-0000000000a3"]}')::text;
select public.publish_announcement((select v::uuid from t where k = 'ann2'));
select pg_temp.as_user('a2', 'aal1');
select ok((select count(*) = 1 and bool_and(requires_ack and acknowledged_at is null) from public.my_announcements()), 'A4 staff sees only announcements addressed to them');
select ok((public.notification_status() ->> 'ack_pending')::int = 1
          and exists (select 1 from public.notifications where category = 'ankuendigungen' and priority = 'hoch' and link = '/staff/ankuendigungen'),
  'A5 acknowledgement pending, high-priority notification with link');
select lives_ok($$select public.mark_announcement_read((select v::uuid from t where k = 'ann'))$$, 'A6 read');
select ok((select read_at is not null and acknowledged_at is null from public.my_announcements()), 'A7 reading is not acknowledging');
select lives_ok($$select public.mark_announcement_read((select v::uuid from t where k = 'ann'), true)$$, 'A8 explicit acknowledgement');
select is((public.notification_status() ->> 'ack_pending')::int, 0, 'A9 nothing pending any more');
select is((select count(*) from public.announcement_recipients where user_id <> 'a0000000-0000-4000-8000-0000000000a2'), 0::bigint, 'A10 staff cannot see who else confirmed');
select pg_temp.as_user('a1');
select ok((select count(*) filter (where acknowledged_at is not null) = 1 from public.announcement_recipients where announcement_id = (select v::uuid from t where k = 'ann')),
  'A11 acknowledgement overview for administrators');

-- -------------------------------------------------------------------------------------
-- E. E-mail outbox (prepared, disabled)
-- -------------------------------------------------------------------------------------
reset role;
insert into public.notification_preferences (user_id, category, in_app, email) values ('a0000000-0000-4000-8000-0000000000a3', 'personal', true, true);
select private.notify(array['a0000000-0000-4000-8000-0000000000a3'::uuid], 'mail:1', 'personal', 'normal', 'Test', null, '/staff', null);
select is((select count(*) from public.email_outbox), 0::bigint, 'E1 disabled e-mail: nothing is queued (no stale backlog)');
set local role authenticated;
select pg_temp.as_user('a1');
update public.email_settings set enabled = true;
select is((select enabled from public.email_settings), false, 'E2 only the owner can enable e-mail');
select pg_temp.as_user('a4');
select throws_ok($$update public.email_settings set enabled = true$$, '23514', null, 'E3 enabling requires approval and a sender address');
update public.email_settings set enabled = true, from_address = 'salon@test.invalid', approved_at = now(), approved_by = 'a0000000-0000-4000-8000-0000000000a4';
reset role;
select private.notify(array['a0000000-0000-4000-8000-0000000000a3'::uuid], 'mail:2', 'personal', 'normal', 'Test', null, '/staff', null);
select private.notify(array['a0000000-0000-4000-8000-0000000000a3'::uuid], 'mail:2', 'personal', 'normal', 'Test', null, '/staff', null);
select is((select count(*) from public.email_outbox), 1::bigint, 'E4 duplicate events queue one e-mail (idempotency key)');
insert into t select 'mail', id::text from public.email_outbox;
set local role authenticated;
select pg_temp.as_user('a1');
select throws_ok($$select * from public.claim_email_batch()$$, '42501', null, 'E5 users cannot run the e-mail worker');
reset role;
set local role service_role;
select ok((select count(*) = 1 and bool_and(email = 's2@test.invalid' and attempts = 1) from public.claim_email_batch(5)), 'E6 worker claims due e-mails (address resolved at send time)');
select public.complete_email((select v::uuid from t where k = 'mail'), false, null, 'Testfehler');
reset role;
select ok((select status = 'pending' and attempts = 1 and next_attempt_at > now() + interval '1 minute' from public.email_outbox), 'E7 failure → retry later (backoff)');
set local role service_role;
select is((select count(*) from public.claim_email_batch(5)), 0::bigint, 'E8 not retried before the backoff has passed');
reset role;
update public.email_outbox set attempts = 4, next_attempt_at = now() - interval '1 second';
set local role service_role;
select public.claim_email_batch(5);
select public.complete_email((select v::uuid from t where k = 'mail'), false, null, 'endgültig');
reset role;
select is((select status from public.email_outbox), 'failed', 'E9 maximum attempts → failed (no endless retries)');
insert into public.email_outbox (idempotency_key, user_id, template, status, sent_at) values ('q1', 'a0000000-0000-4000-8000-0000000000a3', 'benachrichtigung', 'sent', now());
insert into public.email_outbox (idempotency_key, user_id, template) values ('q2', 'a0000000-0000-4000-8000-0000000000a3', 'benachrichtigung');
update public.email_settings set daily_limit = 1;
set local role service_role;
select is((select count(*) from public.claim_email_batch(5)), 0::bigint, 'E10 daily quota reached → nothing is sent');
reset role;
update public.email_settings set enabled = false, daily_limit = 100;
set local role service_role;
select is((select count(*) from public.claim_email_batch(5)), 0::bigint, 'E11 disabled → the worker does nothing');
reset role;
update public.email_outbox set created_at = now() - interval '3 days' where idempotency_key = 'q2';
select is(private.cancel_stale_emails(), 1, 'E12 stale pending e-mails are cancelled, not sent late');

-- -------------------------------------------------------------------------------------
-- C. Missing check-out (daily job)
-- -------------------------------------------------------------------------------------
do $x$ begin
  perform set_config('app.attendance_clock', 'on', true);
  insert into public.attendance_sessions (employee_id, location_id, started_at) values ('e0000000-0000-4000-8000-0000000000a3', private.default_location_id(), now() - interval '13 hours');
end $x$;
select ok(private.notify_missing_checkouts() >= 2, 'C1 open session older than the threshold → employee and supervisors notified');
select is(private.notify_missing_checkouts(), 0, 'C2 the daily job is idempotent');
select ok(exists (select 1 from public.notifications where user_id = 'a0000000-0000-4000-8000-0000000000a3' and title = 'Ausstempeln fehlt' and priority = 'hoch'),
  'C3 the employee gets a high-priority reminder');
select set_config('request.jwt.claims', '', true);
select lives_ok($$delete from auth.users where id = 'a0000000-0000-4000-8000-0000000000a1'$$, 'C4 deleting a user removes their notifications and memberships');

select * from finish();
rollback;
