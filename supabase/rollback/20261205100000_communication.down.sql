-- Rollback for 20261205100000_communication.sql (Step 10).
-- Removes notifications, preferences, messaging, announcements, e-mail outbox/settings, the
-- notification triggers on Steps 5–9 tables and the daily job. Messages and notifications
-- are lost (run only without real data; retention rules may apply).

select cron.unschedule('ph-communication-daily') where exists (select 1 from cron.job where jobname = 'ph-communication-daily');

drop trigger if exists notification_events_fanout on public.notification_events;
drop trigger if exists leave_requests_notify on public.leave_requests;
drop trigger if exists work_schedules_notify on public.work_schedules;
drop trigger if exists profiles_notify on public.profiles;
drop trigger if exists working_time_adjustments_notify on public.working_time_adjustments;
drop trigger if exists working_time_accounts_notify on public.working_time_accounts;
drop trigger if exists job_application_events_notify on public.job_application_events;
drop trigger if exists payroll_events_notify on public.payroll_events;

drop function if exists public.email_overview();
drop function if exists public.complete_email(uuid, boolean, text, text);
drop function if exists public.claim_email_batch(int);
drop function if exists public.mark_announcement_read(uuid, boolean);
drop function if exists public.my_announcements();
drop function if exists public.archive_announcement(uuid);
drop function if exists public.publish_announcement(uuid);
drop function if exists public.save_announcement(jsonb);
drop function if exists public.search_messages(text, int, int);
drop function if exists public.archive_conversation(uuid, boolean);
drop function if exists public.mark_conversation_read(uuid);
drop function if exists public.my_conversations(boolean, int, int);
drop function if exists public.send_message(uuid, text);
drop function if exists public.start_conversation(uuid);
drop function if exists public.messaging_contacts();
drop function if exists public.set_notification_preference(text, boolean, boolean);
drop function if exists public.mark_notifications_read(bigint[]);
drop function if exists public.my_notifications(int, bigint, text, boolean);
drop function if exists public.notification_status();

drop table if exists public.email_outbox;
drop table if exists public.email_settings;
drop table if exists public.announcement_recipients;
drop table if exists public.announcements;
drop table if exists public.messages;
drop table if exists public.conversation_members;
drop table if exists public.conversations;
drop table if exists public.communication_settings;
drop table if exists public.notification_preferences;
drop table if exists public.notifications;

drop function if exists private.daily_communication_jobs();
drop function if exists private.cancel_stale_emails();
drop function if exists private.notify_missing_checkouts();
drop function if exists private.notify_payroll_event();
drop function if exists private.notify_application_event();
drop function if exists private.notify_account_month();
drop function if exists private.notify_adjustment();
drop function if exists private.notify_account();
drop function if exists private.notify_schedule();
drop function if exists private.notify_leave();
drop function if exists private.fanout_notification_event();
drop function if exists private.notify(uuid[], text, text, text, text, text, text, text);
drop function if exists private.may_message(uuid, uuid);
drop function if exists private.is_conversation_member(uuid);
drop function if exists private.active_user();
drop function if exists private.user_of_employee(uuid);
drop function if exists private.users_with_permission(text, uuid);
drop function if exists private.user_has_permission(uuid, text);

-- pg_cron was enabled only for this job
drop extension if exists pg_cron;
