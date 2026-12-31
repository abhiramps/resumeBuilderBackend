import Stripe from 'stripe';
import { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { AppError, BadRequestError } from '../../utils/errors';
import { logger } from '../../utils/logger';
import {
  BillingCycle,
  GatewayConnectionTestResult,
  PaymentMode,
} from '../../types/billing.types';
import { resolveStripeCredentials } from './gateway-config.service';

export interface StripeUserRef {
  id: string;
  email: string;
  fullName?: string | null;
  stripeCustomerId?: string | null;
  providerCustomerIds?: unknown;
}

export interface StripeSubscriptionPeriodInfo {
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  trialStart: Date | null;
  trialEnd: Date | null;
}

export function extractStripeSubscriptionPeriods(
  sub: Stripe.Subscription
): StripeSubscriptionPeriodInfo {
  const raw = sub as unknown as Record<string, unknown>;
  const firstItem = sub.items?.data?.[0] as unknown as Record<string, unknown> | undefined;

  const startSec =
    (typeof raw.current_period_start === 'number' ? raw.current_period_start : null) ??
    (typeof firstItem?.current_period_start === 'number' ? firstItem.current_period_start : null) ??
    sub.start_date ??
    sub.created ??
    Math.floor(Date.now() / 1000);

  const endSec =
    (typeof raw.current_period_end === 'number' ? raw.current_period_end : null) ??
    (typeof firstItem?.current_period_end === 'number' ? firstItem.current_period_end : null) ??
    startSec + 30 * 24 * 60 * 60;

  return {
    currentPeriodStart: new Date(startSec * 1000),
    currentPeriodEnd: new Date(endSec * 1000),
    trialStart: sub.trial_start ? new Date(sub.trial_start * 1000) : null,
    trialEnd: sub.trial_end ? new Date(sub.trial_end * 1000) : null,
  };
}

export function mapStripeSubscriptionStatus(status: string): string {
  switch (status) {
    case 'active':
      return 'active';
    case 'trialing':
      return 'trialing';
    case 'past_due':
    case 'unpaid':
      return 'past_due';
    case 'canceled':
      return 'cancelled';
    case 'incomplete_expired':
      return 'expired';
    case 'incomplete':
      return 'pending';
    case 'paused':
      return 'paused';
    default:
      return status;
  }
}

function throwStripeError(err: unknown, fallback: string): never {
  if (err instanceof AppError) throw err;
  const stripeErr = err as {
    type?: string;
    code?: string;
    statusCode?: number;
    message?: string;
  };
  logger.error('Stripe API error', {
    type: stripeErr?.type,
    code: stripeErr?.code,
    statusCode: stripeErr?.statusCode,
    message: stripeErr?.message,
  });

  if (stripeErr?.type === 'StripeCardError') {
    throw new AppError(
      402,
      stripeErr.message || 'Your card was declined. Please try another payment method.',
      'PAYMENT_DECLINED'
    );
  }
  if (stripeErr?.type === 'StripeRateLimitError' || stripeErr?.statusCode === 429) {
    throw new AppError(
      429,
      'Payment provider is busy. Please wait a moment and try again.',
      'GATEWAY_RATE_LIMITED'
    );
  }
  if (stripeErr?.type === 'StripeInvalidRequestError') {
    throw new AppError(400, fallback, 'STRIPE_INVALID_REQUEST');
  }
  if (stripeErr?.type === 'StripeConnectionError') {
    throw new AppError(
      503,
      'Unable to reach Stripe right now. Please try again in a moment.',
      'STRIPE_UNAVAILABLE'
    );
  }
  throw new AppError(502, fallback, 'STRIPE_API_ERROR');
}

export class StripeProvider {
  getClient(mode: PaymentMode): Stripe {
    const creds = resolveStripeCredentials(mode);
    if (!creds.secretKey || creds.modeMismatch) {
      logger.error('Stripe credentials misconfigured', { mode, issues: creds.issues });
      throw new AppError(
        503,
        'Stripe payments are temporarily unavailable. Please try again later.',
        'STRIPE_NOT_CONFIGURED'
      );
    }
    return new Stripe(creds.secretKey);
  }

  async testConnection(mode: PaymentMode): Promise<GatewayConnectionTestResult> {
    const started = Date.now();
    const creds = resolveStripeCredentials(mode);
    if (!creds.secretKey || creds.modeMismatch) {
      return {
        provider: 'stripe',
        mode,
        ok: false,
        latencyMs: Date.now() - started,
        message: creds.issues[0] || 'Stripe credentials are not configured.',
      };
    }

    try {
      const stripe = new Stripe(creds.secretKey);
      const balance = await stripe.balance.retrieve();
      return {
        provider: 'stripe',
        mode,
        ok: true,
        latencyMs: Date.now() - started,
        message: `Connected to Stripe (${balance.livemode ? 'Live' : 'Test'} mode).`,
        details: {
          livemode: balance.livemode,
          currencies: balance.available.map((b) => b.currency.toUpperCase()),
        },
      };
    } catch (err) {
      return {
        provider: 'stripe',
        mode,
        ok: false,
        latencyMs: Date.now() - started,
        message: err instanceof Error ? err.message : 'Stripe connection failed.',
      };
    }
  }

  async ensureCustomer(mode: PaymentMode, user: StripeUserRef): Promise<string> {
    const existingMap = (
      user.providerCustomerIds && typeof user.providerCustomerIds === 'object'
        ? user.providerCustomerIds
        : {}
    ) as Record<string, string | undefined>;

    const modeKey = `stripe_${mode}`;
    const otherModeKey = `stripe_${mode === 'live' ? 'test' : 'live'}`;
    const legacyId = user.stripeCustomerId || existingMap.stripe;
    const existingId =
      existingMap[modeKey] ||
      (legacyId && existingMap[otherModeKey] !== legacyId ? legacyId : undefined);
    if (existingId) {
      return existingId;
    }

    const stripe = this.getClient(mode);
    let customer: Stripe.Customer;
    try {
      customer = await stripe.customers.create({
        email: user.email,
        name: user.fullName || undefined,
        metadata: {
          userId: user.id,
          mode,
        },
      });
    } catch (err) {
      throwStripeError(err, 'Unable to initialize Stripe billing profile. Please try again.');
    }

    await prisma.user.update({
      where: { id: user.id },
      data: {
        stripeCustomerId: customer.id,
        providerCustomerIds: {
          ...existingMap,
          stripe: customer.id,
          [modeKey]: customer.id,
        } as Prisma.InputJsonValue,
      },
    });

    return customer.id;
  }

  async createCheckoutSession(params: {
    mode: PaymentMode;
    customerId: string;
    userId: string;
    planSlug: string;
    billingCycle: BillingCycle;
    priceId: string;
    trialDays?: number;
    successUrl: string;
    cancelUrl: string;
  }): Promise<{ sessionId: string; checkoutUrl: string }> {
    const stripe = this.getClient(params.mode);
    const subscriptionData: Stripe.Checkout.SessionCreateParams.SubscriptionData = {
      metadata: {
        userId: params.userId,
        planSlug: params.planSlug,
        billingCycle: params.billingCycle,
      },
    };

    if (params.trialDays && params.trialDays > 0) {
      subscriptionData.trial_period_days = params.trialDays;
    }

    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: params.customerId,
        client_reference_id: params.userId,
        line_items: [{ price: params.priceId, quantity: 1 }],
        allow_promotion_codes: true,
        subscription_data: subscriptionData,
        metadata: {
          userId: params.userId,
          planSlug: params.planSlug,
          billingCycle: params.billingCycle,
        },
        success_url: params.successUrl,
        cancel_url: params.cancelUrl,
      });
    } catch (err) {
      throwStripeError(err, 'Could not start Stripe checkout. Please try again.');
    }

    if (!session.url) {
      throw new AppError(502, 'Stripe did not return a checkout URL', 'STRIPE_CHECKOUT_ERROR');
    }

    return {
      sessionId: session.id,
      checkoutUrl: session.url,
    };
  }

  async retrieveCheckoutSession(mode: PaymentMode, sessionId: string): Promise<Stripe.Checkout.Session> {
    const stripe = this.getClient(mode);
    try {
      return await stripe.checkout.sessions.retrieve(sessionId, {
        expand: ['subscription', 'subscription.latest_invoice', 'subscription.latest_invoice.payments'],
      });
    } catch (err) {
      throwStripeError(err, 'Could not verify your Stripe checkout session. Please try again.');
    }
  }

  async createBillingPortalSession(
    mode: PaymentMode,
    customerId: string,
    returnUrl: string
  ): Promise<{ url: string }> {
    const stripe = this.getClient(mode);
    try {
      const session = await stripe.billingPortal.sessions.create({
        customer: customerId,
        return_url: returnUrl,
      });
      return { url: session.url };
    } catch (err) {
      throwStripeError(
        err,
        'Unable to open the Stripe billing portal right now. Please try again later.'
      );
    }
  }

  async fetchSubscription(mode: PaymentMode, providerSubscriptionId: string): Promise<Stripe.Subscription> {
    const stripe = this.getClient(mode);
    try {
      return await stripe.subscriptions.retrieve(providerSubscriptionId, {
        expand: ['latest_invoice', 'latest_invoice.payments'],
      });
    } catch (err) {
      throwStripeError(err, 'Could not load subscription details from Stripe.');
    }
  }

  async cancelSubscription(
    mode: PaymentMode,
    providerSubscriptionId: string,
    atPeriodEnd: boolean
  ): Promise<Stripe.Subscription> {
    const stripe = this.getClient(mode);
    try {
      if (atPeriodEnd) {
        return await stripe.subscriptions.update(providerSubscriptionId, {
          cancel_at_period_end: true,
        });
      }
      return await stripe.subscriptions.cancel(providerSubscriptionId);
    } catch (err) {
      throwStripeError(err, 'Could not cancel your Stripe subscription. Please try again.');
    }
  }

  async resumeSubscription(
    mode: PaymentMode,
    providerSubscriptionId: string
  ): Promise<Stripe.Subscription> {
    const stripe = this.getClient(mode);
    try {
      return await stripe.subscriptions.update(providerSubscriptionId, {
        cancel_at_period_end: false,
      });
    } catch (err) {
      throwStripeError(err, 'Could not resume your Stripe subscription. Please try again.');
    }
  }

  async changeSubscriptionPlan(
    mode: PaymentMode,
    providerSubscriptionId: string,
    newPriceId: string,
    metadata: Record<string, string>
  ): Promise<Stripe.Subscription> {
    const stripe = this.getClient(mode);
    try {
      const current = await stripe.subscriptions.retrieve(providerSubscriptionId);
      const item = current.items.data[0];
      if (!item) {
        throw new BadRequestError(
          'Subscription has no active line items to update',
          'SUBSCRIPTION_ITEM_MISSING'
        );
      }

      return await stripe.subscriptions.update(providerSubscriptionId, {
        items: [{ id: item.id, price: newPriceId }],
        proration_behavior: 'create_prorations',
        cancel_at_period_end: false,
        metadata: {
          ...current.metadata,
          ...metadata,
        },
      });
    } catch (err) {
      throwStripeError(err, 'Could not switch your Stripe subscription plan. Please try again.');
    }
  }

  async resolveInvoicePaymentIds(
    mode: PaymentMode,
    invoiceId: string
  ): Promise<{ paymentIntentId: string | null; chargeId: string | null }> {
    const stripe = this.getClient(mode);
    const invoicePayments = await stripe.invoicePayments.list({ invoice: invoiceId, limit: 5 });
    const paidEntry =
      invoicePayments.data.find((ip) => ip.status === 'paid') || invoicePayments.data[0];
    const paymentObj = paidEntry?.payment as
      | { payment_intent?: string | { id: string } | null; charge?: string | { id: string } | null }
      | undefined;

    const paymentIntentId =
      typeof paymentObj?.payment_intent === 'string'
        ? paymentObj.payment_intent
        : paymentObj?.payment_intent?.id || null;
    const chargeId =
      typeof paymentObj?.charge === 'string'
        ? paymentObj.charge
        : paymentObj?.charge?.id || null;

    return { paymentIntentId, chargeId };
  }

  async refundPayment(params: {
    mode: PaymentMode;
    paymentIntentId?: string | null;
    chargeId?: string | null;
    amountMinorUnits?: number;
    reason?: 'duplicate' | 'fraudulent' | 'requested_by_customer';
  }): Promise<{ refundId: string; amount: number; currency: string; status: string }> {
    const stripe = this.getClient(params.mode);
    const createParams: Stripe.RefundCreateParams = {};

    let piId = params.paymentIntentId || null;
    let chId = params.chargeId || null;

    // Resolve real PaymentIntent/Charge if only a Stripe Invoice ID (in_...) was stored
    if (piId && piId.startsWith('in_')) {
      const resolved = await this.resolveInvoicePaymentIds(params.mode, piId);
      piId = resolved.paymentIntentId;
      if (!chId) {
        chId = resolved.chargeId;
      }
    }

    if (piId && piId.startsWith('pi_')) {
      createParams.payment_intent = piId;
    } else if (chId) {
      createParams.charge = chId;
    } else if (piId) {
      createParams.payment_intent = piId;
    } else {
      throw new BadRequestError(
        'Payment does not have a Stripe PaymentIntent or Charge ID',
        'PAYMENT_REFERENCE_MISSING'
      );
    }

    if (params.amountMinorUnits !== undefined) {
      createParams.amount = Math.round(params.amountMinorUnits);
    }
    if (params.reason) {
      createParams.reason = params.reason;
    }

    let refund: Stripe.Refund;
    try {
      refund = await stripe.refunds.create(createParams);
    } catch (err) {
      throwStripeError(err, 'Could not process the Stripe refund. Please try again.');
    }
    return {
      refundId: refund.id,
      amount: refund.amount / 100,
      currency: refund.currency.toUpperCase(),
      status: refund.status || 'succeeded',
    };
  }

  async validateOrCreatePrice(params: {
    mode: PaymentMode;
    existingPriceId?: string | null;
    planSlug: string;
    planName: string;
    billingCycle: BillingCycle;
    amount: number;
    currency: string;
    createIfMissing: boolean;
  }): Promise<{ valid: boolean; priceId: string | null; created: boolean; message: string }> {
    const stripe = this.getClient(params.mode);

    if (params.existingPriceId && !params.createIfMissing) {
      const price = await stripe.prices.retrieve(params.existingPriceId);
      return {
        valid: price.active,
        priceId: price.id,
        created: false,
        message: price.active
          ? `Verified active Stripe price (${(price.unit_amount || 0) / 100} ${price.currency.toUpperCase()}/${price.recurring?.interval || 'once'}).`
          : 'Stripe price exists but is inactive.',
      };
    }

    if (!params.createIfMissing) {
      return {
        valid: false,
        priceId: null,
        created: false,
        message: 'No Stripe Price ID configured on this plan.',
      };
    }

    if (params.amount <= 0) {
      throw new BadRequestError(
        'Cannot create a Stripe price with amount <= 0',
        'INVALID_PLAN_AMOUNT'
      );
    }

    const product = await stripe.products.create({
      name: `${params.planName} (${params.billingCycle})`,
      metadata: {
        planSlug: params.planSlug,
        billingCycle: params.billingCycle,
      },
    });

    const price = await stripe.prices.create({
      product: product.id,
      unit_amount: Math.round(params.amount * 100),
      currency: params.currency.toLowerCase(),
      recurring: {
        interval: params.billingCycle === 'yearly' ? 'year' : 'month',
      },
      metadata: {
        planSlug: params.planSlug,
        billingCycle: params.billingCycle,
      },
    });

    return {
      valid: true,
      priceId: price.id,
      created: true,
      message: `Created Stripe price ${price.id} (${params.amount} ${params.currency.toUpperCase()}/${params.billingCycle}).`,
    };
  }

  verifyWebhook(mode: PaymentMode, rawBody: Buffer | string, signatureHeader: string): Stripe.Event {
    const creds = resolveStripeCredentials(mode);
    if (!creds.secretKey || !creds.webhookSecret) {
      throw new AppError(
        503,
        'Stripe webhook secret or API key is not configured.',
        'STRIPE_WEBHOOK_NOT_CONFIGURED'
      );
    }
    const stripe = new Stripe(creds.secretKey);
    return stripe.webhooks.constructEvent(rawBody, signatureHeader, creds.webhookSecret);
  }
}

export const stripeProvider = new StripeProvider();
