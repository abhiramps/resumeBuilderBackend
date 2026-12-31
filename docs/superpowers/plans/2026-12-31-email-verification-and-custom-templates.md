# Email Verification Enforcement & Branded Auth Emails Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enforce confirmed-email-only access across backend and frontend, ship scanner-safe verification and password-reset flows, and provide ResumeBuildr-branded HTML email templates plus a Resend Custom SMTP + SPF/DKIM/DMARC setup runbook and sync script.

**Architecture:** Supabase Auth handles signup, verification tokens, and password resets over Resend Custom SMTP (`mail.resumebuildr.org`). Backend middleware and `AuthService` enforce `email_confirmed_at` as defense-in-depth and propagate verified status in session payloads; frontend pages consume `token_hash` links on explicit user click (preventing email scanner prefetching) and offer inline resend-verification controls with cooldowns.

**Tech Stack:** Node.js 24, Express, TypeScript, Prisma 7, Supabase JS v2, Joi, Jest, React 18, Vite 7, Tailwind CSS 3.4, Resend SMTP, Cloudflare DNS.

**Spec:** `resumeBuilderBackend/docs/superpowers/specs/2026-12-31-email-verification-and-custom-templates-design.md`

## Global Constraints

- **Brand palette in email templates:** Canvas `#F6F7FB`, card surface `#FFFFFF`, border `#E2E6F0`, primary accent `#5742CE`, ink `#182139`, muted ink `#5A657D`.
- **Deliverability rules:** Table-based HTML with inline CSS, zero external `<img` tags (brand mark drawn with HTML/CSS table cells), no emojis in subject lines, no promotional/marketing copy, single clear primary CTA plus plain fallback link, Resend click and open tracking disabled.
- **Scanner safety:** Verification and password-reset links use `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=...` and `{{ .SiteURL }}/reset-password?token_hash={{ .TokenHash }}&type=recovery`; tokens are ONLY consumed on explicit user button click (never on `GET` mount).
- **Backward compatibility:** Existing confirmed users whose `localStorage` user object predates this deploy must not be logged out or falsely blocked; legacy `#access_token` / `#type=recovery` / `?code=` links continue to work during rollout.
- **Security:** Never log verification tokens, passwords, or SMTP/API secrets; never expose `service_role` keys to frontend; keep backend ESLint + Prettier formatting (`tabWidth: 2`, `singleQuote: true`, `printWidth: 100`).

## Review Focus

1. **Duplicate signup with an already-registered email when Confirm Email is ON:** Supabase returns a fake user with `identities: []` and no error; `AuthService.signUp` must throw `409 AUTH_USER_EXISTS` instead of attempting a Prisma `upsert` that crashes with `P2002` (pinned in Task 2).
2. **Stale unconfirmed JWT signing out:** An unconfirmed token calling `POST /auth/signout` must still succeed (or clear cleanly) instead of being trapped by the email-confirmed middleware (pinned in Task 1 & Task 2).
3. **Page refresh losing `isEmailVerified` on confirmed users:** `GET /auth/session` returns the Prisma user row; it must include `email_confirmed_at` and `isEmailVerified` from `req.supabaseUser` so confirmed users are never blocked from exporting on the dashboard (pinned in Task 2).
4. **Email security scanners prefetching links:** Visiting `/auth/confirm?token_hash=abc&type=email` or `/reset-password?token_hash=abc&type=recovery` must NOT call `/auth/verify` or `verifyOtp` automatically on render; verification runs only on button click (pinned in Task 5).
5. **Expired confirmation link dead-end:** A user landing on `/auth/confirm` with an expired `token_hash` or `?error_code=otp_expired` must be able to resend a fresh verification email directly from that page (pinned in Task 5).

---

### Task 1: Backend Auth Middleware Email Confirmation Enforcement

**Files:**
- Modify: `resumeBuilderBackend/src/middleware/auth.middleware.ts`
- Create: `resumeBuilderBackend/tests/unit/auth-verification.test.ts`
- Modify: `resumeBuilderBackend/tests/unit/billing-handler.test.ts`
- Modify: `resumeBuilderBackend/tests/unit/admin-billing.test.ts`
- Modify: `resumeBuilderBackend/tests/unit/admin-phase2.test.ts`
- Modify: `resumeBuilderBackend/tests/unit/admin-phase3.test.ts`
- Modify: `resumeBuilderBackend/tests/unit/admin-phase4.test.ts`
- Modify: `resumeBuilderBackend/tests/unit/ats-analyzer.test.ts`
- Modify: `resumeBuilderBackend/tests/unit/import-resume-handler.test.ts`
- Modify: `resumeBuilderBackend/tests/unit/version-and-routes.test.ts`

**Interfaces:**
- Consumes: `ForbiddenError` from `src/utils/errors.ts`, `supabase.auth.getUser` from `src/utils/supabase.ts`
- Produces:
  - `authenticate`: rejects users with falsy `email_confirmed_at` via `ForbiddenError('Please verify your email address before using the app.', 'EMAIL_NOT_CONFIRMED')`
  - `authenticateAllowUnverified`: authenticates valid JWT without requiring `email_confirmed_at` (used solely by `POST /auth/signout`)
  - `optionalAuth`: ignores tokens whose user lacks `email_confirmed_at` (leaves `req.user` undefined)

- [ ] **Step 1: Write failing middleware tests in `resumeBuilderBackend/tests/unit/auth-verification.test.ts`**

Add a `describe('Auth Middleware Email Confirmation', ...)` suite mocking `../../src/utils/supabase` and testing:
1. `authenticate` calls `next(err)` with `ForbiddenError` (`statusCode: 403`, `code: 'EMAIL_NOT_CONFIRMED'`) when `getUser` returns `{ id: 'u1', email: 'unverified@example.com', email_confirmed_at: null }`.
2. `authenticate` succeeds and sets `req.user` and `req.supabaseUser` when `getUser` returns `{ id: 'u2', email: 'verified@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' }`.
3. `authenticateAllowUnverified` succeeds for an unconfirmed user (`email_confirmed_at: null`) and attaches `req.accessToken`.
4. `optionalAuth` calls `next()` with `req.user === undefined` when the bearer token belongs to an unconfirmed user (`email_confirmed_at: null`).

- [ ] **Step 2: Run the new test to verify it fails**

Run: `cd resumeBuilderBackend && npx jest tests/unit/auth-verification.test.ts`
Expected: FAIL (`authenticate` currently allows `email_confirmed_at: null` and `authenticateAllowUnverified` is not exported).

- [ ] **Step 3: Implement middleware enforcement in `resumeBuilderBackend/src/middleware/auth.middleware.ts`**

Add `authenticateAllowUnverified` (verifies token and sets `req.user`, `req.supabaseUser`, `req.accessToken` without checking `email_confirmed_at`), enforce `if (!user.email_confirmed_at) throw new ForbiddenError('Please verify your email address before using the app.', 'EMAIL_NOT_CONFIRMED')` in `authenticate`, and gate `optionalAuth` on `if (user && user.email_confirmed_at)`.

- [ ] **Step 4: Update existing unit test `getUser` mocks to include `email_confirmed_at`**

In the 8 unit test files listed above, add `email_confirmed_at: '2026-01-01T00:00:00Z'` to the mocked `supabase.auth.getUser` user objects (e.g. `mockUserAuth` / `mockAdminAuth` / `authAs` helpers) so they reflect confirmed Supabase users.

- [ ] **Step 5: Run full backend test suite to verify Task 1 passes**

Run: `cd resumeBuilderBackend && npm test`
Expected: PASS across all test suites including `tests/unit/auth-verification.test.ts`.

- [ ] **Step 6: Commit Task 1**

```bash
git -C resumeBuilderBackend add src/middleware/auth.middleware.ts tests/unit/
git -C resumeBuilderBackend commit -m "feat(auth): enforce confirmed email in auth middleware"
```

---

### Task 2: Backend AuthService, Validators & Error Mapping

**Files:**
- Modify: `resumeBuilderBackend/src/services/auth.service.ts`
- Modify: `resumeBuilderBackend/src/handlers/auth.ts`
- Modify: `resumeBuilderBackend/src/validators/auth.validators.ts`
- Modify: `resumeBuilderBackend/src/types/auth.types.ts`
- Modify: `resumeBuilderBackend/tests/unit/auth-verification.test.ts`

**Interfaces:**
- Consumes: `authenticateAllowUnverified` from `src/middleware/auth.middleware.ts`
- Produces:
  - `EnrichedAuthUser` in `src/types/auth.types.ts`: includes `role?: string`, `isEmailVerified?: boolean`
  - `verifyEmailSchema` in `src/validators/auth.validators.ts`: `{ token: Joi.string().min(1).required(), type: Joi.string().valid('email', 'signup', 'email_change').default('email') }`
  - `AuthService.verifyEmail(token: string, type?: 'email' | 'signup' | 'email_change'): Promise<void>`
  - `AuthService.ensureUserExists(authUser: User)`: returns serialized Prisma user merged with `{ email_confirmed_at: authUser.email_confirmed_at ?? null, isEmailVerified: Boolean(authUser.email_confirmed_at) }`
  - `mapSupabaseAuthError`: maps expired OTP messages (`otp_expired`, `expired`) to `400 OTP_EXPIRED` and invalid token messages (`invalid`, `token`) to `400 INVALID_VERIFICATION_TOKEN`
  - `POST /auth/signout` uses `authenticateAllowUnverified`

- [ ] **Step 1: Add failing `AuthService` and validator tests to `resumeBuilderBackend/tests/unit/auth-verification.test.ts`**

Add tests asserting:
1. `AuthService.signUp` throws `ConflictError` (`code: 'AUTH_USER_EXISTS'`, `statusCode: 409`) and does NOT call `prisma.user.upsert` when Supabase returns `{ data: { user: { id: 'fake-id', email: 'dup@example.com', identities: [] }, session: null }, error: null }`.
2. `AuthService.signIn` throws `UnauthorizedError` (`code: 'EMAIL_NOT_CONFIRMED'`, `statusCode: 401`) when Supabase returns a user with `email_confirmed_at: null`.
3. `AuthService.refreshSession` throws `UnauthorizedError` (`code: 'EMAIL_NOT_CONFIRMED'`, `statusCode: 401`) when refreshed user has `email_confirmed_at: null`.
4. `AuthService.ensureUserExists` returns `email_confirmed_at` and `isEmailVerified: true` for a confirmed Supabase user (and `false` when null).
5. `AuthService.verifyEmail('hash123', 'signup')` calls `verifyOtp({ token_hash: 'hash123', type: 'signup' })` and defaults `type` to `'email'` when omitted.
6. `mapSupabaseAuthError` maps `'Email link is invalid or has expired'` / `'otp_expired'` to `400` with `code: 'OTP_EXPIRED'`.
7. `verifyEmailSchema` accepts `{ token: 'abc' }` (defaulting `type: 'email'`), accepts `{ token: 'abc', type: 'email_change' }`, and rejects `{ token: 'abc', type: 'recovery' }`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd resumeBuilderBackend && npx jest tests/unit/auth-verification.test.ts`
Expected: FAIL on the new `AuthService` and validator assertions.

- [ ] **Step 3: Implement backend `AuthService`, validator, type, and handler updates**

1. Update `EnrichedAuthUser` in `src/types/auth.types.ts` to include `role?: string` and `isEmailVerified?: boolean`.
2. Update `verifyEmailSchema` in `src/validators/auth.validators.ts` to validate optional `type: Joi.string().valid('email', 'signup', 'email_change').default('email')`.
3. Update `mapSupabaseAuthError` in `src/services/auth.service.ts` to map expired/otp_expired errors (`lower.includes('otp_expired') || lower.includes('expired')`) to `BadRequestError('This verification link has expired or was already used. Please request a new one.', 'OTP_EXPIRED')` and invalid-token errors (`lower.includes('token') && lower.includes('invalid')`) to `BadRequestError('This verification link is invalid. Please request a new one.', 'INVALID_VERIFICATION_TOKEN')`.
4. Update `AuthService.signUp`: if `authData.user && Array.isArray(authData.user.identities) && authData.user.identities.length === 0`, throw `ConflictError('An account with this email already exists. Try signing in instead.', 'AUTH_USER_EXISTS')` before calling `prisma.user.upsert`.
5. Update `AuthService.signIn`: after Supabase check, if `!authData.user.email_confirmed_at`, throw `UnauthorizedError('Please verify your email address before signing in.', 'EMAIL_NOT_CONFIRMED')`; include `isEmailVerified: Boolean(authData.user.email_confirmed_at)` in returned user.
6. Update `AuthService.refreshSession`: if `data.user && !data.user.email_confirmed_at`, throw `UnauthorizedError('Please verify your email address before signing in.', 'EMAIL_NOT_CONFIRMED')`.
7. Update `AuthService.handleOAuthCallback` and `AuthService.ensureUserExists`: include `email_confirmed_at: authUser.email_confirmed_at ?? null` and `isEmailVerified: Boolean(authUser.email_confirmed_at)` in returned user.
8. Update `AuthService.verifyEmail(token: string, type: 'email' | 'signup' | 'email_change' = 'email')` and pass `req.body.type` in `src/handlers/auth.ts` `POST /auth/verify`; switch `POST /auth/signout` to use `authenticateAllowUnverified`.

- [ ] **Step 4: Run backend tests, typecheck, and lint**

Run: `cd resumeBuilderBackend && npm test && npm run typecheck && npm run lint`
Expected: All tests PASS, zero TypeScript errors, zero ESLint errors.

- [ ] **Step 5: Commit Task 2**

```bash
git -C resumeBuilderBackend add src/services/auth.service.ts src/handlers/auth.ts src/validators/auth.validators.ts src/types/auth.types.ts tests/unit/auth-verification.test.ts
git -C resumeBuilderBackend commit -m "feat(auth): harden signup duplicate check, verifyOtp types, and session verified flag"
```

---

### Task 3: Branded HTML Email Templates, Supabase Sync Script & Deliverability Guide

**Files:**
- Create: `resumeBuilderBackend/email-templates/confirm-signup.html`
- Create: `resumeBuilderBackend/email-templates/reset-password.html`
- Create: `resumeBuilderBackend/email-templates/change-email.html`
- Create: `resumeBuilderBackend/scripts/sync-supabase-email-templates.ts`
- Modify: `resumeBuilderBackend/package.json`
- Create: `resumeBuilderBackend/docs/EMAIL_VERIFICATION_GUIDE.md`
- Create: `resumeBuilderBackend/tests/unit/email-templates.test.ts`

**Interfaces:**
- Produces:
  - `email-templates/*.html`: Supabase Go-template compatible HTML files using scanner-safe `{{ .SiteURL }}` + `{{ .TokenHash }}` links
  - `buildSupabaseEmailTemplatesPayload(templatesDir: string)` exported from `scripts/sync-supabase-email-templates.ts` returning the exact JSON object for `PATCH https://api.supabase.com/v1/projects/$PROJECT_REF/config/auth`:
    - `mailer_subjects_confirmation`: `'Confirm your ResumeBuildr email'`
    - `mailer_templates_confirmation_content`: contents of `confirm-signup.html`
    - `mailer_subjects_recovery`: `'Reset your ResumeBuildr password'`
    - `mailer_templates_recovery_content`: contents of `reset-password.html`
    - `mailer_subjects_email_change`: `'Confirm your new ResumeBuildr email'`
    - `mailer_templates_email_change_content`: contents of `change-email.html`
  - npm script `"email:sync-templates": "ts-node scripts/sync-supabase-email-templates.ts"`

- [ ] **Step 1: Write failing template & payload verification tests in `resumeBuilderBackend/tests/unit/email-templates.test.ts`**

Write Jest tests asserting:
1. `buildSupabaseEmailTemplatesPayload` loads all 3 HTML files and returns all 6 expected Supabase Management API keys (`mailer_subjects_*` and `mailer_templates_*_content`).
2. `confirm-signup.html` contains `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=email` (or `&type=email`) and does NOT contain `{{ .ConfirmationURL }}`.
3. `reset-password.html` contains `{{ .SiteURL }}/reset-password?token_hash={{ .TokenHash }}&amp;type=recovery` and does NOT contain `{{ .ConfirmationURL }}`.
4. `change-email.html` contains `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=email_change` and `{{ .NewEmail }}` and does NOT contain `{{ .ConfirmationURL }}`.
5. Every template uses table-based inline-styled layout with brand tokens (`#5742CE`, `#F6F7FB`, `#182139`), contains `ResumeBuildr`, has zero `<img` tags and zero `<script` tags, and every subject line is plain ASCII with no emojis.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd resumeBuilderBackend && npx jest tests/unit/email-templates.test.ts`
Expected: FAIL because files do not exist yet.

- [ ] **Step 3: Author the 3 branded HTML templates in `resumeBuilderBackend/email-templates/`**

Create `confirm-signup.html`, `reset-password.html`, and `change-email.html` matching ResumeBuildr's visual identity:
- Outer `#F6F7FB` canvas table (`width="100%"`, `role="presentation"`), centered `560px` white card (`#FFFFFF`, `1px solid #E2E6F0`, `border-radius: 12px`).
- Hidden preheader `<div>` for clean inbox preview text.
- Brand header with pure-HTML/CSS 3-bar indigo icon badge (`#5742CE`, `32x32px`, `border-radius: 8px`, 3 white horizontal bars matching `BrandMark.tsx`) + `ResumeBuildr` wordmark in `#182139`.
- Concise transactional heading and 2-line body (no marketing copy or taglines).
- Single primary button (`background-color: #5742CE`, `#FFFFFF` bold text, `border-radius: 8px`, `padding: 12px 24px`) plus muted plain-text fallback URL beneath.
- Security notice ("If you didn't request this email, you can safely ignore it.") and minimal footer (`ResumeBuildr · resumebuildr.org`).

- [ ] **Step 4: Implement `resumeBuilderBackend/scripts/sync-supabase-email-templates.ts` and add npm script**

Export `buildSupabaseEmailTemplatesPayload(templatesDir?: string)` and `EMAIL_SUBJECTS`, and when invoked directly via CLI (`require.main === module`):
- Support `--dry-run` (prints keys, subjects, and HTML byte sizes without sending a request).
- Read `SUPABASE_ACCESS_TOKEN` and `SUPABASE_PROJECT_REF` (or `--project-ref=<ref>`) from env/args; fail fast with a clear message if missing.
- Send `PATCH https://api.supabase.com/v1/projects/${projectRef}/config/auth` using native `fetch` with `Authorization: Bearer ${token}` and print status (never logging the access token).
- Add `"email:sync-templates": "ts-node scripts/sync-supabase-email-templates.ts"` to `resumeBuilderBackend/package.json`.

- [ ] **Step 5: Write `resumeBuilderBackend/docs/EMAIL_VERIFICATION_GUIDE.md`**

Write a complete step-by-step runbook covering:
1. Resend domain setup for `mail.resumebuildr.org` (and disabling Open Tracking & Click Tracking).
2. Exact Cloudflare DNS records: DKIM, SPF (`MX` + `TXT`), and DMARC (`_dmarc.mail.resumebuildr.org` and `_dmarc.resumebuildr.org`).
3. Supabase Custom SMTP configuration (`smtp.resend.com`, port `465`/`587`, username `resend`, password `<RESEND_API_KEY>`, sender email `noreply@mail.resumebuildr.org`, sender name `ResumeBuildr`).
4. Supabase Auth URL & provider settings for **dev** (`https://dev.resumebuildr.org`, redirect allowlist including `http://localhost:3000/**`) and **prod** (`https://resumebuildr.org`), plus enabling **Confirm email**.
5. Applying the 3 branded templates (both Dashboard copy-paste and `npm run email:sync-templates` CLI).
6. Deliverability & end-to-end verification checklist (Gmail "Show original" SPF/DKIM/DMARC = PASS, mail-tester.com check, dev signup → confirm → login test, prod rollout note on existing 4 unconfirmed accounts).

- [ ] **Step 6: Run tests, typecheck, and `--dry-run` check**

Run: `cd resumeBuilderBackend && npx jest tests/unit/email-templates.test.ts && npm run typecheck && npm run email:sync-templates -- --dry-run`
Expected: All tests PASS, zero type errors, dry-run prints all 3 templates and byte lengths.

- [ ] **Step 7: Commit Task 3**

```bash
git -C resumeBuilderBackend add email-templates/ scripts/sync-supabase-email-templates.ts package.json docs/EMAIL_VERIFICATION_GUIDE.md tests/unit/email-templates.test.ts
git -C resumeBuilderBackend commit -m "feat(email): add branded Supabase auth templates, sync script, and Resend SMTP guide"
```

---

### Task 4: Frontend Auth State, Error Handling & Sign-in/Sign-up Resend UX

**Files:**
- Modify: `resumeBuilderFrontend/src/contexts/AuthContext.tsx`
- Modify: `resumeBuilderFrontend/src/services/auth.service.ts`
- Modify: `resumeBuilderFrontend/src/utils/errorMessages.ts`
- Modify: `resumeBuilderFrontend/src/pages/LoginPage.tsx`
- Modify: `resumeBuilderFrontend/src/pages/SignupPage.tsx`

**Interfaces:**
- Consumes: Backend `EMAIL_NOT_CONFIRMED`, `OTP_EXPIRED`, `INVALID_VERIFICATION_TOKEN` error codes; `POST /auth/verification/resend`
- Produces:
  - `AuthContextType.errorCode: string | null` (alongside `error: string | null`, cleared by `clearError()`)
  - Hard sign-out + redirect to `/login?reason=email_not_confirmed` when `/auth/session` returns `EMAIL_NOT_CONFIRMED`
  - Inline resend verification action + 60s cooldown on `LoginPage` when `errorCode === 'EMAIL_NOT_CONFIRMED'`
  - `?verified=1` success banner and `?reason=email_not_confirmed` warning banner on `LoginPage`
  - 60s resend cooldown on `SignupPage` verification banner

- [ ] **Step 1: Update `resumeBuilderFrontend/src/utils/errorMessages.ts`**

Add explicit `case 'OTP_EXPIRED':` and `case 'INVALID_VERIFICATION_TOKEN':` mappings returning clear warning/error copy with `title: 'Verification link expired'` / `'Invalid verification link'`.

- [ ] **Step 2: Update `resumeBuilderFrontend/src/services/auth.service.ts` and `resumeBuilderFrontend/src/contexts/AuthContext.tsx`**

1. In `authService.syncWithBackend`: when `apiErr.code === 'ACCOUNT_SUSPENDED' || apiErr.code === 'EMAIL_NOT_CONFIRMED' || apiErr.status === 403`, clear auth tokens, sign out of Supabase, and rethrow `apiErr` (never fall back to raw Supabase user).
2. In `AuthContext`:
   - Add `errorCode: string | null` state (set to `apiErr.code` in `login`, `signup`, `loginWithOAuth`, `resendVerificationEmail`; cleared to `null` in `clearError` and on success).
   - In `initAuth` and `onAuthStateChange`: handle `apiErr.code === 'EMAIL_NOT_CONFIRMED'` by signing out locally and redirecting to `/login?reason=email_not_confirmed` (mirroring `ACCOUNT_SUSPENDED`).
   - Do NOT auto-kick users during optimistic `localStorage` hydration before `getSession()` returns, so existing confirmed users with older cached `localStorage` objects experience zero flicker on deploy.

- [ ] **Step 3: Update `resumeBuilderFrontend/src/pages/LoginPage.tsx`**

1. Read `verified = searchParams.get('verified')`:
   - If `verified === '1'`, display a `success` `InlineAlert` (`title: 'Email verified'`, `message: 'Your email address has been confirmed. Sign in to continue.'`).
   - If `urlReasonParam === 'email_not_confirmed'`, display a `warning` `InlineAlert` (`title: 'Email not verified'`, `message: 'Please verify your email address before signing in.'`).
   - Ensure `dismissUrlBanner` also deletes `verified`.
2. When `errorCode === 'EMAIL_NOT_CONFIRMED'`:
   - Render a `warning` `InlineAlert` with `title="Email not verified"` and an `action` button (`label`: `'Resend verification email'` or `'Resend in ${cooldown}s'` while counting down from 60s) that calls `resendVerificationEmail(formData.email.trim())` and shows a success/error toast.
3. Also clear cooldown/resend state cleanly when the email field changes.

- [ ] **Step 4: Add 60-second resend cooldown to `resumeBuilderFrontend/src/pages/SignupPage.tsx`**

Add a `resendCooldown` countdown state (60s after successful resend) on the verification banner's `Resend email` button so users see `Resend in 59s` and avoid hitting Supabase rate limits.

- [ ] **Step 5: Verify frontend typecheck and build**

Run: `cd resumeBuilderFrontend && npm run lint && npm run build`
Expected: Zero TypeScript errors, clean Vite production build.

- [ ] **Step 6: Commit Task 4**

```bash
git -C resumeBuilderFrontend add src/contexts/AuthContext.tsx src/services/auth.service.ts src/utils/errorMessages.ts src/pages/LoginPage.tsx src/pages/SignupPage.tsx
git -C resumeBuilderFrontend commit -m "feat(auth): handle unverified email errors with inline resend and verified login banner"
```

---

### Task 5: Frontend Scanner-Safe Email Confirmation & Password Reset Pages

**Files:**
- Modify: `resumeBuilderFrontend/src/pages/EmailConfirmPage.tsx`
- Modify: `resumeBuilderFrontend/src/pages/ResetPasswordPage.tsx`

**Interfaces:**
- Consumes: `POST /auth/verify` (`{ token, type }`), `POST /auth/verification/resend` (`{ email }`), `supabase.auth.verifyOtp({ token_hash, type: 'recovery' })`, `useAuth().isAuthenticated`, `useAuth().resendVerificationEmail`
- Produces:
  - `/auth/confirm?token_hash=<hash>&type=<email|signup|email_change>`: user-triggered verification flow immune to email scanner prefetching, plus inline resend form on error/expiry
  - `/reset-password?token_hash=<hash>&type=recovery`: user-triggered recovery token exchange immune to email scanner prefetching, while preserving legacy `#type=recovery` and `?code=...`

- [ ] **Step 1: Update `resumeBuilderFrontend/src/pages/EmailConfirmPage.tsx`**

Implement the 3 states cleanly using `AuthSplitLayout singleColumn`, `Button`, `Input`, `InlineAlert`, and `useToast`:
1. **Scanner-safe `token_hash` mode** (`searchParams.get('token_hash')` is non-empty):
   - Initial state is `'ready'` — **never** fire `POST /auth/verify` inside `useEffect` on mount.
   - Render a clean card titled `"Confirm your email address"` with a primary `"Verify my email"` button.
   - Clicking the button calls `apiClient.post(API_CONFIG.ENDPOINTS.AUTH.VERIFY, { token: tokenHash, type })` (where `type` is restricted to `'email' | 'signup' | 'email_change'`, defaulting to `'email'`).
   - On success: show `"Email verified"` card with `"Go to sign in"` button and auto-navigate to `/login?verified=1` after 3 seconds.
   - On error: show error message (via `presentError`) + inline **Resend verification email** form (email input + button with 60s cooldown calling `resendVerificationEmail`) + `"Go to sign in"` link.
2. **URL error mode** (`error` or `error_code` in query or hash):
   - Show `"Confirmation failed"` with human-readable error message + the same inline **Resend verification email** form + `"Go to sign in"` button.
3. **Legacy direct-redirect mode** (no `token_hash`, no error):
   - If `isAuthenticated`, show `"Email confirmed"` with `"Continue to dashboard"` button and auto-navigate to `/dashboard` after 3 seconds.
   - If not authenticated, show `"Email confirmed"` with `"Go to sign in"` button and auto-navigate to `/login?verified=1` after 3 seconds.

- [ ] **Step 2: Update `resumeBuilderFrontend/src/pages/ResetPasswordPage.tsx`**

Add scanner-safe `token_hash` + `type=recovery` handling alongside existing `#type=recovery` and `?code=...` support:
1. Read `tokenHash = searchParams.get('token_hash')` and `type = searchParams.get('type')`.
2. When `tokenHash && type === 'recovery'` and `!hasRecoverySession` and `!invalidReason`:
   - Stop checking immediately (`isCheckingSession = false`) and show a clean step: `"Reset your password"` + primary button `"Continue to set new password"`.
   - Clicking the button calls `supabase.auth.verifyOtp({ token_hash: tokenHash, type: 'recovery' })`.
   - On success: strip the `token_hash` query param from the URL (`window.history.replaceState`), set `hasRecoverySession = true`, and show the existing new-password form.
   - On error: set `invalidReason` with a clear expired/invalid link message linking to `/forgot-password`.
3. Keep legacy `#type=recovery` and `?code=...` handling unchanged.

- [ ] **Step 3: Verify frontend typecheck and production build**

Run: `cd resumeBuilderFrontend && npm run lint && npm run build`
Expected: Zero TypeScript errors, clean Vite production build + prerender.

- [ ] **Step 4: Commit Task 5**

```bash
git -C resumeBuilderFrontend add src/pages/EmailConfirmPage.tsx src/pages/ResetPasswordPage.tsx
git -C resumeBuilderFrontend commit -m "feat(auth): add scanner-safe token_hash confirmation and password reset flows"
```
