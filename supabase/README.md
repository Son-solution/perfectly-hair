# supabase/ — database migrations, tests, rollbacks

Architecture: `docs/PHASE_5B_ARCHITECTURE.md`. Nothing in this folder runs automatically.

| Folder | Content |
| --- | --- |
| `migrations/` | Ordered SQL migrations (`<timestamp>_<name>.sql`). Applied by the Supabase CLI |
| `tests/` | pgTAP security tests. Every migration has one. They run only against the **local** stack |
| `rollback/` | Manual down scripts. Never applied automatically |
| `config.toml` | Created by `npx supabase init` when Step 1 is executed (see "Local config") |

## Production protection (Step 12.1) — read first
This project is the **production** database (marker `production`, `pre_launch` until go-live).
Destructive tools run only through the guarded scripts and only with an explicit, time-limited
owner authorisation while the database is still empty; after launch never. Details and the
procedure for temporary development projects: `docs/DEV_ENVIRONMENT.md`.

| Task | Command (always with `PH_CONFIRM_TARGET=<project id>`, `SUPABASE_CLI_BIN`, `--env-file`) |
| --- | --- |
| security tests | `node supabase/scripts/run-pgtap.mjs supabase/tests/*.test.sql` |
| migration trial / rollback rehearsal | `node supabase/scripts/trial-migration.mjs <migration> [test …]` / `… <migration> --rollback=<down.sql>` |
| end-to-end | as below, the test stops at its guard unless the target is released |
| clean-up after an interrupted E2E | `node supabase/scripts/cleanup-test-data.mjs` |
| synthetic data (development only) | `node supabase/scripts/seed-synthetic.mjs` |
| marker (once per database) | `node supabase/scripts/environment-init.mjs --environment=…` |
| owner-approved authorisation | `node supabase/scripts/authorize-test-run.mjs --owner-approved --reason="…" --minutes=…` / `--revoke` |
| unit tests of the guards | `node --test supabase/scripts/lib/target-guard.test.mjs src/lib/supabase/access.test.mjs` |

## Earlier phase: hosted project, no Docker (decision 2026-12-04)

During initial development the existing hosted project is used directly, as long as it holds
**no real data**. `supabase test db` and `supabase db dump` need Docker and are therefore not
used. Instead:

| Task | Command (the DB URL comes from `SUPABASE_DB_URL` in `.env.local`, never typed or printed) |
| --- | --- |
| dry run / apply | `supabase db push --remote=<url> --dry-run` / `--yes` |
| read-only checks | `supabase db query --remote=<url> --read-only -f <file.sql>` |
| security tests | `node supabase/scripts/build-remote-test.mjs supabase/tests/<x>.test.sql <out.sql>` then `supabase db query --remote=<url> --yes -f <out.sql>` |
| schema snapshot | catalog snapshot via `db query --read-only` (see `snapshots/`) |
| migration trial | wrap the migration in `begin; … rollback;`, build it with `build-remote-test.mjs`, run it with `db query --yes` → executes everything, rolls back |
| catalogue check | `db query --read-only -o json -f supabase/scripts/verify-catalogue.sql > db.json` then `node supabase/scripts/verify-catalogue.mjs db.json` |
| auth end-to-end | `DASHBOARD_PREVIEW=local npm run build`, then `E2E_TEST_CLOCK=1 SUPABASE_CLI_BIN=<supabase.exe> node --env-file=.env.local --import ./supabase/scripts/test-clock.mjs supabase/scripts/e2e-auth.mjs`. It creates temporary `e2e-…@example.com` accounts, always cleans up, and runs only while the database has no users. Afterwards run a normal `npm run build` again |

The test clock (`scripts/test-clock.mjs`) corrects the time **only inside the test processes**,
because the dev PC's Windows clock is VPN-controlled. See docs/PHASE_5B_ARCHITECTURE.md §18.7.

Every new test suite contains the **cumulative** grant allow-list (anon tables, authenticated
table privileges). Older suites keep their checks scoped to their own tables.

`build-remote-test.mjs` wraps the unchanged test file into one `DO` block that **always ends
with an exception**, so Postgres rolls back every fixture and change. The test file also refuses
to run when any auth user exists. **As soon as real accounts exist, the tests must move to a
separate dev/staging database** (see `docs/PHASE_5B_ARCHITECTURE.md` §12 and §15).

## Environments (decision D2)

| Environment | Where | Data | Who applies migrations |
| --- | --- | --- | --- |
| **local** | Supabase CLI + Docker on the developer machine | fictional fixtures only, from tests or `seed.sql` | `npx supabase db reset` (any time) |
| **staging** (future) | separate hosted Supabase project, EU region | synthetic data only | `npx supabase db push` after the tests pass locally |
| **production** | existing hosted project (EU, Ireland) | real salon data only, **never test data** | `npx supabase db push` **only after written approval** of that step |

Rules:

1. **The CLI is never left linked to production.** Link, push and unlink in one session. Never
   run `db reset` against a linked remote project.
2. `seed.sql` is applied **only** to the local stack (the CLI never seeds remote projects on
   push). Real configuration, such as permissions and the salon location, lives in migrations.
3. `.env.local` points to the **local** stack during development. Production keys live only in
   Vercel (Production environment) and the salon's password manager.
4. Every migration ships with a test file and a rollback file. CI rule: `supabase test db` must be
   green before any push.
5. Before every production push: confirm a fresh backup exists (`docs/PHASE_5B_ARCHITECTURE.md`
   §13).

## Prerequisites (not yet installed on this machine)

- Docker Desktop (Windows, WSL 2 backend)
- Supabase CLI via `npx supabase …` (no global install needed)

## Running Step 1 locally (after approval)

```bash
npx supabase init            # creates config.toml only; existing migrations are kept
npx supabase start           # local Postgres, Auth, Studio (http://127.0.0.1:54323)
npx supabase db reset        # applies all migrations to the local database
npx supabase test db         # runs supabase/tests/*.test.sql (pgTAP)
npx supabase db lint         # static checks
```

## Local config (`config.toml`) settings to set after `init`

```toml
[auth]
enable_signup = false              # invitation-only accounts (D1/D6)
minimum_password_length = 10

[auth.email]
enable_signup = false

[auth.mfa]
max_enrolled_factors = 10
[auth.mfa.totp]
enroll_enabled = true              # TOTP required for admins (D6)
verify_enabled = true
```

The same settings must be applied in the production dashboard (Authentication → Sign In / MFA)
before the first real account is invited.
