import crypto from 'crypto';
import Razorpay from 'razorpay';
import { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { AppError, BadRequestError } from '../../utils/errors';
import { logger } from '../../utils/logger';
import {
  BillingCycle,
  GatewayConnectionTestResult,
  PaymentMode,
} from '../../types/billing.types';
import { resolveRazorpayCredentials } from './gateway-config.service';

export interface RazorpayUserRef {
  id: string;
  email: string;
  fullName?: string | null;
  providerCustomerIds?: unknown;
}

export interface RazorpaySubscriptionRecord {
  id: string;
  plan_id: string;
  status: string;
  current_start?: number | null;
  current_end?: number | null;
  charge_at?: number | null;
  start_at?: number | null;
  end_at?: number | null;
  ended_at?: number | null;
  paid_count?: number;
  notes?: Record<string, string> | unknown[];
  short_url?: string;
}

export interface RazorpayPaymentRecord {
  id: string;
  amount: number;
  currency: string;
  status: string;
  method?: string;
  invoice_id?: string | null;
  error_description?: string | null;
  created_at?: number;
  notes?: Record<string, string> | unknown[];
}

export function mapRazorpaySubscriptionStatus(status: string): string {
  switch (status) {
    case 'active':
    case 'authenticated':
      return 'active';
    case 'created':
      return 'pending';
    case 'pending':
      return 'past_due';
    case 'halted':
      return 'halted';
    case 'cancelled':
      return 'cancelled';
    case 'completed':
    case 'expired':
      return 'expired';
    case 'paused':
      return 'paused';
    default:
      return status;
  }
}

function timingSafeHexEqual(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractRazorpayErrorMessage(err: unknown, fallback: string): {
  statusCode: number;
  code: string;
  message: string;
} {
  if (err instanceof AppError) {
    return { statusCode: err.statusCode, code: err.code || 'RAZORPAY_ERROR', message: err.message };
  }
  if (err instanceof Error) {
    return { statusCode: 502, code: 'RAZORPAY_API_ERROR', message: err.message || fallback };
  }
  if (err && typeof err === 'object') {
    const obj = err as {
      statusCode?: number;
      error?: { code?: string; description?: string; reason?: string };
      description?: string;
      message?: string;
    };
    const rawStatus = typeof obj.statusCode === 'number' ? obj.statusCode : 502;
    const statusCode = rawStatus >= 400 && rawStatus < 500 ? rawStatus : 502;
    const code = obj.error?.code || 'RAZORPAY_API_ERROR';
    const message =
      obj.error?.description || obj.description || obj.message || obj.error?.reason || fallback;
    return { statusCode, code, message };
  }
  return { statusCode: 502, code: 'RAZORPAY_API_ERROR', message: fallback };
}

function throwRazorpayError(err: unknown, fallback: string): never {
  if (err instanceof AppError) throw err;
  const parsed = extractRazorpayErrorMessage(err, fallback);
  logger.error('Razorpay API error', {
    statusCode: parsed.statusCode,
    code: parsed.code,
    message: parsed.message,
  });
  throw new AppError(
    parsed.statusCode === 429 ? 429 : parsed.statusCode >= 500 ? 502 : parsed.statusCode,
    fallback,
    parsed.statusCode === 429 ? 'GATEWAY_RATE_LIMITED' : 'RAZORPAY_API_ERROR'
  );
}

export class RazorpayProvider {
  getClient(mode: PaymentMode): { client: Razorpay; keyId: string; keySecret: string } {
    const creds = resolveRazorpayCredentials(mode);
    if (!creds.keyId || !creds.keySecret || creds.modeMismatch) {
      logger.error('Razorpay credentials misconfigured', { mode, issues: creds.issues });
      throw new AppError(
        503,
        'Razorpay payments are temporarily unavailable. Please try again later.',
        'RAZORPAY_NOT_CONFIGURED'
      );
    }

    const client = new Razorpay({
      key_id: creds.keyId,
      key_secret: creds.keySecret,
    });

    return { client, keyId: creds.keyId, keySecret: creds.keySecret };
  }

  async testConnection(mode: PaymentMode): Promise<GatewayConnectionTestResult> {
    const started = Date.now();
    const creds = resolveRazorpayCredentials(mode);
    if (!creds.keyId || !creds.keySecret || creds.modeMismatch) {
      return {
        provider: 'razorpay',
        mode,
        ok: false,
        latencyMs: Date.now() - started,
        message: creds.issues[0] || 'Razorpay credentials are not configured.',
      };
    }

    try {
      const client = new Razorpay({
        key_id: creds.keyId,
        key_secret: creds.keySecret,
      });
      const plans = (await client.plans.all({ count: 1 })) as unknown as {
        count?: number | string;
      };
      const isLive = creds.keyId.startsWith('rzp_live_');
      return {
        provider: 'razorpay',
        mode,
        ok: true,
        latencyMs: Date.now() - started,
        message: `Connected to Razorpay (${isLive ? 'Live' : 'Test'} mode).`,
        details: {
          livemode: isLive,
          samplePlansReturned: Number(plans?.count ?? 0),
        },
      };
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err && 'error' in err
            ? String((err as { error?: { description?: string } }).error?.description || 'Razorpay API error')
            : 'Razorpay connection failed.';
      return {
        provider: 'razorpay',
        mode,
        ok: false,
        latencyMs: Date.now() - started,
        message: msg,
      };
    }
  }

  async ensureCustomer(mode: PaymentMode, user: RazorpayUserRef): Promise<string> {
    const existingMap = (
      user.providerCustomerIds && typeof user.providerCustomerIds === 'object'
        ? user.providerCustomerIds
        : {}
    ) as Record<string, string | undefined>;

    if (existingMap.razorpay) {
      return existingMap.razorpay;
    }

    const { client } = this.getClient(mode);
    let customer: { id: string };
    try {
      customer = (await client.customers.create({
        name: user.fullName || user.email.split('@')[0],
        email: user.email,
        fail_existing: 0,
        notes: {
          userId: user.id,
        },
      })) as { id: string };
    } catch (err) {
      throwRazorpayError(err, 'Failed to create Razorpay customer');
    }

    await prisma.user.update({
      where: { id: user.id },
      data: {
        providerCustomerIds: {
          ...existingMap,
          razorpay: customer.id,
        } as Prisma.InputJsonValue,
      },
    });

    return customer.id;
  }

  async createSubscription(params: {
    mode: PaymentMode;
    planId: string;
    userId: string;
    planSlug: string;
    billingCycle: BillingCycle;
    trialDays?: number;
  }): Promise<{ subscriptionId: string; keyId: string; shortUrl?: string }> {
    const { client, keyId } = this.getClient(params.mode);

    const payload: Record<string, unknown> = {
      plan_id: params.planId,
      customer_notify: 1,
      quantity: 1,
      total_count: params.billingCycle === 'yearly' ? 10 : 120,
      notes: {
        userId: params.userId,
        planSlug: params.planSlug,
        billingCycle: params.billingCycle,
      },
    };

    if (params.trialDays && params.trialDays > 0) {
      payload.start_at = Math.floor(Date.now() / 1000) + params.trialDays * 24 * 60 * 60;
    }

    try {
      const subscription = (await client.subscriptions.create(
        payload as unknown as Parameters<typeof client.subscriptions.create>[0]
      )) as unknown as RazorpaySubscriptionRecord;

      return {
        subscriptionId: subscription.id,
        keyId,
        shortUrl: subscription.short_url,
      };
    } catch (err) {
      throwRazorpayError(err, 'Failed to create Razorpay subscription');
    }
  }

  verifyPaymentSignature(params: {
    mode: PaymentMode;
    razorpayPaymentId: string;
    razorpaySubscriptionId: string;
    razorpaySignature: string;
  }): boolean {
    const { keySecret } = this.getClient(params.mode);
    const expected = crypto
      .createHmac('sha256', keySecret)
      .update(`${params.razorpayPaymentId}|${params.razorpaySubscriptionId}`)
      .digest('hex');

    return timingSafeHexEqual(expected, params.razorpaySignature);
  }

  async fetchSubscription(
    mode: PaymentMode,
    providerSubscriptionId: string
  ): Promise<RazorpaySubscriptionRecord> {
    const { client } = this.getClient(mode);
    try {
      return (await client.subscriptions.fetch(
        providerSubscriptionId
      )) as unknown as RazorpaySubscriptionRecord;
    } catch (err) {
      throwRazorpayError(err, 'Failed to fetch Razorpay subscription');
    }
  }

  async fetchPayment(mode: PaymentMode, providerPaymentId: string): Promise<RazorpayPaymentRecord> {
    const { client } = this.getClient(mode);
    try {
      return (await client.payments.fetch(providerPaymentId)) as unknown as RazorpayPaymentRecord;
    } catch (err) {
      throwRazorpayError(err, 'Failed to fetch Razorpay payment');
    }
  }

  async cancelSubscription(
    mode: PaymentMode,
    providerSubscriptionId: string,
    atPeriodEnd: boolean
  ): Promise<RazorpaySubscriptionRecord> {
    const { client } = this.getClient(mode);
    try {
      return (await client.subscriptions.cancel(
        providerSubscriptionId,
        atPeriodEnd
      )) as unknown as RazorpaySubscriptionRecord;
    } catch (err) {
      throwRazorpayError(err, 'Failed to cancel Razorpay subscription');
    }
  }

  async refundPayment(params: {
    mode: PaymentMode;
    providerPaymentId: string;
    amountMinorUnits?: number;
    reason?: string;
  }): Promise<{ refundId: string; amount: number; currency: string; status: string }> {
    const { client } = this.getClient(params.mode);
    const refundPayload: Record<string, unknown> = {};
    if (params.amountMinorUnits !== undefined) {
      refundPayload.amount = Math.round(params.amountMinorUnits);
    }
    if (params.reason) {
      refundPayload.notes = { reason: params.reason };
    }

    try {
      const refund = (await client.payments.refund(
        params.providerPaymentId,
        refundPayload as Parameters<typeof client.payments.refund>[1]
      )) as unknown as { id: string; amount: number; currency?: string; status?: string };

      return {
        refundId: refund.id,
        amount: refund.amount / 100,
        currency: (refund.currency || 'INR').toUpperCase(),
        status: refund.status || 'processed',
      };
    } catch (err) {
      throwRazorpayError(err, 'Failed to issue Razorpay refund');
    }
  }

  async validateOrCreatePlan(params: {
    mode: PaymentMode;
    existingPlanId?: string | null;
    planSlug: string;
    planName: string;
    billingCycle: BillingCycle;
    amount: number;
    currency: string;
    createIfMissing: boolean;
  }): Promise<{ valid: boolean; planId: string | null; created: boolean; message: string }> {
    const { client } = this.getClient(params.mode);

    if (params.existingPlanId && !params.createIfMissing) {
      try {
        const plan = (await client.plans.fetch(params.existingPlanId)) as unknown as {
          id: string;
          period?: string;
          item?: { amount?: number; currency?: string };
        };
        return {
          valid: Boolean(plan?.id),
          planId: plan.id,
          created: false,
          message: `Verified Razorpay plan ${plan.id} (${((plan.item?.amount || 0) / 100).toFixed(2)} ${(plan.item?.currency || params.currency).toUpperCase()}/${plan.period || params.billingCycle}).`,
        };
      } catch (err) {
        throwRazorpayError(err, 'Failed to validate Razorpay plan');
      }
    }

    if (!params.createIfMissing) {
      return {
        valid: false,
        planId: null,
        created: false,
        message: 'No Razorpay Plan ID configured on this plan.',
      };
    }

    if (params.amount <= 0) {
      throw new BadRequestError('Cannot create a Razorpay plan with amount <= 0');
    }

    try {
      const created = (await client.plans.create({
        period: params.billingCycle === 'yearly' ? 'yearly' : 'monthly',
        interval: 1,
        item: {
          name: `${params.planName} (${params.billingCycle})`,
          amount: Math.round(params.amount * 100),
          currency: params.currency.toUpperCase(),
          description: `ResumeBuildr ${params.planName} ${params.billingCycle} subscription`,
        },
        notes: {
          planSlug: params.planSlug,
          billingCycle: params.billingCycle,
        },
      })) as unknown as { id: string };

      return {
        valid: true,
        planId: created.id,
        created: true,
        message: `Created Razorpay plan ${created.id} (${params.amount} ${params.currency.toUpperCase()}/${params.billingCycle}).`,
      };
    } catch (err) {
      throwRazorpayError(err, 'Failed to create Razorpay plan');
    }
  }

  verifyWebhookSignature(mode: PaymentMode, rawBody: Buffer | string, signatureHeader: string): boolean {
    const creds = resolveRazorpayCredentials(mode);
    if (!creds.webhookSecret) {
      throw new AppError(
        503,
        'Razorpay webhook secret is not configured.',
        'RAZORPAY_WEBHOOK_NOT_CONFIGURED'
      );
    }

    const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
    const expected = crypto.createHmac('sha256', creds.webhookSecret).update(bodyStr).digest('hex');
    return timingSafeHexEqual(expected, signatureHeader);
  }
}

export const razorpayProvider = new RazorpayProvider();
