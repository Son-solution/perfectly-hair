# Backup, restore and development environment (zero additional cost)

Status: 2026-12-05 (Step 11). **Strategy prepared, restore drill NOT yet performed.** Production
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

### 7.1 Tools (free)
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
