# First super admin: bootstrap procedure

**Not executed yet.** Run once, at go-live, for the salon owner. Every later account is
created inside the app (Admin → Mitarbeiter → Einladen).

## Preconditions (Supabase dashboard)
1. Authentication → Sign In / Providers: **"Allow new users to sign up" = off** (done
   2026-12-04).
2. Authentication → Emails → SMTP: **custom SMTP (Resend) configured**. Supabase's built-in
   mailer only delivers to members of the Supabase organisation and is heavily rate limited.
3. Authentication → Emails → Templates. Set the link in **Invite user** and **Reset password**
   to:
   - Invite: `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite`
   - Reset: `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery`
   Texts in German (drafts in docs/PHASE_5B_ARCHITECTURE.md §18.6).
4. Authentication → URL Configuration:
   - Site URL = production domain (e.g. `https://www.perfectly-hair.de`);
   - Redirect URLs: the same domain + `http://localhost:3000` for development.
5. Authentication → Multi-Factor: TOTP enabled (enroll + verify).
6. The owner has an authenticator app on their phone.

## Steps (SQL editor as `postgres`, one transaction)
Replace the three placeholders. Nothing else.

```sql
begin;
with e as (
  insert into public.employees (first_name, last_name, email)
  values ('<VORNAME>', '<NACHNAME>', lower('<EMAIL>'))
  returning id
)
insert into public.account_invitations (email, role, employee_id, expires_at)
select lower('<EMAIL>'), 'super_admin', id, now() + interval '2 days' from e;
commit;
```

Then: Authentication → Users → **Invite user** → same e-mail. The database trigger links the
new auth user to the invitation and creates the `super_admin` profile.

## Owner's first sign-in
1. Click the link in the e-mail.
2. Set a password (min. 10 characters).
3. Scan the QR code with the authenticator app and confirm the code.
4. Optionally add a second device right away (backup).

## Verification (read-only)
```sql
select p.role, p.is_active, e.first_name, e.last_name
from public.profiles p join public.employees e on e.id = p.employee_id;          -- exactly 1 row: super_admin
select count(*) from auth.mfa_factors where status = 'verified';                  -- ≥ 1 after step 3
select action, occurred_at from audit.log order by id desc limit 5;              -- insert profiles / invitation
```

## Security notes
- A super admin can only ever be created this way (SQL console) or by another super admin
  with MFA.
- The last active super admin cannot be removed or deactivated through the app or the API.
- Break-glass (owner locked out, no second super admin):
  1. The Supabase organisation owner removes the MFA factor in the dashboard (Authentication →
     Users → user → MFA).
  2. Then, in the SQL editor:
     ```sql
     insert into audit.log (action, table_name, record_id, reason)
     values ('mfa_reset_break_glass', 'auth.users', '<user-id>', '<who, why, how identity was verified>');
     ```
- Recommendation: a second super admin (e.g. the salon manager) as soon as possible.
