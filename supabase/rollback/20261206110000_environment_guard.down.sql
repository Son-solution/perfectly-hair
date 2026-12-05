-- Rollback for 20261206110000_environment_guard.sql (Step 12.1).
-- Removes the environment marker and the test-run authorisations. WARNING: afterwards every
-- guarded tool fails closed (environment cannot be identified) until the migration is applied
-- again and the marker is re-initialised. The production marker is protected against DELETE by
-- its trigger, so the triggers are dropped first (owner console only).

drop trigger if exists audit_test_run_authorizations on private.test_run_authorizations;
drop trigger if exists audit_environment on private.environment;
drop trigger if exists environment_no_truncate on private.environment;
drop trigger if exists environment_guard on private.environment;
drop function if exists private.revoke_test_run_authorizations();
drop function if exists private.authorize_test_run(text, int);
drop function if exists private.assert_test_run_allowed(text, boolean, text);
drop function if exists private.test_run_status(boolean);
drop function if exists private.guard_environment();
drop table if exists private.test_run_authorizations;
drop table if exists private.environment;
