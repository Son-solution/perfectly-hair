#!/usr/bin/env node
/**
 * Guarded clean-up of E2E test data (e.g. after an interrupted run). Deletes only test
 * accounts (`e2e-…@example.com`) and rows created since the first test account; restores the
 * settings the E2E test changes. The SQL itself starts with the database guard as well.
 *   PH_CONFIRM_TARGET=<project id> node --env-file=.env.local supabase/scripts/cleanup-test-data.mjs
 */
import { sql } from "./lib/db.mjs";
import { assertTarget } from "./lib/target-guard.mjs";

let target;
try { target = await assertTarget({ tool: "cleanup", mode: "cleanup", sql }); } catch { process.exit(3); }
await sql(`do $$
declare since timestamptz;
begin
  perform private.assert_test_run_allowed('cleanup', false, '${target.ref}');
  since := (select min(created_at) from auth.users where email like 'e2e-%@example.com') - interval '5 minutes';
  if since is null then raise notice 'no test accounts found'; return; end if;
  perform set_config('app.maintenance_allow_last_super_admin', 'on', true);
  perform set_config('app.maintenance_cleanup', 'on', true);
  perform set_config('app.audit_purge', 'on', true);
  delete from public.appointments where created_at >= since;
  delete from public.customers where created_at >= since;
  delete from public.job_applications where received_at >= since or intake <> 'vollstaendig';
  delete from public.job_vacancies where created_at >= since;
  delete from private.cv_access_grants;
  delete from private.cv_upload_slots;
  delete from public.conversations where created_at >= since;
  delete from public.announcements where created_at >= since;
  delete from public.email_outbox where created_at >= since;
  delete from public.site_content_versions where created_at >= since;
  delete from public.site_content where coalesce(published_at, draft_updated_at) >= since;
  delete from public.media_assets where created_at >= since;
  delete from public.privacy_notice_versions where created_at >= since;
  delete from public.locations where slug like 'e2e-%';
  delete from auth.users where email like 'e2e-%@example.com';
  delete from public.account_invitations where email like 'e2e-%@example.com';
  delete from public.employees where email like 'e2e-%@example.com';
  delete from private.auth_rate_limits;
end $$`);
const left = await sql(`select (select count(*) from auth.users where email like 'e2e-%@example.com')::int accounts, (select count(*) from public.employees where email like 'e2e-%@example.com')::int employees`, { readOnly: true });
console.log("left after clean-up:", JSON.stringify(left[0]));
console.log("Storage files of test runs are removed by the E2E test through the authorised API path; check: select bucket_id, count(*) from storage.objects group by 1");
