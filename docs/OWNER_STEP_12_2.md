# Step 12.2 — Owner decisions and inputs (no configuration yet)

Status: 2026-12-06. Step 12.2 only collects decisions and non-secret information. Nothing is
configured, created or activated in this step. All services named here have free plans; no paid
plan, trial or automatic billing is needed (please check the current free limits on the
providers' pricing pages when you decide — they can change).

**Never send passwords, API keys, secret keys or database URLs in chat or e-mail.** Keys are
entered later directly in the provider dashboards (Supabase, Vercel) or kept in your password
manager. Below, "send" always means non-secret information only.

## 1. Domain and DNS
| # | Decision / information | Why |
| --- | --- | --- |
| 1.1 | Which domain will the website use (e.g. `perfectly-hair-….de`)? Does it already exist? | site URL, sign-in links, e-mail sender, Turnstile |
| 1.2 | Where is the domain registered (registrar) and who can change its DNS records? | Resend needs SPF/DKIM records; Vercel needs a DNS record for the domain |
| 1.3 | Is e-mail already running on this domain (mailbox provider)? Which one? | the new sender records must not disturb existing e-mail |
Send: 1.1–1.3 (names only). Do not send registrar passwords.

## 2. E-mail sending (Supabase Auth invitations and password reset)
| # | Decision / information | Why |
| --- | --- | --- |
| 2.1 | Sender address, e.g. `termine@<domain>` or `no-reply@<domain>`, and a reply-to address that a person reads | invitations, password reset |
| 2.2 | Approval to use **Resend (free plan)** as SMTP for Supabase Auth | without SMTP no invitation can be delivered (first super admin, staff accounts) |
| 2.3 | Who creates and owns the Resend account (should be the salon / owner)? | account ownership |
| 2.4 | Salon notification e-mails (new request, new application) later on: yes / not yet | the e-mail outbox stays disabled until you approve it separately |
Send: 2.1, the yes/no for 2.2 and 2.4, and the name of the account owner (2.3).

## 3. Spam protection for the public forms (Cloudflare Turnstile, free)
| # | Decision / information | Why |
| --- | --- | --- |
| 3.1 | Approval to use Cloudflare Turnstile on the request and application forms | the forms stay disabled until Turnstile is configured |
| 3.2 | Who creates and owns the Cloudflare account? | account ownership |
Send: 3.1 yes/no and 3.2.

## 4. Backup and restore rehearsal (mandatory before launch)
| # | Decision / information | Why |
| --- | --- | --- |
| 4.1 | Approval for ONE temporary, isolated **Supabase Free** project used only for the restore rehearsal and deleted right afterwards (docs/BACKUP_RESTORE.md §5, docs/DEV_ENVIRONMENT.md §5) | go-live is blocked until the rehearsal succeeded |
| 4.2 | Where will encrypted backups be kept (e.g. encrypted USB drive in the salon) and who keeps the encryption password? | §4 of the backup strategy |
| 4.3 | Backup rhythm: weekly (recommended) — who does it? | also prevents the 7-day pause of the free plan |
Send: 4.1 yes/no, 4.2 (place + person, not the password), 4.3.

## 5. First super admin and legal review
| # | Decision / information | Why |
| --- | --- | --- |
| 5.1 | E-mail address of the owner for the first super-admin account (personal, not shared) | bootstrap (Step 12.10) |
| 5.2 | Authenticator app on the owner's phone (e.g. Google Authenticator, Microsoft Authenticator, 2FAS – free) available? | second factor is mandatory for admins |
| 5.3 | Who reviews Datenschutz and Impressum (lawyer, data-protection service, chamber)? Expected date? | forms and legal pages are published only after the review |
| 5.4 | Impressum data: owner name, business e-mail, VAT id or Kleinunternehmer status, chamber, registration number | entered later in Einstellungen → Salon |
Send: 5.1–5.4 (5.4 may also be entered later in the dashboard).

## 6. What happens after your answers
1. I prepare the exact settings (Supabase Auth URLs, German e-mail templates, Resend/Turnstile values, Vercel variable list) as a checklist — still without changing anything.
2. Step 12.3/12.4: you (or I, with your explicit approval for each action) enter them in the dashboards of Supabase, Resend and Cloudflare.
3. Step 12.6: final pre-production test run (your approval), including the mandatory cache-invalidation check with a correct clock; then key rotation and closing the pre-launch phase.
