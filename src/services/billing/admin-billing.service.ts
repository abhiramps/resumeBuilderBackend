import { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { BadRequestError, NotFoundError } from '../../utils/errors';
import { BillingCycle, PaymentProviderName, PlanProviderIds } from '../../types/billing.types';
import { gatewayConfigService } from './gateway-config.service';
import { stripeProvider } from './stripe.provider';
import { razorpayProvider } from './razorpay.provider';
import { billingService, resolvePlanPriceForCurrency } from './billing.service';

export class AdminBillingService {
  async getBillingOverview() {
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const [
      activeSubs,
      trialingSubs,
      pastDueSubs,
      cancelledSubs,
      succeededPaymentsAll,
      succeededPayments30d,
      failedPayments30d,
      refundedPaymentsAll,
      webhookFailures24h,
      activeSubRows,
      plans,
    ] = await Promise.all([
      prisma.subscription.count({ where: { status: 'active' } }),
      prisma.subscription.count({ where: { status: 'trialing' } }),
      prisma.subscription.count({ where: { status: 'past_due' } }),
      prisma.subscription.count({ where: { status: 'cancelled' } }),
      prisma.payment.groupBy({
        by: ['currency', 'provider'],
        where: { status: { in: ['succeeded', 'partially_refunded'] } },
        _sum: { amount: true, refundedAmount: true },
        _count: { id: true },
      }),
      prisma.payment.groupBy({
        by: ['currency'],
        where: {
          status: { in: ['succeeded', 'partially_refunded'] },
          createdAt: { gte: thirtyDaysAgo },
        },
        _sum: { amount: true, refundedAmount: true },
        _count: { id: true },
      }),
      prisma.payment.count({
        where: { status: 'failed', createdAt: { gte: thirtyDaysAgo } },
      }),
      prisma.payment.groupBy({
        by: ['currency'],
        where: { status: { in: ['refunded', 'partially_refunded'] } },
        _sum: { refundedAmount: true },
        _count: { id: true },
      }),
      prisma.webhookEvent.count({
        where: {
          status: 'failed',
          createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) },
        },
      }),
      prisma.subscription.findMany({
        where: { status: { in: ['active', 'trialing'] } },
        select: { planId: true, billingCycle: true, provider: true },
      }),
      prisma.subscriptionPlan.findMany({
        select: { slug: true, priceMonthly: true, priceYearly: true, currency: true, regionalPricing: true },
      }),
    ]);

    const planMap = new Map(plans.map((p) => [p.slug, p]));
    const mrrByCurrency: Record<string, number> = {};
    for (const sub of activeSubRows) {
      const plan = planMap.get(sub.planId);
      if (!plan) continue;
      const preferredCurrency = sub.provider === 'razorpay' ? 'INR' : 'USD';
      const cycle: BillingCycle = sub.billingCycle === 'yearly' ? 'yearly' : 'monthly';
      const { amount, currency } = resolvePlanPriceForCurrency(plan, cycle, preferredCurrency);
      const monthlyValue = cycle === 'yearly' ? amount / 12 : amount;
      mrrByCurrency[currency] = Number(((mrrByCurrency[currency] || 0) + monthlyValue).toFixed(2));
    }

    const totalRevenueByCurrency: Record<string, number> = {};
    const revenueByProvider: Record<string, { count: number; currencies: Record<string, number> }> =
      {};

    for (const row of succeededPaymentsAll) {
      const net = Math.max(0, Number(row._sum.amount || 0) - Number(row._sum.refundedAmount || 0));
      totalRevenueByCurrency[row.currency] = Number(
        ((totalRevenueByCurrency[row.currency] || 0) + net).toFixed(2)
      );
      if (!revenueByProvider[row.provider]) {
        revenueByProvider[row.provider] = { count: 0, currencies: {} };
      }
      revenueByProvider[row.provider].count += row._count.id;
      revenueByProvider[row.provider].currencies[row.currency] = Number(
        ((revenueByProvider[row.provider].currencies[row.currency] || 0) + net).toFixed(2)
      );
    }

    const revenue30dByCurrency: Record<string, number> = {};
    for (const row of succeededPayments30d) {
      const net = Math.max(0, Number(row._sum.amount || 0) - Number(row._sum.refundedAmount || 0));
      revenue30dByCurrency[row.currency] = Number(
        ((revenue30dByCurrency[row.currency] || 0) + net).toFixed(2)
      );
    }

    const refundedByCurrency: Record<string, number> = {};
    for (const row of refundedPaymentsAll) {
      refundedByCurrency[row.currency] = Number(
        ((refundedByCurrency[row.currency] || 0) + Number(row._sum.refundedAmount || 0)).toFixed(2)
      );
    }

    return {
      subscriptions: {
        active: activeSubs,
        trialing: trialingSubs,
        pastDue: pastDueSubs,
        cancelled: cancelledSubs,
      },
      revenue: {
        mrrByCurrency,
        totalByCurrency: totalRevenueByCurrency,
        last30dByCurrency: revenue30dByCurrency,
        refundedByCurrency,
        byProvider: revenueByProvider,
      },
      health: {
        failedPayments30d,
        webhookFailures24h,
      },
    };
  }

  async testGatewayConnection(provider: PaymentProviderName) {
    const settings = await gatewayConfigService.getSettings(true);
    if (provider === 'stripe') {
      return stripeProvider.testConnection(settings.paymentMode);
    }
    return razorpayProvider.testConnection(settings.paymentMode);
  }

  async listSubscriptions(params: {
    page?: number;
    limit?: number;
    status?: string;
    provider?: string;
    search?: string;
  }) {
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(100, Math.max(1, params.limit || 20));
    const skip = (page - 1) * limit;

    const where: Prisma.SubscriptionWhereInput = {};
    if (params.status) where.status = params.status;
    if (params.provider) where.provider = params.provider;
    if (params.search?.trim()) {
      const q = params.search.trim();
      where.OR = [
        { providerSubscriptionId: { contains: q, mode: 'insensitive' } },
        { planId: { contains: q, mode: 'insensitive' } },
        { user: { email: { contains: q, mode: 'insensitive' } } },
        { user: { fullName: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [subscriptions, total] = await Promise.all([
      prisma.subscription.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip,
        take: limit,
        include: {
          user: {
            select: { id: true, email: true, fullName: true, subscriptionTier: true },
          },
        },
      }),
      prisma.subscription.count({ where }),
    ]);

    return {
      subscriptions,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async listPayments(params: {
    page?: number;
    limit?: number;
    status?: string;
    provider?: string;
    currency?: string;
    search?: string;
  }) {
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(100, Math.max(1, params.limit || 20));
    const skip = (page - 1) * limit;

    const where: Prisma.PaymentWhereInput = {};
    if (params.status) where.status = params.status;
    if (params.provider) where.provider = params.provider;
    if (params.currency) where.currency = params.currency.toUpperCase();
    if (params.search?.trim()) {
      const q = params.search.trim();
      where.OR = [
        { providerPaymentId: { contains: q, mode: 'insensitive' } },
        { stripePaymentIntentId: { contains: q, mode: 'insensitive' } },
        { user: { email: { contains: q, mode: 'insensitive' } } },
        { user: { fullName: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [payments, total] = await Promise.all([
      prisma.payment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        include: {
          user: {
            select: { id: true, email: true, fullName: true },
          },
        },
      }),
      prisma.payment.count({ where }),
    ]);

    return {
      payments: payments.map((p) => ({
        ...p,
        amount: Number(p.amount),
        refundedAmount: p.refundedAmount ? Number(p.refundedAmount) : null,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async refundPayment(
    paymentId: string,
    input: { amount?: number; reason?: string }
  ) {
    const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) {
      throw new NotFoundError('Payment record not found', 'PAYMENT_NOT_FOUND');
    }

    if (payment.status !== 'succeeded' && payment.status !== 'partially_refunded') {
      throw new BadRequestError(
        `Payment in status "${payment.status}" cannot be refunded.`,
        'PAYMENT_NOT_REFUNDABLE'
      );
    }

    const totalAmount = Number(payment.amount);
    const alreadyRefunded = Number(payment.refundedAmount || 0);
    const maxRefundable = Number((totalAmount - alreadyRefunded).toFixed(2));

    if (maxRefundable <= 0) {
      throw new BadRequestError('Payment has already been fully refunded.', 'ALREADY_REFUNDED');
    }

    const refundAmount = input.amount !== undefined ? Number(input.amount) : maxRefundable;
    if (refundAmount <= 0 || refundAmount > maxRefundable) {
      throw new BadRequestError(
        `Refund amount must be between 0.01 and ${maxRefundable.toFixed(2)} ${payment.currency}.`,
        'INVALID_REFUND_AMOUNT'
      );
    }

    const settings = await gatewayConfigService.getSettings(true);
    const amountMinorUnits = Math.round(refundAmount * 100);
    let refundResult: { refundId: string; amount: number; currency: string; status: string };

    if (payment.provider === 'stripe') {
      refundResult = await stripeProvider.refundPayment({
        mode: settings.paymentMode,
        paymentIntentId: payment.stripePaymentIntentId || payment.providerPaymentId,
        chargeId: payment.stripeChargeId,
        amountMinorUnits,
        reason: 'requested_by_customer',
      });
    } else if (payment.provider === 'razorpay') {
      if (!payment.providerPaymentId) {
        throw new BadRequestError(
          'Payment is missing Razorpay payment ID',
          'PAYMENT_REFERENCE_MISSING'
        );
      }
      refundResult = await razorpayProvider.refundPayment({
        mode: settings.paymentMode,
        providerPaymentId: payment.providerPaymentId,
        amountMinorUnits,
        reason: input.reason,
      });
    } else {
      throw new BadRequestError(
        `Manual refunds are not supported for provider "${payment.provider}"`,
        'REFUND_NOT_SUPPORTED'
      );
    }

    const nextRefundedTotal = Number((alreadyRefunded + refundAmount).toFixed(2));
    const isFull = nextRefundedTotal >= totalAmount;

    const updated = await prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: isFull ? 'refunded' : 'partially_refunded',
        refundedAmount: new Prisma.Decimal(nextRefundedTotal),
        providerRefundId: refundResult.refundId,
        refundedAt: new Date(),
      },
    });

    return {
      before: {
        ...payment,
        amount: totalAmount,
        refundedAmount: payment.refundedAmount ? Number(payment.refundedAmount) : null,
      },
      after: {
        ...updated,
        amount: Number(updated.amount),
        refundedAmount: updated.refundedAmount ? Number(updated.refundedAmount) : null,
      },
      refund: refundResult,
    };
  }

  async listWebhookEvents(params: {
    page?: number;
    limit?: number;
    provider?: string;
    status?: string;
    eventType?: string;
  }) {
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(100, Math.max(1, params.limit || 25));
    const skip = (page - 1) * limit;

    const where: Prisma.WebhookEventWhereInput = {};
    if (params.provider) where.provider = params.provider;
    if (params.status) where.status = params.status;
    if (params.eventType?.trim()) {
      where.eventType = { contains: params.eventType.trim(), mode: 'insensitive' };
    }

    const [events, total] = await Promise.all([
      prisma.webhookEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.webhookEvent.count({ where }),
    ]);

    return {
      events,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async syncPlanWithGateway(
    planId: string,
    input: {
      provider: PaymentProviderName;
      billingCycle: BillingCycle;
      currency?: string;
      action: 'validate' | 'create';
    }
  ) {
    const plan = await prisma.subscriptionPlan.findUnique({ where: { id: planId } });
    if (!plan) {
      throw new NotFoundError('Subscription plan not found', 'PLAN_NOT_FOUND');
    }

    const settings = await gatewayConfigService.getSettings(true);
    const providerIds = (
      plan.providerIds && typeof plan.providerIds === 'object' ? plan.providerIds : {}
    ) as PlanProviderIds;

    const key =
      input.provider === 'stripe'
        ? input.billingCycle === 'yearly'
          ? 'stripeYearly'
          : 'stripeMonthly'
        : input.billingCycle === 'yearly'
          ? 'razorpayYearly'
          : 'razorpayMonthly';

    const preferredCurrency = input.currency || (input.provider === 'razorpay' ? 'INR' : 'USD');
    const { amount, currency } = resolvePlanPriceForCurrency(
      plan,
      input.billingCycle,
      preferredCurrency
    );

    if (input.provider === 'stripe') {
      if (input.action === 'create' && (currency !== preferredCurrency || amount <= 0)) {
        throw new BadRequestError(
          `Please set a positive ${preferredCurrency} ${input.billingCycle} price under Pricing and save the plan before auto-creating a Stripe ${preferredCurrency} price.`,
          'REGIONAL_PRICE_REQUIRED'
        );
      }

      const result = await stripeProvider.validateOrCreatePrice({
        mode: settings.paymentMode,
        existingPriceId: providerIds[key],
        planSlug: plan.slug,
        planName: plan.name,
        billingCycle: input.billingCycle,
        amount,
        currency,
        createIfMissing: input.action === 'create',
      });

      if (result.created && result.priceId) {
        await prisma.subscriptionPlan.update({
          where: { id: plan.id },
          data: {
            providerIds: { ...providerIds, [key]: result.priceId } as Prisma.InputJsonValue,
          },
        });
      }

      return { ...result, field: key };
    }

    if (input.action === 'create' && (currency !== preferredCurrency || amount <= 0)) {
      throw new BadRequestError(
        `Please set a positive ${preferredCurrency} ${input.billingCycle} price under Pricing and save the plan before auto-creating a Razorpay ${preferredCurrency} plan.`,
        'REGIONAL_PRICE_REQUIRED'
      );
    }

    const result = await razorpayProvider.validateOrCreatePlan({
      mode: settings.paymentMode,
      existingPlanId: providerIds[key],
      planSlug: plan.slug,
      planName: plan.name,
      billingCycle: input.billingCycle,
      amount,
      currency,
      createIfMissing: input.action === 'create',
    });

    if (result.created && result.planId) {
      await prisma.subscriptionPlan.update({
        where: { id: plan.id },
        data: {
          providerIds: { ...providerIds, [key]: result.planId } as Prisma.InputJsonValue,
        },
      });
    }

    return { ...result, priceId: result.planId, field: key };
  }

  async cancelSubscription(id: string, immediate: boolean) {
    return billingService.cancelSubscriptionRecord(id, immediate);
  }

  async syncSubscription(id: string) {
    return billingService.syncSubscriptionFromGateway(id);
  }

  async retryWebhook(id: string) {
    return billingService.reprocessStoredWebhookEvent(id);
  }
}

export const adminBillingService = new AdminBillingService();
