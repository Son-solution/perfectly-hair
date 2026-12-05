# Environments, production protection and temporary development projects

Status: 2026-12-05 (Step 12.1). Owner decision: the existing Supabase project is the
**production** database. There is **no permanent second project**. A free development project is
created only when database development or testing needs it, and deleted afterwards.

## 1. Environment identification
Every database carries exactly one marker row in `private.environment`:

| Field | Meaning |
| --- | --- |
| `environment` | `development`, `production` or `restore` (backup rehearsal target) |
| `project_ref` | the Supabase project id this database belongs to (never stored in the repository) |
| `pre_launch` | production only: `true` while the production database is still empty and not live |

Protection:
- not reachable by any API role (`anon`, `authenticated`, `service_role`): no grants, RLS without policies;
- changes only in the owner's SQL console with `select set_config('ph.environment_change', 'confirmed', true);`;
- production is one-way: it can never become `development`, its project id is immutable, its marker cannot be deleted, and `pre_launch` can never be reopened once it is `false`;
- every change is written to the immutable audit log.

The marker is written once with `supabase/scripts/environment-init.mjs`.

## 2. Production guard for destructive tools
| Tool | Script |
| --- | --- |
| pgTAP suites | `supabase/scripts/run-pgtap.mjs` |
| migration trials / rollback rehearsals | `supabase/scripts/trial-migration.mjs` |
| end-to-end test | `supabase/scripts/e2e-auth.mjs` |
| clean-up of test data | `supabase/scripts/cleanup-test-data.mjs` |
| synthetic seed data | `supabase/scripts/seed-synthetic.mjs` |

Each tool runs only if **all** of these agree; otherwise it stops (fail closed):
1. project id in `NEXT_PUBLIC_SUPABASE_URL` = project id in `SUPABASE_DB_URL` = project id in the marker = `PH_CONFIRM_TARGET` (typed by the operator);
2. the database's own verdict `private.test_run_status()` is `allowed:…`;
3. not running on Vercel.

The database verdict:

| Marker | Verdict |
| --- | --- |
| missing / unreadable | refused (`unidentified`) |
| `development` | allowed (seeds only here) |
| `restore` | refused for every destructive tool (read-only verification only) |
| `production`, live (`pre_launch = false`) | always refused |
| `production`, `pre_launch`, **no** active authorisation | refused |
| `production`, `pre_launch`, authorisation, but data present | refused for tests (clean-up may still remove its own test rows) |
| `production`, `pre_launch`, active authorisation, empty | allowed (final pre-production runs only) |

Defence in depth: the generated SQL of every pgTAP/trial run and the clean-up SQL start with
`private.assert_test_run_allowed(…)`, so running a file directly with the CLI is refused by the
database as well.

Authorisation of the final pre-production test run (only with the owner's written approval;
≤ 240 minutes, audited):
```
PH_CONFIRM_TARGET=<project id> node --env-file=.env.local supabase/scripts/authorize-test-run.mjs --owner-approved --reason="…" --minutes=120
PH_CONFIRM_TARGET=<project id> node --env-file=.env.local supabase/scripts/authorize-test-run.mjs --revoke
```
The owner can do the same in the Supabase SQL editor:
`select private.authorize_test_run('reason', 120);` / `select private.revoke_test_run_authorizations();`.

## 3. Deployments never reach production data by accident
`src/lib/supabase/access.ts` (used by every Supabase accessor):

| Deployment | Supabase access |
| --- | --- |
| Vercel **Production** | yes |
| Vercel **Preview/Development** | only if `SUPABASE_PREVIEW_PROJECT_REF` = project of `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_PRODUCTION_PROJECT_REF` is set and different; otherwise **none**, even if production variables were copied into the preview scope |
| client demo (`DEMO_ENVIRONMENT=client-demo`) | never |
| local machine | yes (destructive tools are guarded by §2) |

Additionally: production variables must be configured in Vercel for the **Production** scope only
(launch checklist).

## 4. Creating a temporary development project (on demand)
Cost: 0 € (Supabase Free; at most two active Free projects per account).
1. **Owner:** create a new Supabase project (Free, EU region). Note URL, publishable key, secret key and database URL in a password manager.
2. Create `.env.development.local` (git-ignored, never committed) with `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_DB_URL` of the **new** project.
3. Apply all migrations: `supabase db push --remote=<dev db url> --yes` (through the masked wrapper; the URL is never printed). Reference data (settings, catalogue, holidays, permissions) comes from the migrations.
4. Write the marker: `PH_CONFIRM_TARGET=<dev id> node --env-file=.env.development.local supabase/scripts/environment-init.mjs --environment=development`.
5. Optional synthetic data: `PH_CONFIRM_TARGET=<dev id> node --env-file=.env.development.local supabase/scripts/seed-synthetic.mjs` (fictional names, reserved example domains).
6. Verify: `run-pgtap.mjs supabase/tests/*.test.sql` → all suites green; the schema matches the migrations (trial with `--rollback` for the newest migration).
7. Develop and test there (pgTAP, trials, E2E). **Never** copy production data into it.
8. Apply reviewed migrations to production only after approval (dry run first).
9. **Owner:** delete the development project when done; delete `.env.development.local`.

## 5. Temporary restore rehearsal environment
See docs/BACKUP_RESTORE.md §5. Isolation rules:
- separate temporary Free project (owner approval), marker `restore` (all destructive tools refuse);
- the production marker row is **not** restored (`private.environment` is excluded from the data import); the rehearsal project gets its own `restore` marker with its own project id;
- no app deployment points to it; its keys exist only in the operator's local, git-ignored env file for the duration of the rehearsal;
- after verification: delete the project, delete the local env file and every decrypted dump copy; record the result in docs/BACKUP_RESTORE.md.
