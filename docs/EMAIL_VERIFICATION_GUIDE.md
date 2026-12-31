# Email Verification & Custom Branded Auth Emails Guide

This guide covers configuring **Resend Custom SMTP** with **SPF, DKIM, and DMARC** on Cloudflare DNS, syncing ResumeBuildr's branded HTML email templates to **Supabase Auth** (dev and production), and verifying inbox deliverability.

---

## Why Custom SMTP Is Required

Supabase's built-in email server sends from a shared Supabase domain, is limited to a few emails per hour, and routinely lands in Gmail/Outlook spam folders. Using a dedicated sending subdomain (`mail.resumebuildr.org`) authenticated via SPF, DKIM, and DMARC ensures transactional verification and password-reset emails land in the inbox reliably.

---

## Step 1: Verify `mail.resumebuildr.org` in Resend + Cloudflare DNS

1. Sign in to [Resend](https://resend.com) and go to **Domains → Add Domain**.
2. Enter a dedicated sending subdomain: `mail.resumebuildr.org` (recommended region: `ap-northeast-1` or `us-east-1`; keeping auth mail on a subdomain protects the root domain `resumebuildr.org`).
3. Add the DNS records Resend displays to **Cloudflare DNS** for `resumebuildr.org` (**Proxy status: DNS only / grey cloud** for all mail records):
   - **DKIM (`TXT`)**: `resend._domainkey.mail` → value provided by Resend
   - **SPF (`MX`)**: `send.mail` → `feedback-smtp.<region>.amazonses.com` (priority `10`)
   - **SPF (`TXT`)**: `send.mail` → `v=spf1 include:amazonses.com ~all`
4. Add **DMARC** records in Cloudflare DNS (DNS only):
   - Subdomain DMARC (`TXT`): `_dmarc.mail` → `v=DMARC1; p=none; adkim=r; aspf=r;`
   - Root domain DMARC (`TXT`, if not already present): `_dmarc` → `v=DMARC1; p=none;`
   - *(After 2–4 weeks of clean delivery, tighten `p=none` to `p=quarantine`.)*
5. Click **Verify DNS Records** in Resend and wait until status shows **Verified**.
6. **CRITICAL — Disable Email Tracking in Resend:**
   - Open `mail.resumebuildr.org` settings in Resend and ensure **Click Tracking = OFF** and **Open Tracking = OFF**.
   - Click tracking rewrites authentication URLs and breaks Supabase verification links, and tracking pixels hurt transactional spam scores.

---

## Step 2: Create a Resend SMTP API Key

1. In Resend, go to **API Keys → Create API Key**.
2. Name: `ResumeBuildr Supabase Auth (Dev & Prod)` (or create separate keys per environment).
3. Permission: **Sending access**, scoped strictly to `mail.resumebuildr.org`.
4. Copy the generated `re_...` key (keep it only in Supabase Custom SMTP settings — never commit it to Git or `system_settings`).

---

## Step 3: Configure Custom SMTP in Supabase (Dev First, Then Prod)

In the Supabase Dashboard, open **Authentication → SMTP Settings** (under Project Settings / Authentication → Notifications) and toggle **Enable Custom SMTP** ON:

| Field | Value |
| --- | --- |
| **Sender email** | `noreply@mail.resumebuildr.org` |
| **Sender name** | `ResumeBuildr` |
| **Host** | `smtp.resend.com` |
| **Port number** | `465` (SSL/TLS) or `587` (STARTTLS) |
| **Username** | `resend` |
| **Password** | `<your Resend re_... API key>` |
| **Minimum interval per user** | `60` seconds (matches the frontend resend cooldown) |

Save changes. Enabling Custom SMTP automatically removes Supabase's built-in 2-emails/hour restriction.

---

## Step 4: Configure Auth Providers & URLs in Supabase

Open **Authentication → Providers → Email**:
- Ensure **Enable Email provider** is ON.
- Ensure **Confirm email** is ON.
- Keep **Secure email change** ON.

Open **Authentication → URL Configuration**:

- **Dev Supabase:**
  - **Site URL:** `https://dev.resumebuildr.org`
  - **Redirect URLs:**
    - `https://dev.resumebuildr.org/**`
    - `http://localhost:3000/**`
- **Prod Supabase:**
  - **Site URL:** `https://resumebuildr.org`
  - **Redirect URLs:**
    - `https://resumebuildr.org/**`
    - `https://www.resumebuildr.org/**`

---

## Step 5: Sync ResumeBuildr Branded Email Templates

Our version-controlled templates live in `resumeBuilderBackend/email-templates/`:

- `confirm-signup.html` — Subject: `Confirm your ResumeBuildr email`
- `reset-password.html` — Subject: `Reset your ResumeBuildr password`
- `change-email.html` — Subject: `Confirm your new ResumeBuildr email`

All templates use **scanner-safe links** (`{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=...` and `{{ .SiteURL }}/reset-password?token_hash={{ .TokenHash }}&type=recovery`) so corporate email security scanners (Microsoft Safe Links, Outlook, Gmail link scanners) cannot prefetch and burn the one-time token before the user clicks.

### Option A: Sync via CLI (Recommended — keeps Dev & Prod identical)

1. Generate a scoped Personal Access Token at [Supabase Account Tokens](https://supabase.com/dashboard/account/tokens) with **both** permissions enabled:
   - **Auth config** → **Read and write**
   - **Project settings** → **Read and write** (`project_admin_write`)
2. Preview locally first:
   ```bash
   cd resumeBuilderBackend
   npm run email:sync-templates -- --dry-run
   ```
3. Push to **Dev** first, then **Prod**:
   ```bash
   SUPABASE_ACCESS_TOKEN="sbp_..." npm run email:sync-templates -- --project-ref=<dev-project-ref>
   SUPABASE_ACCESS_TOKEN="sbp_..." npm run email:sync-templates -- --project-ref=<prod-project-ref>
   ```

### Option B: Paste Manually in Supabase Dashboard

Open **Authentication → Email Templates** and paste the subject and HTML contents of each file into:
1. **Confirm signup** ← `email-templates/confirm-signup.html`
2. **Reset password** ← `email-templates/reset-password.html`
3. **Change email address** ← `email-templates/change-email.html`

---

## Step 6: Verification & Rollout Checklist

### 1. Deliverability Check (Dev)
1. Sign up with a real Gmail (and/or Outlook) address on `https://dev.resumebuildr.org/signup`.
2. Confirm the email lands in the **Primary Inbox** (not Spam) from `ResumeBuildr <noreply@mail.resumebuildr.org>`.
3. In Gmail, click **⋮ → Show original** and verify all three authentication checks pass:
   - `SPF: PASS`
   - `DKIM: PASS`
   - `DMARC: PASS`
4. Optional: test with [mail-tester.com](https://www.mail-tester.com/) and aim for **9+/10**.

### 2. End-to-End Auth Flow Check (Dev)
- [ ] **Signup:** Submitting `/signup` does NOT log the user in; it displays "Check your inbox to verify your email" with a 60s resend cooldown.
- [ ] **Unconfirmed Sign-In Blocked:** Trying to sign in on `/login` before clicking the email link shows the yellow "Email not verified" alert with an inline **Resend verification email** button.
- [ ] **Duplicate Signup:** Signing up again with an already-registered email returns a clean "An account with this email already exists" message (no 500 error).
- [ ] **Scanner-Safe Confirm:** Clicking **Confirm email address** in the email opens `/auth/confirm?token_hash=...&type=email` showing the **"Verify my email"** button. Clicking it verifies the email and redirects to `/login?verified=1` with a green confirmation banner.
- [ ] **Post-Confirm Access & Reload:** Signing in reaches `/dashboard`, refreshing the page keeps `isEmailVerified === true`, and PDF/JSON exports work without prompting for verification.
- [ ] **Expired Link Recovery:** Re-opening an already-used confirmation link shows the expired error card with an inline form to resend a fresh verification email.
- [ ] **Password Reset:** Requesting reset on `/forgot-password` sends the branded reset email, opens `/reset-password?token_hash=...&type=recovery`, requires clicking **"Continue to set new password"**, and updates the password cleanly.

### 3. Production Rollout Notes
- Deploy the updated backend (`npm run deploy:prod`) and frontend (`main` Cloudflare Workers deploy) **before** toggling Confirm Email ON in prod Supabase.
- Existing confirmed users (52/56 as of 2026-12-31) remain unaffected. Any previously unconfirmed accounts (4/56) will see the "Email not verified" prompt on sign-in and can click **Resend verification email** to activate their account.
