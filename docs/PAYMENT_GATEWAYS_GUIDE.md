# Payment Gateways Guide (Stripe & Razorpay)

End-to-end documentation for the ResumeBuildr recurring subscription billing system covering **architecture**, **local testing**, **dev deployment**, **production go-live**, and **troubleshooting**.

---

## 1. Architecture Overview

ResumeBuildr supports dual recurring subscription gateways (**Stripe** for global USD cards/Customer Portal and **Razorpay** for India INR UPI AutoPay/Recurring Cards/eMandate) controlled dynamically from the Admin Panel.

### Component Map

| Layer | Location | Responsibility |
| :--- | :--- | :--- |
| **Public Config** | `GET /config/public` (`templates` Lambda) | Exposes active plans, regional pricing, and gateway availability (never secrets). |
| **User Billing API** | `/billing/*` (`billing` Lambda) | Checkout creation, Stripe session confirmation, Razorpay HMAC verification, Stripe Customer Portal, cancel, resume, plan switch, payment history. |
| **Webhooks API** | `POST /webhooks/stripe`, `POST /webhooks/razorpay` (`billingWebhooks` Lambda) | Raw-body cryptographic signature verification, idempotent event ingestion (`webhook_events`), subscription/payment/refund DB reconciliation. |
| **Admin Billing API** | `/admin/billing/*`, `/admin/plans/:id/sync-gateway` (`admin` Lambda) | Master & per-gateway ON/OFF toggles, Test/Live mode switching, live connection tests, subscription sync/cancel, full/partial refunds, webhook logs & retry, plan ID validate/auto-create. |
| **User Frontend** | `/pricing`, `/profile`, `/templates`, `AppShell` | Gateway/currency switcher (`USD` vs `INR`), Stripe Checkout redirect, Razorpay Checkout.js modal, subscription management & receipts. |
| **Admin Frontend** | `/admin/billing`, `/admin/plans`, `/admin/dashboard` | Lazy-loaded Billing Control Center (4 tabs) + plan regional pricing & gateway sync UI. |

### Database Tables (`prisma/schema.prisma`)

- **`system_settings`**: Stores non-secret billing toggles (`billing_enabled`, `stripe_enabled`, `razorpay_enabled`, `active_payment_provider`, `payment_mode`, `default_payment_provider`, `default_currency`, `billing_trial_days`, `billing_cancel_at_period_end`, `billing_allow_plan_switch`).
- **`subscription_plans`**: Stores base pricing (`price_monthly`, `price_yearly`, `currency`), multi-currency `regional_pricing` JSON (`{ "USD": { monthly, yearly }, "INR": { monthly, yearly } }`), plan `limits`, and gateway `provider_ids` (`stripeMonthly`, `stripeYearly`, `razorpayMonthly`, `razorpayYearly`).
- **`subscriptions`**: Tracks external gateway subscriptions (`provider`, `provider_subscription_id`, `status`, `billing_cycle`, `cancel_at_period_end`, `current_period_start`, `current_period_end`, `cancelled_at`).
- **`payments`**: Records captured/failed/refunded charges (`provider`, `provider_payment_id`, `stripe_payment_intent_id`, `stripe_charge_id`, `refunded_amount`, `provider_refund_id`, `invoice_url`, `failure_reason`).
- **`webhook_events`**: Idempotency & audit table keyed by `@@unique([provider, event_id])` with `status` (`received | processed | failed | ignored`), raw `payload`, and `error_message`.
- **`admin_audit_logs`**: Records every mutating `/admin/*` billing action (`billing.gateway_update`, `billing.subscription_cancel`, `billing.subscription_sync`, `billing.payment_refund`, `billing.webhook_retry`, `plan.gateway_sync`).

### Security Guarantees

1. **Zero secrets in Postgres**: API secret keys and webhook signing secrets are read strictly from Lambda environment variables / AWS Secrets Manager — never stored in `system_settings` or sent to browsers.
2. **Mode-mismatch protection**: `gateway-config.service.ts` refuses to use `sk_live_*` / `rzp_live_*` when `payment_mode = "test"`, and refuses `sk_test_*` / `rzp_test_*` when `payment_mode = "live"`.
3. **Mode-scoped Stripe customers**: Stripe customer IDs are stored per mode (`providerCustomerIds.stripe_test` and `providerCustomerIds.stripe_live`) so switching modes never causes `No such customer`.
4. **Raw-body signature verification**: `webhooks.ts` mounts `express.raw({ type: '*/*' })` before route handlers so Stripe's `constructEvent` and Razorpay's timing-safe HMAC-SHA256 check operate on exact wire bytes.
5. **Allowlisted redirect origins**: Stripe Checkout `success_url`/`cancel_url` and Billing Portal `return_url` honor `Origin` only if it matches the hardcoded allowlist (`resumebuildr.org`, `www.resumebuildr.org`, `dev.resumebuildr.org`, `localhost:3000`, `127.0.0.1:3000`), otherwise falling back to `FRONTEND_URL`.
6. **Row Level Security**: Ensure RLS is enabled on all billing tables (`webhook_events`, `subscriptions`, `payments`, `subscription_plans`, `system_settings`, `users`).

---

## 2. Environment Variables Reference

The four Lambdas in `resumeBuilderBackend/serverless.yml` that receive billing environment variables are **`templates`**, **`admin`**, **`billing`**, and **`billingWebhooks`**.

```env
# --- Stripe ---
# Live mode (Production)
STRIPE_SECRET_KEY=sk_live_...
STRIPE_WEBHOOK_SECRET=whsec_...

# Test / Sandbox mode (Local & Dev)
STRIPE_TEST_SECRET_KEY=sk_test_...
STRIPE_TEST_WEBHOOK_SECRET=whsec_...

# --- Razorpay ---
# Live mode (Production)
RAZORPAY_KEY_ID=rzp_live_...
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...

# Test / Sandbox mode (Local & Dev)
RAZORPAY_TEST_KEY_ID=rzp_test_...
RAZORPAY_TEST_KEY_SECRET=...
RAZORPAY_TEST_WEBHOOK_SECRET=...
```

### Important `.env` Precedence Note (Local Development)

`serverless.yml` has `useDotenv: true` and `stage: ${opt:stage, 'dev'}`:
- Running `npm run dev` loads **`.env.dev` before `.env`** (so `FRONTEND_URL` and webhook secrets come from `.env.dev`).
- Running **`npm run dev:local`** preloads **`.env.local`** first (`DOTENV_CONFIG_PATH=.env.local`), keeping local redirects (`http://localhost:3000`) and local webhook secrets completely isolated from `.env.dev`.

Always use **`npm run dev:local`** for local payment & webhook testing.

---

## 3. Stripe Setup & Local Testing

### 3.1 Account & Credentials
1. Create a Stripe account at [https://dashboard.stripe.com](https://dashboard.stripe.com) (free to create and test; transaction fees apply only to live charges).
2. Switch the dashboard toggle to **Test mode** (Sandbox).
3. Go to **Developers → API keys** and copy the **Secret key** (`sk_test_...`).
4. Go to **Settings → Billing → Customer portal** (in Test mode) and click **Save changes** once to activate the default Billing Portal configuration (required for the *"Manage in Stripe Portal"* button on `/profile`).
5. Add `STRIPE_TEST_SECRET_KEY=sk_test_...` to `resumeBuilderBackend/.env.local`.

### 3.2 Local Webhook Forwarding (Stripe CLI)
1. Install and log in to Stripe CLI:
   ```bash
   brew install stripe/stripe-cli/stripe
   stripe login
   ```
2. Start local forwarding (explicit `--events` flag is required on newer Stripe CLI versions):
   ```bash
   stripe listen \
     --events checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.paid,invoice.payment_failed,charge.refunded \
     --forward-to http://localhost:3001/webhooks/stripe
   ```
3. Copy the printed signing secret (`whsec_...`) into `STRIPE_TEST_WEBHOOK_SECRET` in `resumeBuilderBackend/.env.local`, then restart `npm run dev:local`.

### 3.3 Admin Configuration & Verification
1. Open `http://localhost:3000/admin/billing` → **Gateways & Controls**:
   - Confirm **Environment Mode** = `Test / Sandbox Mode`.
   - Click **Test Connection** on the Stripe card → verify `Connection OK (Test mode)`.
   - Turn **Master Billing Switch** = **ON** and **Stripe** = **ON**.
2. Open `http://localhost:3000/admin/plans` → **Configure Plan (Pro)**:
   - Confirm Monthly/Yearly USD pricing (`$9` / `$79`).
   - Click **Auto-Create** for **Stripe Monthly** and **Stripe Yearly**, then **Validate** both.
3. Test end-to-end on `http://localhost:3000/pricing`:
   - Select **Stripe (USD)** → **Upgrade with Stripe**.
   - Pay with test card `4242 4242 4242 4242` (any future expiry, any 3-digit CVC).
   - Verify redirect returns to `http://localhost:3000/pricing?checkout=success&provider=stripe&session_id=...` and shows *"Payment confirmed!"*.
   - Verify in `/profile`: **Pro** plan active, **Manage in Stripe Portal** opens Stripe Portal, receipt link works.
   - Verify in `/admin/billing`:
     - **Subscriptions**: 1 `active` Stripe subscription (`Sync`, `Cancel` at period end, `Cancel Now`).
     - **Payments & Refunds**: exactly **1** `succeeded` payment row (no duplicate between `invoice.paid` and `checkout.session.completed`), partial & full refunds succeed and record `re_...`.
     - **Webhook Events**: all Stripe events marked `processed`.

---

## 4. Razorpay Setup & Local Testing

### 4.1 Account, API Keys & Recurring Methods
1. Create a Razorpay account at [https://dashboard.razorpay.com](https://dashboard.razorpay.com) (free for Test Mode).
2. Switch the top toggle to **Test Mode**.
3. Go to **Account & Settings → API Keys → Generate Test Key**:
   - Copy **Key ID** (`rzp_test_...`) and **Key Secret**.
4. **CRITICAL — Enable Recurring Payment Methods**:
   - Open left sidebar → **Payment Products → Subscriptions → Payment method settings** (or **Settings**).
   - Turn **ON**:
     - **Card Recurring**
     - **UPI Autopay** (click **Request** if disabled, then toggle ON)
     - **eMandate**
   - *Skipping this causes Razorpay Checkout.js to show `"No appropriate payment method found"` because `/v1/preferences` returns `subscription: { card: false, upi: false, emandate: false }`.*
5. Add to `resumeBuilderBackend/.env.local` and restart `npm run dev:local`:
   ```env
   RAZORPAY_TEST_KEY_ID=rzp_test_...
   RAZORPAY_TEST_KEY_SECRET=...
   RAZORPAY_TEST_WEBHOOK_SECRET=whsec_rzp_local_test_secret_...
   ```

### 4.2 Admin Plan Sync & Gateway Enable
1. Open `http://localhost:3000/admin/billing` → **Gateways & Controls**:
   - Click **Test Connection** on the Razorpay card → verify `Connection OK (Test mode)`.
   - Flip **Razorpay** toggle **ON**.
2. Open `http://localhost:3000/admin/plans` → **Configure Plan (Pro)**:
   - Under **Regional Pricing**, enter **INR Monthly** (e.g. `499`) and **INR Yearly** (e.g. `3999`).
   - Click **Auto-Create** for **Razorpay Monthly** and **Razorpay Yearly** (unsaved INR pricing is auto-saved before creating the Razorpay plan).
   - Click **Validate** on both to confirm active INR plans (`plan_...`).

### 4.3 Local Webhook Tunnel (ngrok)
Unlike Stripe, Razorpay has no local CLI forwarder, so expose `localhost:3001` via **ngrok**:
1. Install and authenticate ngrok:
   ```bash
   brew install ngrok
   ngrok config add-authtoken <YOUR_NGROK_AUTHTOKEN>
   ```
2. Start the tunnel (pass `http://localhost:3001` so it connects to IPv6 `[::1]:3001`):
   ```bash
   ngrok http http://localhost:3001
   ```
3. Verify `curl https://<your-ngrok-domain>/health` returns `200 OK`.
4. In **Razorpay Dashboard (Test Mode) → Account & Settings → Webhooks → + Add New Webhook**:
   - **Webhook URL**: `https://<your-ngrok-domain>/webhooks/razorpay`
   - **Secret**: exact value of `RAZORPAY_TEST_WEBHOOK_SECRET` from `resumeBuilderBackend/.env.local`
   - **Active Events** (select all 13):
     - `subscription.authenticated`
     - `subscription.activated`
     - `subscription.charged`
     - `subscription.pending`
     - `subscription.halted`
     - `subscription.cancelled`
     - `subscription.completed`
     - `subscription.paused`
     - `subscription.resumed`
     - `payment.captured`
     - `payment.failed`
     - `refund.created`
     - `refund.processed`

### 4.4 Razorpay Recurring Test Instruments & Verification
1. Open `http://localhost:3000/pricing` → switch to **Razorpay (INR / UPI)** → **Upgrade with Razorpay**.
2. Pay using Razorpay's **recurring-eligible** test instruments (standard one-time test cards are rejected for subscriptions):
   - **Visa Domestic Recurring Card**: `4718 6091 0820 4366` (any future expiry, any 3-digit CVV, any 4–10 digit OTP).
   - **UPI AutoPay**: `success@razorpay` (note: Test Mode UPI QR cannot be scanned by live GPay/PhonePe apps; Razorpay simulates sandbox approval automatically).
3. Verify:
   - Immediate activation via `POST /billing/razorpay/verify` (HMAC-SHA256 signature verified).
   - **Webhook Events** tab in `/admin/billing`: `payment.captured`, `subscription.charged`, `subscription.authenticated`, `subscription.activated`, and `subscription.cancelled` all show **`processed`**.
   - **Payments & Refunds** tab: exactly **1** `succeeded` INR row per checkout (no duplicates between `/verify` and webhooks).
   - **Subscriptions** tab: `Cancel` immediately revokes tier back to `free` and cancels on Razorpay.
   - *(Test Mode refund note: new/KYC-pending Razorpay Test accounts start with `balance: 0` / `Collected Amount: ₹0`, causing even Razorpay's own Dashboard to return `"Invalid request"` on refunds. Refunds work automatically once the account has positive balance or refund credits.)*

---

## 5. Deploying to Dev Environment (`dev.resumebuildr.org` / `dev-api.resumebuildr.org`)

Follow these exact steps when promoting `feat/payment-gateway-billing` to `dev`:

### Step 1: Database Migration & Seed (Dev Supabase)
Ensure `DIRECT_URL` (`:5432`) points to `resumebuildr-dev` in `resumeBuilderBackend/.env.dev`:
```bash
cd resumeBuilderBackend
npx prisma migrate deploy
npm run prisma:seed
```
*(Migration `20261229140000_add_payment_gateway_support` is idempotent and safe if already applied.)*

### Step 2: Configure `.env.dev` Credentials
Verify `resumeBuilderBackend/.env.dev` contains:
```env
FRONTEND_URL=https://dev.resumebuildr.org

STRIPE_TEST_SECRET_KEY=sk_test_...
STRIPE_TEST_WEBHOOK_SECRET=whsec_...        # from Step 4 below

RAZORPAY_TEST_KEY_ID=rzp_test_...
RAZORPAY_TEST_KEY_SECRET=...
RAZORPAY_TEST_WEBHOOK_SECRET=...            # strong secret matching Step 4 below
```

### Step 3: Deploy Backend & Frontend to Dev
```bash
# Backend (AWS ap-south-1, stage=dev -> https://dev-api.resumebuildr.org)
cd resumeBuilderBackend
npm run deploy:dev
```
Confirm the Serverless deploy output lists:
- `ANY https://dev-api.resumebuildr.org/billing/{proxy+}`
- `POST https://dev-api.resumebuildr.org/webhooks/stripe`
- `POST https://dev-api.resumebuildr.org/webhooks/razorpay`

Merge/push frontend `dev` branch so Cloudflare Workers builds `resumebuilderfrontend-dev` (`https://dev.resumebuildr.org`) with `VITE_API_URL=https://dev-api.resumebuildr.org`.

### Step 4: Register Dev Webhook Endpoints
1. **Stripe Dashboard (Test Mode) → Developers → Webhooks → Add destination / endpoint**:
   - **URL**: `https://dev-api.resumebuildr.org/webhooks/stripe`
   - **Events**: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `charge.refunded`
   - Copy the new signing secret (`whsec_...`) into `STRIPE_TEST_WEBHOOK_SECRET` in `.env.dev` and re-run `npm run deploy:dev` so `billingWebhooks` Lambda picks it up.
2. **Razorpay Dashboard (Test Mode) → Account & Settings → Webhooks**:
   - **Delete** the temporary `ngrok` webhook from local testing.
   - **Add New Webhook**:
     - **URL**: `https://dev-api.resumebuildr.org/webhooks/razorpay`
     - **Secret**: exact `RAZORPAY_TEST_WEBHOOK_SECRET` from `.env.dev`
     - **Events**: all 13 events listed in Section 4.3.

### Step 5: Dev Smoke Test
1. Open `https://dev.resumebuildr.org/admin/billing` → confirm **Environment Mode** = `Test / Sandbox Mode`, click **Test Connection** on both **Stripe** and **Razorpay** → both green.
2. Open `https://dev.resumebuildr.org/admin/plans` → **Validate** all 4 provider IDs (`stripeMonthly`, `stripeYearly`, `razorpayMonthly`, `razorpayYearly`).
3. Run 1 Stripe test checkout + cancel + refund and 1 Razorpay test checkout + cancel on `https://dev.resumebuildr.org/pricing`.
4. Confirm all events appear as `processed` in **Webhook Events**.

---

## 6. Deploying to Production (`resumebuildr.org` / `api.resumebuildr.org`)

> **WARNING**: Never reuse Test Mode keys, Test webhook secrets, or Test Price/Plan IDs in Production. Stripe and Razorpay Live environments are completely separate from Test environments.

### Step 1: Gateway Live Account Readiness
- **Stripe (Live Mode)**:
  1. Complete business activation & bank payout setup.
  2. Switch dashboard toggle to **Live mode**.
  3. Activate **Settings → Billing → Customer portal** in Live mode and click **Save changes**.
  4. Generate a Live secret key (`sk_live_...`) — ideally a Restricted Key with permissions for Customers, Checkout Sessions, Subscriptions, Invoices, Refunds, Products/Prices, and Billing Portal, or a standard `sk_live_...` key.
- **Razorpay (Live Mode)**:
  1. Complete full KYC & website verification (ensure `https://resumebuildr.org`, `/terms`, and `/privacy-policy` are live and match your Razorpay business details).
  2. Switch dashboard toggle to **Live Mode**.
  3. Go to **Subscriptions → Payment method settings** and verify **Card Recurring**, **UPI Autopay**, and **eMandate** are activated in Live Mode.
  4. Go to **Account & Settings → API Keys → Generate Live Key** → copy `rzp_live_...` and Live Key Secret.

### Step 2: Production Database Migration & RLS Verification
Point `DATABASE_URL` and `DIRECT_URL` (`:5432`) to Production Supabase:
```bash
cd resumeBuilderBackend
npx prisma migrate deploy
npm run prisma:seed
```
Verify in Production Supabase:
- All 6 tables (`users`, `subscriptions`, `payments`, `subscription_plans`, `system_settings`, `webhook_events`) have **Row Level Security enabled** (`rowsecurity = true`).
- `billing_enabled` defaults to `false` until you finish Step 6 below (so users never see half-configured checkout).

### Step 3: Configure Production Secrets & Deploy
Set Production credentials in `.env.production` (or inject via CI/CD from AWS Secrets Manager — never commit `.env.production`):
```env
FRONTEND_URL=https://resumebuildr.org

# Live keys ONLY (leave *_TEST_* empty in prod)
STRIPE_SECRET_KEY=sk_live_...
STRIPE_WEBHOOK_SECRET=whsec_...          # from Step 4 below

RAZORPAY_KEY_ID=rzp_live_...
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...              # strong random secret matching Step 4 below
```

Deploy backend & frontend:
```bash
cd resumeBuilderBackend
npm run deploy:prod
```
Deploy `main` branch to Cloudflare Workers (`resumebuilderfrontend` → `https://resumebuildr.org` pointing to `VITE_API_URL=https://api.resumebuildr.org`).

### Step 4: Register Production Live Webhooks
1. **Stripe Dashboard (Live Mode) → Developers → Webhooks → Add endpoint**:
   - **URL**: `https://api.resumebuildr.org/webhooks/stripe`
   - **Events**: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `charge.refunded`
   - Copy the Live signing secret (`whsec_...`) → update `STRIPE_WEBHOOK_SECRET` in Production Lambda env / `.env.production` → redeploy `npm run deploy:prod`.
2. **Razorpay Dashboard (Live Mode) → Account & Settings → Webhooks → + Add New Webhook**:
   - **URL**: `https://api.resumebuildr.org/webhooks/razorpay`
   - **Secret**: exact `RAZORPAY_WEBHOOK_SECRET` set in Production
   - **Active Events**: all 13 events listed in Section 4.3.

### Step 5: Switch Production Admin Panel to Live Mode & Create Live Plan IDs
1. Open `https://resumebuildr.org/admin/billing` → **Gateways & Controls**:
   - Keep **Master Billing Switch** = **OFF** while setting up.
   - Change **Environment Mode** → **`Live Production Mode`**.
   - Click **Test Connection** on **Stripe** → confirm `Connected to Stripe (Live mode)`.
   - Click **Test Connection** on **Razorpay** → confirm `Connected to Razorpay (Live mode)`.
2. Open `https://resumebuildr.org/admin/plans` → **Configure Plan (Pro)**:
   - Confirm final Production prices for **USD** (`Monthly` / `Yearly`) and **INR** (`Monthly` / `Yearly`).
   - Clear any stale test IDs if present, then click **Auto-Create** for all 4 Live IDs:
     - **Stripe Monthly** (`price_...` in Live Stripe)
     - **Stripe Yearly** (`price_...` in Live Stripe)
     - **Razorpay Monthly** (`plan_...` in Live Razorpay)
     - **Razorpay Yearly** (`plan_...` in Live Razorpay)
   - Click **Validate** on all 4 and click **Save Plan**.

### Step 6: Go Live & Production Verification
1. Open `https://resumebuildr.org/admin/billing`:
   - Configure **Default Gateway**, **Free Trial Days**, **Cancel at Period End**, and **Self-Service Plan Switching**.
   - Turn **ON** **Stripe**, **Razorpay** (or only the gateway(s) you want live), and **Master Billing Switch**.
2. Verify `GET https://api.resumebuildr.org/config/public`:
   - `billing.enabled === true`
   - `billing.mode === "live"`
   - `billing.gateways.stripe.available === true` / `razorpay.available === true`
3. Run a real low-cost live verification (or test with an internal account):
   - Subscribe → verify `200` webhooks in **Webhook Events** → verify `Pro` tier unlocks → test Stripe Portal → cancel subscription → issue refund from `/admin/billing` → verify refund settles.
4. Keep **Master Billing Switch** and individual **Stripe / Razorpay** toggles in mind as instant kill switches — turning a gateway OFF immediately hides it from `/pricing` and blocks new checkouts while keeping existing webhooks, cancellations, and refunds operational.

---

## 7. Troubleshooting Quick Reference

| Symptom / Error | Root Cause | Fix |
| :--- | :--- | :--- |
| Stripe checkout redirects to `dev.resumebuildr.org` when testing locally | Running `npm run dev` loads `.env.dev` before `.env` | Run `npm run dev:local` with `FRONTEND_URL=http://localhost:3000` in `.env.local`. |
| `stripe listen` fails with *"must specify events to forward"* | Newer Stripe CLI requires explicit event flags | Pass `--events checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.paid,invoice.payment_failed,charge.refunded`. |
| `400 INVALID_WEBHOOK_SIGNATURE` on `/webhooks/razorpay` | Secret in Razorpay Dashboard doesn't match `RAZORPAY_TEST_WEBHOOK_SECRET` (test) or `RAZORPAY_WEBHOOK_SECRET` (live) loaded by backend | Verify exact secret in `.env.local` / Lambda env matches Razorpay Dashboard → Webhooks → Secret and restart backend. |
| Razorpay Checkout modal says *"No appropriate payment method found"* | Recurring payment methods are disabled on the Razorpay merchant account (`/v1/preferences` returns `card: false, upi: false, emandate: false`) | Enable **Card Recurring**, **UPI Autopay**, and **eMandate** under **Razorpay Dashboard → Subscriptions → Payment method settings**. |
| Razorpay says *"This card is not eligible for recurring payments"* | Used a one-time Indian test card instead of a recurring test card | Use `4718 6091 0820 4366` (Visa Domestic Recurring) or UPI `success@razorpay`. |
| `400 REGIONAL_PRICE_REQUIRED` on Razorpay Auto-Create | Plan has no positive INR price under Regional Pricing | Enter INR Monthly & Yearly prices in `/admin/plans` → Configure Plan before clicking **Auto-Create**. |
| Razorpay refund fails with `400 Razorpay: invalid request sent` in Test Mode | Razorpay Test account ledger has `balance: 0` / `Collected Amount: ₹0` (`GET /v1/balance`) | Expected on new/KYC-pending Test accounts with zero test balance; refunds succeed once test/live balance or refund credits are positive. |
| `409 ALREADY_SUBSCRIBED` when testing a second checkout | User still has an `active` or `trialing` subscription (even if `cancel_at_period_end = true`) | Cancel the existing subscription immediately from `/admin/billing` → Subscriptions → **Cancel Now**, or use another test account. |
| Stripe Billing Portal returns *"No configuration provided"* | Default Customer Portal settings were never saved in Stripe Dashboard | Open Stripe Dashboard → **Settings → Billing → Customer portal** (in the matching Test/Live mode) and click **Save changes**. |
| `Mode Mismatch` badge in `/admin/billing` | Live key configured while `payment_mode = "test"`, or test key configured while `payment_mode = "live"` | Supply matching `sk_test_`/`rzp_test_` keys for `test` mode and `sk_live_`/`rzp_live_` keys for `live` mode. |
