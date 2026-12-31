# Email Verification Enforcement & Branded Auth Emails — Design

**Date:** 2026-12-31  
**Status:** Approved  
**Scope:** `resumeBuilderBackend` + `resumeBuilderFrontend` + Supabase Auth (dev & prod) + Resend SMTP

## Intent & Why

Email confirmation was previously disabled on signup. Re-enabling it ensures only users with verified email addresses can access ResumeBuildr. Supabase's built-in email server sends unbranded emails from a shared Supabase address with strict rate limits that frequently land in spam folders. We need ResumeBuildr-branded authentication emails delivered via our own verified domain (`resumebuildr.org`) with proper SPF/DKIM/DMARC authentication, plus airtight backend and frontend enforcement.

## Goals

- Enforce email confirmation across signup, sign-in, session refresh, and all authenticated backend API routes so unconfirmed users cannot use the app.
- Deliver branded, clean, responsive ResumeBuildr HTML emails (Confirm Signup, Reset Password, Change Email) that pass SPF, DKIM, and DMARC and stay out of spam folders.
- Make email verification and password reset links immune to corporate email security scanners prefetching one-time links.
- Provide smooth recovery UX (resend verification email on both signup and sign-in pages, and on expired confirmation links) without blocking existing confirmed users after deploy.

## Non-Goals & Anti-Goals

- **Non-goals:** Marketing/newsletter emails, in-app email-address-change UI, custom backend Send Email webhook/Edge Function.
- **Anti-goals:** Never break already-logged-in confirmed users whose cached `localStorage` user object predates this deploy; never enable provider click/open tracking (breaks auth links and hurts spam scores); never log verification tokens or user secrets.

## Constraints

- **Sender domain:** Dedicated subdomain `mail.resumebuildr.org` (`ResumeBuildr <noreply@mail.resumebuildr.org>`) with SPF, DKIM, and DMARC on Cloudflare DNS.
- **Brand palette:** Canvas `#F6F7FB`, surface `#FFFFFF`, border `#E2E6F0`, accent `#5742CE`, ink `#182139`, muted ink `#5A657D`.
- **Deliverability rules:** Table-based inline-CSS HTML, zero external images (CSS/table brand badge), no emojis in subjects, no marketing copy, single clear CTA + plain fallback URL, Resend click & open tracking disabled.
- **Environments:** Dev (`https://dev.resumebuildr.org`, `http://localhost:3000`) tested first; Prod (`https://resumebuildr.org`) rolled out after dev verification. Note: prod currently has 52 confirmed and 4 unconfirmed accounts.

## Approaches Considered

1. **Resend Custom SMTP + Versioned Supabase Email Templates (Selected):** Configure Resend as Custom SMTP in Supabase Auth (dev & prod) using verified subdomain `mail.resumebuildr.org`, store HTML templates in `resumeBuilderBackend/email-templates/`, and sync via Dashboard or a small Management API script. Minimal moving parts, zero extra runtime webhooks/Lambdas to maintain, covers all Supabase auth emails automatically.
2. **Amazon SES Custom SMTP:** Stays in AWS (`ap-south-1`), lowest unit cost, but starts in sandbox requiring manual production access approval (~24h) and more manual bounce/deliverability setup.
3. **Supabase Send Email Auth Hook (Lambda + Resend API):** Keeps rendering in backend code with zero dashboard syncing, but adds a new webhook endpoint, secret management, and runtime dependency for standard auth emails.

## Architecture & Key Changes

### 1. Backend Enforcement (`resumeBuilderBackend`)
- **`authenticate` & `optionalAuth` middleware:** Reject Supabase users whose `email_confirmed_at` is null/empty with `403 EMAIL_NOT_CONFIRMED` (in `optionalAuth`, treat as unauthenticated).
- **`AuthService`:**
  - `signUp`: Detect Supabase anti-enumeration duplicate signup (`identities: []`) and throw `409 AUTH_USER_EXISTS` instead of crashing on Prisma unique email constraint.
  - `signIn` & `refreshSession`: Defense-in-depth check rejecting unconfirmed users with `401 EMAIL_NOT_CONFIRMED`.
  - `ensureUserExists`, `signIn`, `handleOAuthCallback`: Include `email_confirmed_at` and `isEmailVerified: Boolean(user.email_confirmed_at)` in returned user payloads so frontend sessions retain verified state across reloads.
  - `verifyEmail`: Accept optional `type` (`'email' | 'signup' | 'email_change'`, default `'email'`) and map expired/invalid OTP errors to `400 OTP_EXPIRED` / `400 INVALID_VERIFICATION_TOKEN`.
  - `POST /auth/signout`: Allow signout even if a stale unconfirmed token is presented (or clean client-side clearance).

### 2. Frontend Flows (`resumeBuilderFrontend`)
- **`AuthContext` & `authService`:** Expose `errorCode` alongside `error`; treat `EMAIL_NOT_CONFIRMED` from `/auth/session` as a hard auth rejection (sign out locally and redirect to `/login?reason=email_not_confirmed`, never falling back to raw Supabase user).
- **`LoginPage`:** Show success banner for `?verified=1`, warning banner for `?reason=email_not_confirmed`, and when sign-in fails with `EMAIL_NOT_CONFIRMED`, render a warning alert with an inline **Resend verification email** button + 60s cooldown.
- **`SignupPage`:** Add 60s cooldown feedback to the resend verification button.
- **`EmailConfirmPage` (`/auth/confirm`):**
  - Scanner-safe `token_hash` mode: Show a clean confirmation card with a **"Verify my email"** button that calls `POST /auth/verify` (prevents email security scanners from consuming one-time tokens on `GET`), then redirects to `/login?verified=1`.
  - Error / expired mode: Show clear error + inline resend verification email form.
  - Legacy confirmation mode: Route authenticated users to `/dashboard` and unauthenticated users to `/login?verified=1`.
- **`ResetPasswordPage` (`/reset-password`):** Support scanner-safe `?token_hash=...&type=recovery` via an explicit **"Continue to reset password"** button calling `supabase.auth.verifyOtp({ token_hash, type: 'recovery' })`, while preserving legacy `#type=recovery` and `?code=...` flows.

### 3. Branded Templates, Sync Script & Runbook (`resumeBuilderBackend`)
- **`email-templates/`:** `confirm-signup.html`, `reset-password.html`, `change-email.html` using `{{ .SiteURL }}` + `{{ .TokenHash }}` scanner-safe URLs.
- **`scripts/sync-supabase-email-templates.ts`:** Optional CLI (`npm run email:sync-templates`) to push subjects & HTML templates to Supabase Management API (`--dry-run` supported).
- **`docs/EMAIL_VERIFICATION_GUIDE.md`:** Step-by-step Resend + Cloudflare DNS (SPF/DKIM/DMARC) + Supabase Custom SMTP + Dev-to-Prod verification runbook.
