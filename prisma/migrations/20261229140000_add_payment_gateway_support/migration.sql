-- Add payment gateway support: regional pricing, cancellation tracking, refund/invoice fields, and webhook idempotency log

-- AlterTable: subscriptions
ALTER TABLE "subscriptions"
  ADD COLUMN IF NOT EXISTS "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "metadata" JSONB NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS "subscriptions_provider_provider_subscription_id_idx"
  ON "subscriptions"("provider", "provider_subscription_id");

-- AlterTable: payments
ALTER TABLE "payments"
  ADD COLUMN IF NOT EXISTS "refunded_amount" DECIMAL(10, 2),
  ADD COLUMN IF NOT EXISTS "provider_refund_id" TEXT,
  ADD COLUMN IF NOT EXISTS "failure_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "invoice_url" TEXT;

CREATE INDEX IF NOT EXISTS "payments_provider_created_at_idx"
  ON "payments"("provider", "created_at");

-- AlterTable: subscription_plans
ALTER TABLE "subscription_plans"
  ADD COLUMN IF NOT EXISTS "regional_pricing" JSONB NOT NULL DEFAULT '{}';

-- CreateTable: webhook_events
CREATE TABLE IF NOT EXISTS "webhook_events" (
  "id" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "event_id" TEXT NOT NULL,
  "event_type" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'received',
  "payload" JSONB NOT NULL,
  "error_message" TEXT,
  "processed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "webhook_events_provider_event_id_key"
  ON "webhook_events"("provider", "event_id");

CREATE INDEX IF NOT EXISTS "webhook_events_provider_status_idx"
  ON "webhook_events"("provider", "status");

CREATE INDEX IF NOT EXISTS "webhook_events_created_at_idx"
  ON "webhook_events"("created_at");
