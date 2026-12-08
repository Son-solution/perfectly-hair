# Backup, restore and development environment (zero additional cost)

> **Owner decision 2026-12-06 (final scope):** no second Supabase project, no local storage of client
> data, no dependency on the developer's PC, no additional services or costs. Independent backups and
> the restore rehearsal are therefore **deferred** and do **not** block the launch. Known limitation:
> on the Supabase Free plan there are no downloadable automatic backups and no point-in-time
> recovery — data lost through deletion, a platform incident or an account problem cannot be
> restored by the salon. The scripts in §8 stay in the repository, unused, for a later decision
> (e.g. a paid plan with backups, or an owner-run export on a salon device).

Status: 2026-12-06 (Step 12.7 tooling, §8). **Scripts ready, restore drill NOT yet performed.** Production
readiness is not claimed until the drill in §5 has been completed successfully.

## 1. Starting point
- Supabase **Free** plan: no downloadable automatic backups and no point-in-time recovery
  (both are features of paid plans). The project is paused after 7 days without activity.
- Everything must therefore be exported manually with free tools. The exports contain
  personal data (customers, employees, attendance, payroll preparation, password hashes) and
  are handled as confidential (§4).

## 2. What has to be backed up
| Part | Content | How (free) |
| --- | --- | --- |
| Schema | tables, functions, RLS policies, triggers, grants | source of truth = `supabase/migrations/*` in Git; additionally `supabase db dump --schema-only` to detect drift |
| Data | `public`, `private`, `audit` | `supabase db dump --data-only` (CLI, uses `pg_dump`; no Docker needed with `--db-url`/the masked wrapper) |
| Auth | `auth.users` (bcrypt password hashes), `auth.identities`, `auth.mfa_factors` (TOTP secrets) | data-only dump of the `auth` schema tables listed (exact CLI flags are verified during the drill). Without Auth data, every person must be invited again and set up the second factor again |
| Storage files | buckets `hr-documents`, `employee-photos`, `applications` (private), `website-media` (public) | not contained in database dumps (`storage.objects` holds metadata only). Download with the Supabase CLI storage commands or the dashboard using an authorised admin session — never with copies of the secret key on other devices |
| Configuration | Vercel/Supabase environment variable **names**, Auth settings (site URL, redirect URLs, MFA, disabled sign-up), SMTP settings once configured | written checklist (values stay in the password manager, never in the backup files) |

## 3. Schedule (proposal, owner decision)
- **Weekly** manual export (data + Auth + Storage) while the salon uses the system; additionally
  **before every migration** and before larger imports.
- Keep 3–4 generations; older ones are deleted (retention also applies to backups — deleted
  personal data disappears from the backups after the last generation has rotated out).
- The weekly export also counts as activity against the 7-day pause.

## 4. Protection of backup files
- Encrypt every export immediately, e.g. 7-Zip AES-256 (free) with a long password stored in
  the password manager; never unencrypted in e-mail, chat or cloud folders.
- Storage: two places, at least one offline (encrypted USB drive in the salon) — no paid
  backup service.
- Access only for the owner (super admin) and named administrators.

## 5. Restore drill (required before go-live)
Needs a temporary isolated Supabase Free project (deleted after the rehearsal) — **owner approval
required; not created yet.** Backup data is restored only there, never into a development project.
1. Create the temporary project (EU region), note its keys only locally.
2. Apply all migrations (`db push`) → schema identical (check with the schema snapshot query used
   in the Step-11 rollback rehearsal).
3. Import the data dump, then the Auth tables (order: auth → public/private/audit because of
   foreign keys), then upload the Storage files to the same bucket paths.
4. Verify: row counts per table equal the source; random sample of documents/photos opens; a
   restored test account can sign in with its password and second factor; RLS checks (staff
   sees only own data) pass; audit log immutable.
5. Record duration and problems in this file, then delete the temporary project.
6. Repeat the drill after every major schema change, at least twice a year.

## 6. Development environment (owner decision 2026-12-05)
- **No permanent second project.** The existing project remains the production database.
- A **free development project is created on demand** (when database development/testing is
  needed) from the migrations, filled only with synthetic fixtures, and deleted afterwards.
- The restore rehearsal (§5) uses a **temporary isolated free project**, created only with the
  owner's approval and deleted right after verification.
- Production protection: a database environment marker (`production`) makes every destructive
  test, clean-up script and migration trial refuse to run against production (REMAINING_WORK §8.1).
- Excluded: local Docker (owner decision), Supabase branching (paid).

## 7. Execution plan for the rehearsal (Step 12.7, prepared 2026-12-06 — nothing executed yet)

### 7.1 Tools (free) — superseded by §8 (tools verified, encryption built in)
- `supabase db dump` needs Docker (excluded) and `pg_dump`/`psql` are not installed. Proposal:
  the **official PostgreSQL 17 client binaries as a ZIP** (no installer, no Windows service), unpacked
  in a tools folder **outside** the repository; version 17 matches the server (Postgres 17).
  Needs the owner's approval for the download.
- Encryption: 7-Zip (AES-256, free) — already installed or downloaded with approval.
- Storage files: today 0 files in all buckets. Once files exist, they are exported with the Supabase
  CLI storage copy or the dashboard (decision at that time; never by giving the secret key to other
  devices).

### 7.2 What is backed up
| Part | Export |
| --- | --- |
| schema | `pg_dump --schema-only` of `public`, `private`, `audit` (plus the migrations in Git as source of truth) |
| data | `pg_dump --data-only` of `public`, `private`, `audit` — **excluding** the table data of `private.environment` and `private.test_run_authorizations` (the restore target gets its own marker) |
| Auth | `pg_dump --data-only` of `auth.users`, `auth.identities`, `auth.mfa_factors` (today 0 rows; after the first super admin exists this proves that password hashes and TOTP factors survive) |
| manifest | row counts per table + schema snapshot (`supabase/scripts/sql/schema-snapshot.sql`) of the source, written next to the dump |

### 7.3 Sequence and responsibilities
| # | Step | Who | Approval |
| --- | --- | --- | --- |
| 1 | Download + unpack PostgreSQL 17 client ZIP (outside the repo) | Claude | ✔ owner |
| 2 | Scripts in the repo: `backup-export.mjs` (read-only on production: checks the marker = production, writes dump + manifest into a folder outside the repo), `restore-verify.mjs` (works only on a database whose marker is `restore`; imports, then compares counts + schema snapshot with the manifest) — committed after review | Claude | ✔ owner (code change) |
| 3 | Backup export of production (read-only) + encryption with a password only the owner knows; the owner keeps the encrypted archive in the agreed place | Claude runs the export; **owner** enters the encryption password | ✔ owner |
| 4 | Create ONE temporary Supabase **Free** project (EU region), copy its URL/keys/DB URL into a git-ignored `.env.restore.local` on this PC — never into chat | **Owner** | ✔ owner |
| 5 | Apply all migrations, write marker `restore` with the temporary project id, import data + Auth, run `restore-verify.mjs` (counts, schema snapshot, sign-in test once an account exists), record duration and result here | Claude | ✔ owner |
| 6 | Delete the temporary project | **Owner** | – |
| 7 | Delete `.env.restore.local` and every decrypted dump copy on this PC; keep only the encrypted archive | Claude + owner | – |

Recommendation: run the rehearsal **after the first super admin exists (12.10) and before real
customer data**, so that the Auth part (password hash + TOTP factor) is really tested, and repeat it
after the first weeks of real use. Production readiness stays blocked until §7.3 #5 is recorded as
successful.

## 8. Implementation (2026-12-06) — tooling ready, nothing exported or restored yet

### 8.1 Tools on this PC (verified 2026-12-06)
- PostgreSQL **17.12** client binaries, official EDB ZIP `postgresql-17.12-3-windows-x64-binaries.zip`,
  unpacked to `%USERPROFILE%\tools\pg17\pgsql` (outside the repository; override with `PH_PG_BIN`).
  ZIP SHA-256 matches the published checksum; `pg_dump.exe`, `psql.exe`, `pg_restore.exe`, `libpq.dll`
  carry a **valid Authenticode signature of EnterpriseDB Corporation**; `bin/` is complete (68/68 files,
  byte-identical to the ZIP). The unpacking stopped inside `pgAdmin 4`; pgAdmin, StackBuilder and
  `share/` are not needed by the client tools and were left as they are.
- Runtime dependencies are checked by the scripts on every run (PE import table, transitively):
  7 bundled DLLs (libpq, libssl/libcrypto 3, libintl, libiconv, liblz4, libzstd) + Windows system DLLs
  incl. the VC++ runtime `vcruntime140.dll` (present). Server version = 17.12 (match).
- Encryption: **built into the scripts** (Node.js crypto, no extra software): scrypt (N=2^17, r=8, p=1)
  + AES-256-GCM in 1 MiB authenticated records; wrong password, altered, reordered, truncated or
  extended files are refused. 7-Zip is therefore not required.

### 8.2 Scripts
| Script | Purpose | Writes to |
| --- | --- | --- |
| `supabase/scripts/backup-export.mjs` | read-only export of production (default) or of the temporary project (`--source=restore`); `--check` = preflight only | a new folder below `PH_BACKUP_DIR` (default `%USERPROFILE%\PerfectlyHair-Backups`, refused inside the repo) |
| `supabase/scripts/restore-verify.mjs` | `check`, `init-marker`, `seed`, `wipe`, `import`, `verify` on the **temporary** project only | the temporary project; verification report into the backup folder |
| `supabase/scripts/lib/backup-crypto.mjs`, `backup-common.mjs`, `pg-tools.mjs` | encryption, guards, TOTP, tool checks | – |
Unit tests: `node --test supabase/scripts/lib/backup-crypto.test.mjs supabase/scripts/lib/backup-common.test.mjs`.

Backup folder content (only encrypted files + a manifest without personal data):
`manifest.json` (row counts per table, checksums, migrations, tool versions), `schema.sql.enc`,
`data.sql.enc` (public, private, audit + `auth.users`, `auth.identities`, `auth.mfa_factors`; without
`private.environment` and `private.test_run_authorizations`), `schema-snapshot.json.enc`,
`storage-index.json.enc`, `storage/NNNNNN.enc`, `LIESMICH.txt`. Plaintext never touches the disk; after
writing, every file is decrypted once in memory and compared with its checksum.

Password handling: asked twice on the terminal without echo (never an argument, never printed,
never stored); `PH_BACKUP_PASSWORD_FILE` exists only for automation. The owner keeps it in the
password manager. Losing it makes the backup unusable.

### 8.3 Production protection
- Export: read-only (`begin transaction read only`, `pg_dump`); requires the typed project id
  (`PH_CONFIRM_TARGET`) and the marker of the expected source.
- Every writing restore step requires all of: marker `restore` with the same project id, typed project
  id, project id ≠ `SUPABASE_PRODUCTION_PROJECT_REF`, no production variables loaded (only
  `--env-file=.env.restore.local` with `RESTORE_*` names), not on Vercel — and every writing SQL
  transaction re-checks the marker **inside the database** (`RESTORE_GUARD`). Verified 2026-12-06: with
  production values the script refuses at each layer (read-only `check` command).
- Import runs in one explicit transaction; `COMMIT` is sent only after the whole file decrypted,
  authenticated and matched the manifest checksum — otherwise nothing is kept.

### 8.4 Rehearsal procedure (needs the owner's approval of ONE temporary Free project)
Free plan allows two active projects (production + this one). Data restored there is deleted with
the project.

`.env.restore.local` (git-ignored via `.env.*`, created by the owner on this PC, never in chat):
`RESTORE_SUPABASE_URL`, `RESTORE_PUBLISHABLE_KEY`, `RESTORE_SECRET_KEY`, `RESTORE_DB_URL` (session pooler,
port 5432), `SUPABASE_PRODUCTION_PROJECT_REF`. Every command: `PH_CONFIRM_TARGET=<temp id> node
--env-file=.env.restore.local supabase/scripts/restore-verify.mjs <command>`.

**Part A — synthetic round trip (proves Auth password hash + TOTP + Storage):**
1. Owner creates the temporary project (EU region). Apply all migrations to it (`supabase db push`
   with its DB URL), then `init-marker`.
2. `seed` — 3 fictional employees, 2 fictional customers, a temporary test `super_admin`
   (`restore-probe-…@example.com`, random password) **with a verified TOTP factor**, one synthetic PDF in
   `hr-documents`. Credentials are stored only encrypted (`rehearsal-credentials-*.json.enc`).
3. `backup-export.mjs --source=restore` (with `RESTORE_*` variables) → encrypted backup.
4. `wipe --yes-wipe=<temp id>` → all data, Auth users and files gone; marker stays.
5. `import --backup=<folder>` → `verify --backup=<folder> --credentials=<file.enc>`: counts, migrations,
   schema, RLS, audit immutability, marker, Storage checksums, **sign-in with the restored password
   hash, TOTP challenge with the restored factor (AAL2)**, role `super_admin`, anonymous access blocked.
   TOTP codes use the server's HTTPS time, not the VPN-skewed PC clock.

**Part B — production backup (proves the real export restores):**
6. `backup-export.mjs` against production (read-only; owner enters the backup password).
7. On the temporary project: `wipe` → `import --backup=<production backup>` → `verify --backup=<…>`.
   (No credentials until the first super admin exists; repeat Part B after 12.10 to cover real Auth.)
8. `wipe`, owner deletes the temporary project, delete `.env.restore.local`; keep only the encrypted
   backup folders (copy to the USB drive + second place). Record date, duration and result in §5.

### 8.5 What cannot be exported/restored automatically
| Item | Why | Recovery |
| --- | --- | --- |
| Supabase Auth configuration (SMTP/Resend, German templates, Site/redirect URLs, MFA, sign-up off, password policy) | project settings, not database data | re-enter from the checklist (docs/LAUNCH_CHECKLIST.md §C, §G) |
| API keys, JWT secret, DB password | belong to each project | new project = new keys → update `.env.local` / Vercel; every user signs in again |
| Sessions / refresh tokens | deliberately not exported | users sign in again |
| TOTP factors **if** the platform encrypts factor secrets with a project-specific key | unknown until Part A shows it | Part A verifies it; if it fails, users re-enrol MFA after a restore (password still works) — then documented here |
| Vercel env vars, Cloudflare Turnstile, Resend, DNS | external services | values in the owner's password manager; names in docs/LAUNCH_CHECKLIST.md §G |
| pg_cron job, buckets, policies | created by the migrations | `db push` recreates them |
| Supabase platform objects (extensions, event triggers, roles) | managed by Supabase | reported as information by `verify` |
| Possible `session_replication_role` / `truncate` restrictions on a new platform version | used by `wipe`/`import` to bypass append-only triggers during restore | Part A shows it; fallback documented after the rehearsal |

## 9. Local encrypted backup + local restore test (owner request 2026-12-08)

No second Supabase project is needed for the routine check:
1. **Backup** (read-only on production, password asked twice, nothing unencrypted on disk):
   `$env:PH_CONFIRM_TARGET="<project id>"; node --env-file=.env.local supabase/scripts/backup-export.mjs`
   → `%USERPROFILE%\PerfectlyHair-Backups\ph-backup-<time>-production\` (copy the whole folder to the
   USB drive + a second place; the password stays in the password manager).
2. **Local restore test** (production untouched): `node supabase/scripts/restore-verify-local.mjs "<backup folder>"`
   starts a throw-away PostgreSQL 17 on `localhost:54329` (EDB binaries, `share/` completed from the
   same verified ZIP), recreates the Supabase platform roles/schemas
   (`supabase/scripts/sql/supabase-platform-auth-storage.sql`, structure only), restores schema +
   data + Auth, compares every table's row count with the manifest, checks super admin, MFA factor
   rows, RLS and audit immutability, then stops the server and deletes the decrypted copy.
   Verified 2026-12-08 with a throw-away backup: **11/11 passed** (86 tables, 6603 rows, 338 s).
3. Not testable locally (needs a Supabase project): sign-in through the Auth API with the restored
   password hash/TOTP, Storage API, pg_cron. A full restore into a new Supabase project uses
   `restore-verify.mjs` (§8.4) only if the owner ever approves a temporary project.
