import Stripe from 'stripe';
import { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { config } from '../../config';
import { logger } from '../../utils/logger';
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../utils/errors';
import {
  BillingCycle,
  CheckoutResult,
  CreateCheckoutInput,
  PaymentMode,
  PaymentProviderName,
  PlanProviderIds,
  RegionalPricingMap,
  VerifyRazorpayInput,
} from '../../types/billing.types';
import { gatewayConfigService } from './gateway-config.service';
import {
  extractStripeSubscriptionPeriods,
  mapStripeSubscriptionStatus,
  stripeProvider,
} from './stripe.provider';
import {
  mapRazorpaySubscriptionStatus,
  RazorpayPaymentRecord,
  RazorpaySubscriptionRecord,
  razorpayProvider,
} from './razorpay.provider';
import { entitlementService } from './entitlement.service';

export function resolvePlanPriceForCurrency(
  plan: {
    priceMonthly: Prisma.Decimal | number;
    priceYearly: Prisma.Decimal | number;
    currency: string;
    regionalPricing?: unknown;
  },
  billingCycle: BillingCycle,
  preferredCurrency?: string
): { amount: number; currency: string } {
  const targetCurrency = (preferredCurrency || plan.currency || 'USD').toUpperCase();
  const regional = (
    plan.regionalPricing && typeof plan.regionalPricing === 'object' ? plan.regionalPricing : {}
  ) as RegionalPricingMap;

  const entry = regional[targetCurrency];
  if (entry && typeof entry[billingCycle] === 'number' && entry[billingCycle] > 0) {
    return { amount: entry[billingCycle], currency: targetCurrency };
  }

  return {
    amount: billingCycle === 'yearly' ? Number(plan.priceYearly) : Number(plan.priceMonthly),
    currency: (plan.currency || 'USD').toUpperCase(),
  };
}

export function resolveProviderPlanId(
  providerIds: unknown,
  provider: PaymentProviderName,
  billingCycle: BillingCycle
): string | null {
  const map = (providerIds && typeof providerIds === 'object' ? providerIds : {}) as PlanProviderIds;
  const key =
    provider === 'stripe'
      ? billingCycle === 'yearly'
        ? 'stripeYearly'
        : 'stripeMonthly'
      : billingCycle === 'yearly'
        ? 'razorpayYearly'
        : 'razorpayMonthly';

  const val = map[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

function getNotesRecord(notes: unknown): Record<string, string> {
  if (!notes || typeof notes !== 'object' || Array.isArray(notes)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(notes as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

const ALLOWED_REDIRECT_ORIGINS = new Set([
  'https://resumebuildr.org',
  'https://www.resumebuildr.org',
  'https://dev.resumebuildr.org',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);

function resolveFrontendOrigin(requestOrigin?: string | null): string {
  const candidate = requestOrigin?.trim().replace(/\/$/, '');
  if (candidate && ALLOWED_REDIRECT_ORIGINS.has(candidate)) {
    return candidate;
  }
  return config.frontend.url.replace(/\/$/, '');
}

export class BillingService {
  async getUserSubscriptionSummary(userId: string) {
    const [user, entitlements, latestSub, recentPayments, publicBilling] = await Promise.all([
      prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          fullName: true,
          subscriptionTier: true,
          subscriptionStatus: true,
          subscriptionExpiresAt: true,
          trialEndsAt: true,
          stripeCustomerId: true,
          providerCustomerIds: true,
        },
      }),
      entitlementService.getUserEntitlements(userId),
      prisma.subscription.findFirst({
        where: { userId, status: { not: 'pending' } },
        orderBy: { updatedAt: 'desc' },
      }),
      prisma.payment.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      gatewayConfigService.getPublicBillingConfig(),
    ]);

    if (!user) {
      throw new NotFoundError('User not found', 'USER_NOT_FOUND');
    }

    const providerCustomerMap = (
      user.providerCustomerIds && typeof user.providerCustomerIds === 'object'
        ? user.providerCustomerIds
        : {}
    ) as Record<string, string | undefined>;

    const hasStripeCustomer = Boolean(user.stripeCustomerId || providerCustomerMap.stripe);

    return {
      tier: user.subscriptionTier,
      effectiveTier: entitlements.effectiveTier,
      status: user.subscriptionStatus,
      expiresAt: user.subscriptionExpiresAt,
      trialEndsAt: user.trialEndsAt,
      limits: entitlements.limits,
      hasStripePortal:
        hasStripeCustomer &&
        (latestSub?.provider === 'stripe' || Boolean(user.stripeCustomerId)),
      subscription: latestSub
        ? {
            id: latestSub.id,
            planId: latestSub.planId,
            status: latestSub.status,
            billingCycle: latestSub.billingCycle,
            provider: latestSub.provider,
            providerSubscriptionId: latestSub.providerSubscriptionId,
            cancelAtPeriodEnd: latestSub.cancelAtPeriodEnd,
            currentPeriodStart: latestSub.currentPeriodStart,
            currentPeriodEnd: latestSub.currentPeriodEnd,
            cancelledAt: latestSub.cancelledAt,
            trialEnd: latestSub.trialEnd,
          }
        : null,
      recentPayments: recentPayments.map((p) => ({
        id: p.id,
        amount: Number(p.amount),
        refundedAmount: p.refundedAmount ? Number(p.refundedAmount) : null,
        currency: p.currency,
        status: p.status,
        provider: p.provider,
        paymentMethod: p.paymentMethod,
        description: p.description,
        invoiceUrl: p.invoiceUrl,
        paidAt: p.paidAt,
        refundedAt: p.refundedAt,
        createdAt: p.createdAt,
      })),
      billing: publicBilling,
    };
  }

  async getUserPayments(userId: string, page = 1, limit = 20) {
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(50, Math.max(1, limit));
    const skip = (safePage - 1) * safeLimit;

    const [payments, total] = await Promise.all([
      prisma.payment.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        skip,
        take: safeLimit,
      }),
      prisma.payment.count({ where: { userId } }),
    ]);

    return {
      payments: payments.map((p) => ({
        id: p.id,
        amount: Number(p.amount),
        refundedAmount: p.refundedAmount ? Number(p.refundedAmount) : null,
        currency: p.currency,
        status: p.status,
        provider: p.provider,
        paymentMethod: p.paymentMethod,
        description: p.description,
        invoiceUrl: p.invoiceUrl,
        paidAt: p.paidAt,
        refundedAt: p.refundedAt,
        createdAt: p.createdAt,
      })),
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.ceil(total / safeLimit) || 1,
      },
    };
  }

  async createCheckout(
    userId: string,
    input: CreateCheckoutInput,
    requestOrigin?: string | null
  ): Promise<CheckoutResult> {
    const settings = await gatewayConfigService.getSettings();
    if (!settings.billingEnabled) {
      throw new AppError(503, 'Paid billing is currently disabled.', 'BILLING_DISABLED');
    }

    if (input.provider === 'stripe' && !settings.stripeEnabled) {
      throw new AppError(503, 'Stripe payments are currently turned off.', 'GATEWAY_DISABLED', {
        provider: 'stripe',
      });
    }
    if (input.provider === 'razorpay' && !settings.razorpayEnabled) {
      throw new AppError(503, 'Razorpay payments are currently turned off.', 'GATEWAY_DISABLED', {
        provider: 'razorpay',
      });
    }

    const credCheck = gatewayConfigService.getCredentialCheck(input.provider, settings.paymentMode);
    if (!credCheck.configured) {
      logger.error('Payment gateway credentials misconfigured', {
        provider: input.provider,
        mode: settings.paymentMode,
        issues: credCheck.issues,
      });
      throw new AppError(
        503,
        'This payment method is temporarily unavailable. Please try another option or try again later.',
        'GATEWAY_NOT_CONFIGURED',
        { provider: input.provider }
      );
    }

    const [user, plan, existingActiveSub] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId } }),
      prisma.subscriptionPlan.findUnique({ where: { slug: input.planSlug } }),
      prisma.subscription.findFirst({
        where: {
          userId,
          status: { in: ['active', 'trialing'] },
        },
        orderBy: { currentPeriodEnd: 'desc' },
      }),
    ]);

    if (!user) {
      throw new NotFoundError('User account not found', 'USER_NOT_FOUND');
    }

    if (user.isActive === false) {
      throw new ForbiddenError('Account has been suspended', 'ACCOUNT_SUSPENDED');
    }

    if (!plan || !plan.isActive) {
      throw new NotFoundError('Subscription plan not found or inactive', 'PLAN_NOT_FOUND');
    }

    if (plan.slug === 'free') {
      throw new BadRequestError('Free plan does not require checkout', 'INVALID_PLAN');
    }

    if (existingActiveSub) {
      throw new ConflictError(
        existingActiveSub.cancelAtPeriodEnd
          ? 'You already have an active subscription scheduled to end at the current period end. Resume or switch your plan from Account Settings.'
          : 'You already have an active subscription. Manage or switch your plan from Account Settings.',
        'ALREADY_SUBSCRIBED',
        {
          currentPlan: existingActiveSub.planId,
          cancelAtPeriodEnd: existingActiveSub.cancelAtPeriodEnd,
          manageUrl: '/profile',
        }
      );
    }

    const providerPlanId = resolveProviderPlanId(
      plan.providerIds,
      input.provider,
      input.billingCycle
    );
    if (!providerPlanId) {
      logger.warn('Plan missing gateway price/plan ID', {
        planSlug: plan.slug,
        provider: input.provider,
        billingCycle: input.billingCycle,
      });
      throw new BadRequestError(
        `The ${plan.name} (${input.billingCycle}) plan is not yet available with this payment method. Please try another currency or billing cycle.`,
        'PLAN_NOT_CONFIGURED_FOR_GATEWAY',
        { planSlug: plan.slug, provider: input.provider, billingCycle: input.billingCycle }
      );
    }

    const frontendUrl = resolveFrontendOrigin(requestOrigin);

    if (input.provider === 'stripe') {
      const customerId = await stripeProvider.ensureCustomer(settings.paymentMode, user);
      const session = await stripeProvider.createCheckoutSession({
        mode: settings.paymentMode,
        customerId,
        userId: user.id,
        planSlug: plan.slug,
        billingCycle: input.billingCycle,
        priceId: providerPlanId,
        trialDays: settings.trialDays,
        successUrl: `${frontendUrl}/pricing?checkout=success&provider=stripe&session_id={CHECKOUT_SESSION_ID}`,
        cancelUrl: `${frontendUrl}/pricing?checkout=cancelled`,
      });

      return {
        provider: 'stripe',
        sessionId: session.sessionId,
        checkoutUrl: session.checkoutUrl,
      };
    }

    // Razorpay subscription checkout
    try {
      await razorpayProvider.ensureCustomer(settings.paymentMode, user);
    } catch (err) {
      // Non-fatal: Razorpay subscription checkout still works with prefill email/name
      logger.warn('Razorpay customer ensure failed; proceeding with subscription checkout', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    const preferredCurrency = input.currency || 'INR';
    const { amount, currency } = resolvePlanPriceForCurrency(
      plan,
      input.billingCycle,
      preferredCurrency
    );

    const created = await razorpayProvider.createSubscription({
      mode: settings.paymentMode,
      planId: providerPlanId,
      userId: user.id,
      planSlug: plan.slug,
      billingCycle: input.billingCycle,
      trialDays: settings.trialDays,
    });

    const now = new Date();
    const provisionalEnd = new Date(
      now.getTime() + (input.billingCycle === 'yearly' ? 365 : 30) * 24 * 60 * 60 * 1000
    );

    await prisma.subscription.upsert({
      where: { providerSubscriptionId: created.subscriptionId },
      update: {
        planId: plan.slug,
        billingCycle: input.billingCycle,
        status: 'pending',
      },
      create: {
        userId: user.id,
        planId: plan.slug,
        status: 'pending',
        billingCycle: input.billingCycle,
        currentPeriodStart: now,
        currentPeriodEnd: provisionalEnd,
        provider: 'razorpay',
        providerSubscriptionId: created.subscriptionId,
        metadata: {
          razorpayPlanId: providerPlanId,
          shortUrl: created.shortUrl || null,
        } as Prisma.InputJsonValue,
      },
    });

    return {
      provider: 'razorpay',
      subscriptionId: created.subscriptionId,
      keyId: created.keyId,
      planName: plan.name,
      planSlug: plan.slug,
      billingCycle: input.billingCycle,
      amount,
      currency,
      prefill: {
        name: user.fullName,
        email: user.email,
      },
    };
  }

  async confirmStripeCheckoutSession(userId: string, sessionId: string) {
    const settings = await gatewayConfigService.getSettings();
    const session = await stripeProvider.retrieveCheckoutSession(settings.paymentMode, sessionId);

    const ownerId = session.client_reference_id || session.metadata?.userId;
    if (ownerId && ownerId !== userId) {
      throw new ForbiddenError(
        'Checkout session does not belong to this account',
        'CHECKOUT_FORBIDDEN'
      );
    }

    if (session.payment_status !== 'paid' && session.status !== 'complete') {
      throw new BadRequestError('Stripe checkout session is not completed yet', 'SESSION_NOT_PAID');
    }

    const sub = session.subscription;
    if (sub && typeof sub !== 'string') {
      await this.upsertStripeSubscription(sub, {
        fallbackUserId: userId,
        fallbackPlanSlug: session.metadata?.planSlug,
        fallbackBillingCycle: session.metadata?.billingCycle as BillingCycle | undefined,
      });
    } else if (typeof sub === 'string') {
      const fetched = await stripeProvider.fetchSubscription(settings.paymentMode, sub);
      await this.upsertStripeSubscription(fetched, {
        fallbackUserId: userId,
        fallbackPlanSlug: session.metadata?.planSlug,
        fallbackBillingCycle: session.metadata?.billingCycle as BillingCycle | undefined,
      });
    }

    return this.getUserSubscriptionSummary(userId);
  }

  async verifyRazorpayCheckout(userId: string, input: VerifyRazorpayInput) {
    const settings = await gatewayConfigService.getSettings();

    const valid = razorpayProvider.verifyPaymentSignature({
      mode: settings.paymentMode,
      razorpayPaymentId: input.razorpay_payment_id,
      razorpaySubscriptionId: input.razorpay_subscription_id,
      razorpaySignature: input.razorpay_signature,
    });

    if (!valid) {
      throw new BadRequestError('Invalid Razorpay payment signature', 'INVALID_SIGNATURE');
    }

    const existingSub = await prisma.subscription.findUnique({
      where: { providerSubscriptionId: input.razorpay_subscription_id },
    });

    if (existingSub && existingSub.userId !== userId) {
      throw new ForbiddenError('Subscription does not belong to this account');
    }

    const [rzpSub, rzpPayment] = await Promise.all([
      razorpayProvider.fetchSubscription(settings.paymentMode, input.razorpay_subscription_id),
      razorpayProvider
        .fetchPayment(settings.paymentMode, input.razorpay_payment_id)
        .catch(() => null),
    ]);

    const syncedSub = await this.upsertRazorpaySubscription(rzpSub, {
      fallbackUserId: userId,
      fallbackPlanSlug: existingSub?.planId,
      fallbackBillingCycle: (existingSub?.billingCycle as BillingCycle | null) || undefined,
    });

    if (rzpPayment) {
      await this.upsertRazorpayPayment(rzpPayment, userId, syncedSub?.id);
    }

    return this.getUserSubscriptionSummary(userId);
  }

  async createCustomerPortal(userId: string, requestOrigin?: string | null): Promise<{ url: string }> {
    const settings = await gatewayConfigService.getSettings();
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { stripeCustomerId: true, providerCustomerIds: true },
    });

    const map = (
      user?.providerCustomerIds && typeof user.providerCustomerIds === 'object'
        ? user.providerCustomerIds
        : {}
    ) as Record<string, string | undefined>;
    const modeKey = `stripe_${settings.paymentMode}`;
    const otherModeKey = `stripe_${settings.paymentMode === 'live' ? 'test' : 'live'}`;
    const legacyId = user?.stripeCustomerId || map.stripe;
    const customerId =
      map[modeKey] || (legacyId && map[otherModeKey] !== legacyId ? legacyId : undefined);

    if (!customerId) {
      throw new BadRequestError(
        'No Stripe billing profile found for this account.',
        'NO_STRIPE_CUSTOMER'
      );
    }

    const returnUrl = `${resolveFrontendOrigin(requestOrigin)}/profile`;
    return stripeProvider.createBillingPortalSession(settings.paymentMode, customerId, returnUrl);
  }

  async cancelUserSubscription(userId: string, immediateOverride?: boolean) {
    const settings = await gatewayConfigService.getSettings();
    const sub = await prisma.subscription.findFirst({
      where: {
        userId,
        status: { in: ['active', 'trialing', 'past_due'] },
      },
      orderBy: { updatedAt: 'desc' },
    });

    if (!sub) {
      throw new NotFoundError('No active subscription found to cancel', 'SUBSCRIPTION_NOT_FOUND');
    }

    const cancelAtPeriodEnd =
      immediateOverride !== undefined ? !immediateOverride : settings.cancelAtPeriodEnd;

    return this.cancelSubscriptionRecord(sub.id, !cancelAtPeriodEnd, settings.paymentMode);
  }

  async cancelSubscriptionRecord(
    subscriptionId: string,
    immediate: boolean,
    modeOverride?: PaymentMode
  ) {
    const settings = await gatewayConfigService.getSettings();
    const mode = modeOverride || settings.paymentMode;
    const sub = await prisma.subscription.findUnique({ where: { id: subscriptionId } });

    if (!sub) {
      throw new NotFoundError('Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
    }

    const atPeriodEnd = !immediate;

    if (sub.provider === 'stripe' && sub.providerSubscriptionId) {
      const updated = await stripeProvider.cancelSubscription(
        mode,
        sub.providerSubscriptionId,
        atPeriodEnd
      );
      return this.upsertStripeSubscription(updated, {
        fallbackUserId: sub.userId,
        fallbackPlanSlug: sub.planId,
        fallbackBillingCycle: (sub.billingCycle as BillingCycle | null) || undefined,
      });
    }

    if (sub.provider === 'razorpay' && sub.providerSubscriptionId) {
      const updated = await razorpayProvider.cancelSubscription(
        mode,
        sub.providerSubscriptionId,
        atPeriodEnd
      );
      const result = await this.upsertRazorpaySubscription(updated, {
        fallbackUserId: sub.userId,
        fallbackPlanSlug: sub.planId,
        fallbackBillingCycle: (sub.billingCycle as BillingCycle | null) || undefined,
        cancelAtPeriodEndOverride: atPeriodEnd,
      });
      return result;
    }

    // Manual / local-only subscription fallback
    const now = new Date();
    const updated = await prisma.subscription.update({
      where: { id: sub.id },
      data: {
        status: immediate ? 'cancelled' : sub.status,
        cancelAtPeriodEnd: atPeriodEnd,
        cancelledAt: now,
      },
    });

    await prisma.user.update({
      where: { id: sub.userId },
      data: immediate
        ? { subscriptionTier: 'free', subscriptionStatus: 'cancelled', subscriptionExpiresAt: now }
        : { subscriptionStatus: 'cancelled' },
    });

    return updated;
  }

  async resumeUserSubscription(userId: string) {
    const settings = await gatewayConfigService.getSettings();
    const sub = await prisma.subscription.findFirst({
      where: {
        userId,
        cancelAtPeriodEnd: true,
        status: { in: ['active', 'trialing', 'cancelled'] },
      },
      orderBy: { updatedAt: 'desc' },
    });

    if (!sub) {
      throw new NotFoundError(
        'No scheduled-for-cancellation subscription found to resume',
        'SUBSCRIPTION_NOT_FOUND'
      );
    }

    if (sub.provider === 'stripe' && sub.providerSubscriptionId) {
      const resumed = await stripeProvider.resumeSubscription(
        settings.paymentMode,
        sub.providerSubscriptionId
      );
      await this.upsertStripeSubscription(resumed, {
        fallbackUserId: sub.userId,
        fallbackPlanSlug: sub.planId,
        fallbackBillingCycle: (sub.billingCycle as BillingCycle | null) || undefined,
      });
      return this.getUserSubscriptionSummary(userId);
    }

    throw new BadRequestError(
      'Razorpay subscriptions cannot be resumed once scheduled for cancellation. You can re-subscribe once the current period ends.',
      'RESUME_NOT_SUPPORTED'
    );
  }

  async changeUserPlan(userId: string, input: { planSlug: string; billingCycle: BillingCycle }) {
    const settings = await gatewayConfigService.getSettings();
    if (!settings.allowPlanSwitch) {
      throw new ForbiddenError(
        'Self-service plan switching is currently disabled.',
        'PLAN_SWITCH_DISABLED'
      );
    }

    const [sub, targetPlan] = await Promise.all([
      prisma.subscription.findFirst({
        where: { userId, status: { in: ['active', 'trialing'] } },
        orderBy: { updatedAt: 'desc' },
      }),
      prisma.subscriptionPlan.findUnique({ where: { slug: input.planSlug } }),
    ]);

    if (!sub) {
      throw new NotFoundError('No active subscription found to switch', 'SUBSCRIPTION_NOT_FOUND');
    }
    if (!targetPlan || !targetPlan.isActive || targetPlan.slug === 'free') {
      throw new NotFoundError('Target subscription plan is not available', 'PLAN_NOT_FOUND');
    }

    if (sub.provider === 'stripe' && sub.providerSubscriptionId) {
      const priceId = resolveProviderPlanId(targetPlan.providerIds, 'stripe', input.billingCycle);
      if (!priceId) {
        throw new BadRequestError(
          `Target plan "${targetPlan.name}" (${input.billingCycle}) is not available for plan switching yet.`,
          'PLAN_PRICE_NOT_CONFIGURED'
        );
      }

      const updated = await stripeProvider.changeSubscriptionPlan(
        settings.paymentMode,
        sub.providerSubscriptionId,
        priceId,
        {
          userId,
          planSlug: targetPlan.slug,
          billingCycle: input.billingCycle,
        }
      );

      await this.upsertStripeSubscription(updated, {
        fallbackUserId: userId,
        fallbackPlanSlug: targetPlan.slug,
        fallbackBillingCycle: input.billingCycle,
      });
      return this.getUserSubscriptionSummary(userId);
    }

    throw new BadRequestError(
      'Direct in-place plan switching is currently supported for Stripe subscriptions. For Razorpay, please cancel at period end and subscribe to the new plan.',
      'PLAN_SWITCH_NOT_SUPPORTED'
    );
  }

  async syncSubscriptionFromGateway(subscriptionId: string) {
    const settings = await gatewayConfigService.getSettings();
    const sub = await prisma.subscription.findUnique({ where: { id: subscriptionId } });
    if (!sub) {
      throw new NotFoundError('Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
    }
    if (!sub.providerSubscriptionId) {
      throw new BadRequestError('Subscription has no external gateway ID to sync');
    }

    if (sub.provider === 'stripe') {
      const remote = await stripeProvider.fetchSubscription(
        settings.paymentMode,
        sub.providerSubscriptionId
      );
      return this.upsertStripeSubscription(remote, {
        fallbackUserId: sub.userId,
        fallbackPlanSlug: sub.planId,
        fallbackBillingCycle: (sub.billingCycle as BillingCycle | null) || undefined,
      });
    }

    if (sub.provider === 'razorpay') {
      const remote = await razorpayProvider.fetchSubscription(
        settings.paymentMode,
        sub.providerSubscriptionId
      );
      return this.upsertRazorpaySubscription(remote, {
        fallbackUserId: sub.userId,
        fallbackPlanSlug: sub.planId,
        fallbackBillingCycle: (sub.billingCycle as BillingCycle | null) || undefined,
      });
    }

    throw new BadRequestError(`Unsupported gateway provider "${sub.provider}"`);
  }

  // ==================== WEBHOOK PROCESSING ====================

  async handleStripeWebhook(rawBody: Buffer | string, signatureHeader?: string) {
    if (!signatureHeader) {
      throw new BadRequestError('Missing stripe-signature header', 'MISSING_WEBHOOK_SIGNATURE');
    }

    const settings = await gatewayConfigService.getSettings();
    let event: Stripe.Event;
    try {
      event = stripeProvider.verifyWebhook(settings.paymentMode, rawBody, signatureHeader);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new BadRequestError(
        `Invalid Stripe webhook signature: ${err instanceof Error ? err.message : 'verification failed'}`,
        'INVALID_WEBHOOK_SIGNATURE'
      );
    }

    return this.ingestAndProcessWebhook('stripe', event.id, event.type, event, async () => {
      await this.dispatchStripeEvent(event, settings.paymentMode);
    });
  }

  async handleRazorpayWebhook(
    rawBody: Buffer | string,
    signatureHeader?: string,
    eventIdHeader?: string
  ) {
    if (!signatureHeader) {
      throw new BadRequestError(
        'Missing x-razorpay-signature header',
        'MISSING_WEBHOOK_SIGNATURE'
      );
    }

    const settings = await gatewayConfigService.getSettings();
    const isValid = razorpayProvider.verifyWebhookSignature(
      settings.paymentMode,
      rawBody,
      signatureHeader
    );
    if (!isValid) {
      throw new BadRequestError('Invalid Razorpay webhook signature', 'INVALID_WEBHOOK_SIGNATURE');
    }

    const rawStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawStr);
    } catch {
      throw new BadRequestError(
        'Malformed Razorpay webhook JSON payload',
        'INVALID_WEBHOOK_PAYLOAD'
      );
    }

    const eventType = typeof payload.event === 'string' ? payload.event : 'unknown';
    const createdAt = typeof payload.created_at === 'number' ? payload.created_at : Date.now();
    const eventId =
      eventIdHeader?.trim() ||
      (typeof payload.id === 'string' ? payload.id : `${eventType}:${createdAt}`);

    return this.ingestAndProcessWebhook('razorpay', eventId, eventType, payload, async () => {
      await this.dispatchRazorpayEvent(payload);
    });
  }

  async reprocessStoredWebhookEvent(webhookEventId: string) {
    const record = await prisma.webhookEvent.findUnique({ where: { id: webhookEventId } });
    if (!record) {
      throw new NotFoundError('Webhook event not found', 'WEBHOOK_EVENT_NOT_FOUND');
    }

    const settings = await gatewayConfigService.getSettings();

    try {
      if (record.provider === 'stripe') {
        await this.dispatchStripeEvent(
          record.payload as unknown as Stripe.Event,
          settings.paymentMode
        );
      } else if (record.provider === 'razorpay') {
        await this.dispatchRazorpayEvent(record.payload as Record<string, unknown>);
      } else {
        throw new BadRequestError(
          `Unsupported provider "${record.provider}"`,
          'UNSUPPORTED_PROVIDER'
        );
      }

      return prisma.webhookEvent.update({
        where: { id: record.id },
        data: {
          status: 'processed',
          errorMessage: null,
          processedAt: new Date(),
        },
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      await prisma.webhookEvent.update({
        where: { id: record.id },
        data: {
          status: 'failed',
          errorMessage,
        },
      });
      throw err;
    }
  }

  private async ingestAndProcessWebhook(
    provider: PaymentProviderName,
    eventId: string,
    eventType: string,
    payload: unknown,
    processor: () => Promise<void>
  ): Promise<{ received: true; duplicate?: boolean; status: string }> {
    const existing = await prisma.webhookEvent.findUnique({
      where: { provider_eventId: { provider, eventId } },
    });

    if (existing && (existing.status === 'processed' || existing.status === 'ignored')) {
      return { received: true, duplicate: true, status: existing.status };
    }

    const record =
      existing ||
      (await prisma.webhookEvent.create({
        data: {
          provider,
          eventId,
          eventType,
          status: 'received',
          payload: payload as Prisma.InputJsonValue,
        },
      }));

    try {
      await processor();
      await prisma.webhookEvent.update({
        where: { id: record.id },
        data: {
          status: 'processed',
          errorMessage: null,
          processedAt: new Date(),
        },
      });
      return { received: true, status: 'processed' };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      logger.error('Webhook processing failed', { provider, eventId, eventType, errorMessage });
      await prisma.webhookEvent.update({
        where: { id: record.id },
        data: {
          status: 'failed',
          errorMessage,
        },
      });
      throw err;
    }
  }

  private async dispatchStripeEvent(event: Stripe.Event, mode: PaymentMode): Promise<void> {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        const subId =
          typeof session.subscription === 'string'
            ? session.subscription
            : session.subscription?.id;
        if (subId) {
          const sub = await stripeProvider.fetchSubscription(mode, subId);
          await this.upsertStripeSubscription(sub, {
            fallbackUserId: session.client_reference_id || session.metadata?.userId,
            fallbackPlanSlug: session.metadata?.planSlug,
            fallbackBillingCycle: session.metadata?.billingCycle as BillingCycle | undefined,
          });
        }
        break;
      }

      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const sub = event.data.object as Stripe.Subscription;
        await this.upsertStripeSubscription(sub);
        break;
      }

      case 'invoice.paid':
      case 'invoice.payment_succeeded': {
        const invoice = event.data.object as Stripe.Invoice;
        await this.recordStripeInvoicePayment(invoice, 'succeeded', mode);
        break;
      }

      case 'invoice.payment_failed': {
        const invoice = event.data.object as Stripe.Invoice;
        await this.recordStripeInvoicePayment(invoice, 'failed', mode);
        break;
      }

      case 'charge.refunded': {
        const charge = event.data.object as Stripe.Charge;
        await this.recordStripeChargeRefund(charge);
        break;
      }

      default:
        logger.debug('Ignoring unhandled Stripe webhook event', { type: event.type });
    }
  }

  private async dispatchRazorpayEvent(payload: Record<string, unknown>): Promise<void> {
    const eventType = typeof payload.event === 'string' ? payload.event : '';
    const entityContainer = (payload.payload && typeof payload.payload === 'object'
      ? payload.payload
      : {}) as Record<string, { entity?: unknown } | undefined>;

    const subEntity = entityContainer.subscription?.entity as RazorpaySubscriptionRecord | undefined;
    const payEntity = entityContainer.payment?.entity as RazorpayPaymentRecord | undefined;
    const refundEntity = entityContainer.refund?.entity as
      | { id: string; payment_id: string; amount: number; currency?: string; status?: string }
      | undefined;

    switch (eventType) {
      case 'subscription.authenticated':
      case 'subscription.activated':
      case 'subscription.charged':
      case 'subscription.pending':
      case 'subscription.halted':
      case 'subscription.cancelled':
      case 'subscription.completed':
      case 'subscription.paused':
      case 'subscription.resumed': {
        if (subEntity) {
          const syncedSub = await this.upsertRazorpaySubscription(subEntity);
          if (payEntity && syncedSub) {
            await this.upsertRazorpayPayment(payEntity, syncedSub.userId, syncedSub.id);
          }
        }
        break;
      }

      case 'payment.captured':
      case 'payment.failed': {
        if (payEntity) {
          const notes = getNotesRecord(payEntity.notes);
          const userId = notes.userId;
          if (userId) {
            await this.upsertRazorpayPayment(payEntity, userId);
          }
        }
        break;
      }

      case 'refund.created':
      case 'refund.processed': {
        if (refundEntity?.payment_id) {
          const existingPayment = await prisma.payment.findUnique({
            where: { providerPaymentId: refundEntity.payment_id },
          });
          if (existingPayment) {
            const refundedAmount = refundEntity.amount / 100;
            const isFull = refundedAmount >= Number(existingPayment.amount);
            await prisma.payment.update({
              where: { id: existingPayment.id },
              data: {
                status: isFull ? 'refunded' : 'partially_refunded',
                refundedAmount: new Prisma.Decimal(refundedAmount),
                providerRefundId: refundEntity.id,
                refundedAt: new Date(),
              },
            });
          }
        }
        break;
      }

      default:
        logger.debug('Ignoring unhandled Razorpay webhook event', { eventType });
    }
  }

  // ==================== DB RECONCILIATION HELPERS ====================

  private async upsertStripeSubscription(
    sub: Stripe.Subscription,
    hints: {
      fallbackUserId?: string | null;
      fallbackPlanSlug?: string | null;
      fallbackBillingCycle?: BillingCycle;
    } = {}
  ) {
    const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id || null;
    let userId = sub.metadata?.userId || hints.fallbackUserId || null;

    if (!userId && customerId) {
      const userByCust = await prisma.user.findFirst({
        where: { stripeCustomerId: customerId },
        select: { id: true },
      });
      userId = userByCust?.id || null;
    }

    if (!userId) {
      logger.warn('Could not resolve userId for Stripe subscription', {
        stripeSubId: sub.id,
        customerId,
      });
      return null;
    }

    const price = sub.items?.data?.[0]?.price;
    const planSlug =
      sub.metadata?.planSlug ||
      hints.fallbackPlanSlug ||
      (await this.findPlanSlugByProviderId('stripe', price?.id)) ||
      'pro';
    const billingCycle: BillingCycle =
      (sub.metadata?.billingCycle as BillingCycle | undefined) ||
      hints.fallbackBillingCycle ||
      (price?.recurring?.interval === 'year' ? 'yearly' : 'monthly');

    const periods = extractStripeSubscriptionPeriods(sub);
    const mappedStatus = mapStripeSubscriptionStatus(sub.status);
    const cancelAtPeriodEnd = Boolean(sub.cancel_at_period_end);

    const record = await prisma.subscription.upsert({
      where: { providerSubscriptionId: sub.id },
      update: {
        planId: planSlug,
        status: mappedStatus,
        billingCycle,
        cancelAtPeriodEnd,
        currentPeriodStart: periods.currentPeriodStart,
        currentPeriodEnd: periods.currentPeriodEnd,
        cancelledAt: sub.canceled_at ? new Date(sub.canceled_at * 1000) : null,
        trialStart: periods.trialStart,
        trialEnd: periods.trialEnd,
        stripeSubscriptionId: sub.id,
        stripeCustomerId: customerId,
      },
      create: {
        userId,
        planId: planSlug,
        status: mappedStatus,
        billingCycle,
        cancelAtPeriodEnd,
        currentPeriodStart: periods.currentPeriodStart,
        currentPeriodEnd: periods.currentPeriodEnd,
        cancelledAt: sub.canceled_at ? new Date(sub.canceled_at * 1000) : null,
        trialStart: periods.trialStart,
        trialEnd: periods.trialEnd,
        provider: 'stripe',
        providerSubscriptionId: sub.id,
        stripeSubscriptionId: sub.id,
        stripeCustomerId: customerId,
      },
    });

    await this.syncUserTierFromSubscription({
      userId,
      planSlug,
      status: mappedStatus,
      cancelAtPeriodEnd,
      currentPeriodEnd: periods.currentPeriodEnd,
      trialEnd: periods.trialEnd,
      stripeCustomerId: customerId,
    });

    // If Stripe expanded a paid latest_invoice, record the payment idempotently right away
    if (
      sub.latest_invoice &&
      typeof sub.latest_invoice === 'object' &&
      sub.latest_invoice.status === 'paid' &&
      (sub.latest_invoice.amount_paid || 0) > 0
    ) {
      await this.recordStripeInvoicePayment(sub.latest_invoice, 'succeeded');
    }

    return record;
  }

  private async upsertRazorpaySubscription(
    rzpSub: RazorpaySubscriptionRecord,
    hints: {
      fallbackUserId?: string | null;
      fallbackPlanSlug?: string | null;
      fallbackBillingCycle?: BillingCycle;
      cancelAtPeriodEndOverride?: boolean;
    } = {}
  ) {
    const notes = getNotesRecord(rzpSub.notes);
    const existing = await prisma.subscription.findUnique({
      where: { providerSubscriptionId: rzpSub.id },
    });

    const userId = notes.userId || hints.fallbackUserId || existing?.userId || null;
    if (!userId) {
      logger.warn('Could not resolve userId for Razorpay subscription', {
        razorpaySubId: rzpSub.id,
      });
      return null;
    }

    const planSlug =
      notes.planSlug ||
      hints.fallbackPlanSlug ||
      existing?.planId ||
      (await this.findPlanSlugByProviderId('razorpay', rzpSub.plan_id)) ||
      'pro';
    const billingCycle: BillingCycle =
      (notes.billingCycle as BillingCycle | undefined) ||
      hints.fallbackBillingCycle ||
      (existing?.billingCycle as BillingCycle | undefined) ||
      'monthly';

    const now = new Date();
    const currentPeriodStart = rzpSub.current_start
      ? new Date(rzpSub.current_start * 1000)
      : rzpSub.start_at
        ? new Date(rzpSub.start_at * 1000)
        : existing?.currentPeriodStart || now;
    const currentPeriodEnd = rzpSub.current_end
      ? new Date(rzpSub.current_end * 1000)
      : rzpSub.end_at
        ? new Date(rzpSub.end_at * 1000)
        : existing?.currentPeriodEnd ||
          new Date(
            currentPeriodStart.getTime() +
              (billingCycle === 'yearly' ? 365 : 30) * 24 * 60 * 60 * 1000
          );

    const mappedStatus = mapRazorpaySubscriptionStatus(rzpSub.status);
    const cancelAtPeriodEnd =
      hints.cancelAtPeriodEndOverride ?? existing?.cancelAtPeriodEnd ?? false;

    const record = await prisma.subscription.upsert({
      where: { providerSubscriptionId: rzpSub.id },
      update: {
        planId: planSlug,
        status: mappedStatus,
        billingCycle,
        cancelAtPeriodEnd,
        currentPeriodStart,
        currentPeriodEnd,
        cancelledAt:
          mappedStatus === 'cancelled' || cancelAtPeriodEnd
            ? existing?.cancelledAt || new Date()
            : null,
      },
      create: {
        userId,
        planId: planSlug,
        status: mappedStatus,
        billingCycle,
        cancelAtPeriodEnd,
        currentPeriodStart,
        currentPeriodEnd,
        cancelledAt: mappedStatus === 'cancelled' ? new Date() : null,
        provider: 'razorpay',
        providerSubscriptionId: rzpSub.id,
      },
    });

    await this.syncUserTierFromSubscription({
      userId,
      planSlug,
      status: mappedStatus,
      cancelAtPeriodEnd,
      currentPeriodEnd,
      trialEnd: null,
    });

    return record;
  }

  private async recordStripeInvoicePayment(
    invoice: Stripe.Invoice,
    outcome: 'succeeded' | 'failed',
    mode?: PaymentMode
  ) {
    const raw = invoice as unknown as Record<string, unknown>;
    const customerId =
      typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id || null;
    const stripeSubId =
      typeof raw.subscription === 'string'
        ? raw.subscription
        : typeof (raw.parent as Record<string, unknown> | undefined)?.subscription_details ===
            'object'
          ? String(
              (
                (raw.parent as Record<string, unknown>).subscription_details as Record<
                  string,
                  unknown
                >
              ).subscription || ''
            ) || null
          : null;

    let sub = stripeSubId
      ? await prisma.subscription.findUnique({ where: { providerSubscriptionId: stripeSubId } })
      : null;

    let userId = sub?.userId || null;
    if (!userId && customerId) {
      const user = await prisma.user.findFirst({
        where: { stripeCustomerId: customerId },
        select: { id: true },
      });
      userId = user?.id || null;
    }

    if (!userId) return;

    const invoicePaymentsData = (
      raw.payments as
        | {
            data?: Array<{
              payment?: {
                payment_intent?: string | { id: string } | null;
                charge?: string | { id: string } | null;
              };
            }>;
          }
        | undefined
    )?.data;
    const firstInvoicePayment = invoicePaymentsData?.[0]?.payment;

    let paymentIntentId =
      (typeof raw.payment_intent === 'string' ? raw.payment_intent : null) ||
      (typeof firstInvoicePayment?.payment_intent === 'string'
        ? firstInvoicePayment.payment_intent
        : firstInvoicePayment?.payment_intent?.id || null);
    let chargeId =
      (typeof raw.charge === 'string' ? raw.charge : null) ||
      (typeof firstInvoicePayment?.charge === 'string'
        ? firstInvoicePayment.charge
        : firstInvoicePayment?.charge?.id || null);

    // Stripe API v2025+ unexpanded invoice.paid webhooks (especially renewals) omit payment_intent/charge;
    // best-effort resolve via invoicePayments.list so Stripe-Dashboard charge.refunded webhooks always match.
    if (outcome === 'succeeded' && !paymentIntentId && !chargeId && mode && invoice.id) {
      try {
        const resolved = await stripeProvider.resolveInvoicePaymentIds(mode, invoice.id);
        paymentIntentId = resolved.paymentIntentId || paymentIntentId;
        chargeId = resolved.chargeId || chargeId;
      } catch {
        // Non-fatal: invoice.id remains canonical providerPaymentId
      }
    }
    const amount = ((outcome === 'succeeded' ? invoice.amount_paid : invoice.amount_due) || 0) / 100;
    const currency = (invoice.currency || 'usd').toUpperCase();

    // Canonical deduplication: match any existing row for this Stripe invoice or PaymentIntent
    // so unexpanded `invoice.paid` webhooks and expanded `latest_invoice` syncs never create duplicates.
    const existingPayment = await prisma.payment.findFirst({
      where: {
        OR: [
          { providerPaymentId: invoice.id },
          ...(paymentIntentId
            ? [{ providerPaymentId: paymentIntentId }, { stripePaymentIntentId: paymentIntentId }]
            : []),
        ],
      },
    });

    if (existingPayment) {
      await prisma.payment.update({
        where: { id: existingPayment.id },
        data: {
          subscriptionId: sub?.id || existingPayment.subscriptionId,
          status:
            existingPayment.status === 'refunded' || existingPayment.status === 'partially_refunded'
              ? existingPayment.status
              : outcome,
          amount: new Prisma.Decimal(amount),
          currency,
          stripePaymentIntentId: paymentIntentId || existingPayment.stripePaymentIntentId,
          stripeChargeId: chargeId || existingPayment.stripeChargeId,
          invoiceUrl: invoice.hosted_invoice_url || invoice.invoice_pdf || existingPayment.invoiceUrl,
          paidAt: outcome === 'succeeded' ? existingPayment.paidAt || new Date() : existingPayment.paidAt,
          failureReason: outcome === 'failed' ? 'Stripe invoice payment failed' : null,
        },
      });
    } else {
      await prisma.payment.upsert({
        where: { providerPaymentId: invoice.id },
        update: {
          subscriptionId: sub?.id || null,
          status: outcome,
          amount: new Prisma.Decimal(amount),
          currency,
          stripePaymentIntentId: paymentIntentId,
          stripeChargeId: chargeId,
          invoiceUrl: invoice.hosted_invoice_url || invoice.invoice_pdf || null,
          paidAt: outcome === 'succeeded' ? new Date() : null,
          failureReason: outcome === 'failed' ? 'Stripe invoice payment failed' : null,
        },
        create: {
          userId,
          subscriptionId: sub?.id || null,
          amount: new Prisma.Decimal(amount),
          currency,
          status: outcome,
          paymentMethod: 'card',
          provider: 'stripe',
          providerPaymentId: invoice.id,
          stripePaymentIntentId: paymentIntentId,
          stripeChargeId: chargeId,
          description: invoice.lines?.data?.[0]?.description || 'Subscription payment',
          invoiceUrl: invoice.hosted_invoice_url || invoice.invoice_pdf || null,
          paidAt: outcome === 'succeeded' ? new Date() : null,
          failureReason: outcome === 'failed' ? 'Stripe invoice payment failed' : null,
          metadata: { invoiceId: invoice.id } as Prisma.InputJsonValue,
        },
      });
    }

    if (outcome === 'failed' && sub) {
      await prisma.subscription.update({
        where: { id: sub.id },
        data: { status: 'past_due' },
      });
      await prisma.user.update({
        where: { id: userId },
        data: { subscriptionStatus: 'past_due' },
      });
    }
  }

  private async recordStripeChargeRefund(charge: Stripe.Charge) {
    const rawCharge = charge as unknown as Record<string, unknown>;
    const paymentIntentId =
      typeof charge.payment_intent === 'string'
        ? charge.payment_intent
        : charge.payment_intent?.id || null;
    const invoiceId =
      typeof rawCharge.invoice === 'string'
        ? rawCharge.invoice
        : typeof (rawCharge.invoice as { id?: string } | null)?.id === 'string'
          ? (rawCharge.invoice as { id: string }).id
          : null;

    const payment = await prisma.payment.findFirst({
      where: {
        OR: [
          ...(paymentIntentId ? [{ stripePaymentIntentId: paymentIntentId }] : []),
          ...(paymentIntentId ? [{ providerPaymentId: paymentIntentId }] : []),
          ...(invoiceId ? [{ providerPaymentId: invoiceId }] : []),
          { stripeChargeId: charge.id },
        ],
      },
    });

    if (!payment) return;

    const refundedAmount = (charge.amount_refunded || 0) / 100;
    const isFull = charge.refunded || refundedAmount >= Number(payment.amount);
    const refundId = charge.refunds?.data?.[0]?.id || payment.providerRefundId;

    await prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: isFull ? 'refunded' : 'partially_refunded',
        refundedAmount: new Prisma.Decimal(refundedAmount),
        providerRefundId: refundId || null,
        refundedAt: new Date(),
      },
    });
  }

  private async upsertRazorpayPayment(
    rzpPayment: RazorpayPaymentRecord,
    userId: string,
    subscriptionId?: string | null
  ) {
    const status =
      rzpPayment.status === 'captured' || rzpPayment.status === 'authorized'
        ? 'succeeded'
        : rzpPayment.status === 'refunded'
          ? 'refunded'
          : rzpPayment.status === 'failed'
            ? 'failed'
            : rzpPayment.status;

    const amount = (rzpPayment.amount || 0) / 100;
    const currency = (rzpPayment.currency || 'INR').toUpperCase();

    return prisma.payment.upsert({
      where: { providerPaymentId: rzpPayment.id },
      update: {
        status,
        amount: new Prisma.Decimal(amount),
        currency,
        paymentMethod: rzpPayment.method || null,
        paidAt: status === 'succeeded' ? new Date() : null,
        failureReason: status === 'failed' ? rzpPayment.error_description || 'Payment failed' : null,
      },
      create: {
        userId,
        subscriptionId: subscriptionId || null,
        amount: new Prisma.Decimal(amount),
        currency,
        status,
        paymentMethod: rzpPayment.method || null,
        provider: 'razorpay',
        providerPaymentId: rzpPayment.id,
        description: 'Razorpay subscription payment',
        paidAt: status === 'succeeded' ? new Date() : null,
        failureReason: status === 'failed' ? rzpPayment.error_description || 'Payment failed' : null,
        metadata: {
          invoiceId: rzpPayment.invoice_id || null,
        } as Prisma.InputJsonValue,
      },
    });
  }

  private async syncUserTierFromSubscription(params: {
    userId: string;
    planSlug: string;
    status: string;
    cancelAtPeriodEnd: boolean;
    currentPeriodEnd: Date;
    trialEnd: Date | null;
    stripeCustomerId?: string | null;
  }) {
    const isNowExpired =
      params.status === 'expired' ||
      params.status === 'halted' ||
      (params.status === 'cancelled' &&
        (!params.cancelAtPeriodEnd || params.currentPeriodEnd.getTime() <= Date.now()));

    // Guard against stale webhooks or admin syncs on an older cancelled subscription
    // downgrading a user who already has a newer active/trialing subscription.
    if (isNowExpired && typeof prisma.subscription?.findFirst === 'function') {
      const otherActiveSub = await prisma.subscription.findFirst({
        where: {
          userId: params.userId,
          status: { in: ['active', 'trialing'] },
        },
        orderBy: { currentPeriodEnd: 'desc' },
      });

      if (otherActiveSub) {
        await prisma.user.update({
          where: { id: params.userId },
          data: {
            subscriptionTier: otherActiveSub.planId,
            subscriptionStatus: otherActiveSub.cancelAtPeriodEnd
              ? 'cancelled'
              : otherActiveSub.status,
            subscriptionExpiresAt: otherActiveSub.currentPeriodEnd,
            trialEndsAt: otherActiveSub.trialEnd,
          },
        });
        return;
      }
    }

    const data: Prisma.UserUpdateInput = {
      subscriptionTier: isNowExpired ? 'free' : params.planSlug,
      subscriptionStatus: params.cancelAtPeriodEnd && !isNowExpired ? 'cancelled' : params.status,
      subscriptionExpiresAt:
        isNowExpired && params.status === 'cancelled' && !params.cancelAtPeriodEnd
          ? new Date()
          : params.currentPeriodEnd,
      trialEndsAt: params.trialEnd,
    };

    if (params.stripeCustomerId) {
      data.stripeCustomerId = params.stripeCustomerId;
    }

    await prisma.user.update({
      where: { id: params.userId },
      data,
    });
  }

  private async findPlanSlugByProviderId(
    provider: PaymentProviderName,
    externalId?: string | null
  ): Promise<string | null> {
    if (!externalId) return null;
    const plans = await prisma.subscriptionPlan.findMany({
      select: { slug: true, providerIds: true },
    });
    for (const p of plans) {
      const ids = (p.providerIds && typeof p.providerIds === 'object'
        ? p.providerIds
        : {}) as PlanProviderIds;
      if (
        provider === 'stripe' &&
        (ids.stripeMonthly === externalId || ids.stripeYearly === externalId)
      ) {
        return p.slug;
      }
      if (
        provider === 'razorpay' &&
        (ids.razorpayMonthly === externalId || ids.razorpayYearly === externalId)
      ) {
        return p.slug;
      }
    }
    return null;
  }
}

export const billingService = new BillingService();
