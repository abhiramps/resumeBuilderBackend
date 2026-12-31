import { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { ConflictError, NotFoundError } from '../utils/errors';

export interface PlanInput {
  slug: string;
  name: string;
  description?: string | null;
  priceMonthly: number;
  priceYearly: number;
  currency?: string;
  regionalPricing?: Record<string, { monthly: number; yearly: number }>;
  features?: string[];
  limits?: Record<string, unknown>;
  providerIds?: Record<string, string | null>;
  isActive?: boolean;
  sortOrder?: number;
}

function serializePlan<T extends { priceMonthly: unknown; priceYearly: unknown }>(plan: T) {
  return {
    ...plan,
    priceMonthly: Number(plan.priceMonthly),
    priceYearly: Number(plan.priceYearly),
  };
}

export class PlanService {
  async listAllPlans() {
    const plans = await prisma.subscriptionPlan.findMany({
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return plans.map(serializePlan);
  }

  async createPlan(input: PlanInput) {
    const existing = await prisma.subscriptionPlan.findUnique({ where: { slug: input.slug } });
    if (existing) {
      throw new ConflictError(`Plan with slug "${input.slug}" already exists`, 'PLAN_SLUG_EXISTS');
    }

    const created = await prisma.subscriptionPlan.create({
      data: {
        slug: input.slug,
        name: input.name,
        description: input.description || null,
        priceMonthly: new Prisma.Decimal(input.priceMonthly),
        priceYearly: new Prisma.Decimal(input.priceYearly),
        currency: (input.currency || 'USD').toUpperCase(),
        regionalPricing: (input.regionalPricing || {}) as Prisma.InputJsonValue,
        features: (input.features || []) as Prisma.InputJsonValue,
        limits: (input.limits || {}) as Prisma.InputJsonValue,
        providerIds: (input.providerIds || {}) as Prisma.InputJsonValue,
        isActive: input.isActive ?? false,
        sortOrder: input.sortOrder ?? 10,
      },
    });

    return serializePlan(created);
  }

  async updatePlan(id: string, updates: Partial<Omit<PlanInput, 'slug'>>) {
    const existing = await prisma.subscriptionPlan.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundError('Subscription plan not found', 'PLAN_NOT_FOUND');
    }

    const data: Prisma.SubscriptionPlanUpdateInput = {};
    if (updates.name !== undefined) data.name = updates.name;
    if (updates.description !== undefined) data.description = updates.description || null;
    if (updates.priceMonthly !== undefined) {
      data.priceMonthly = new Prisma.Decimal(updates.priceMonthly);
    }
    if (updates.priceYearly !== undefined) {
      data.priceYearly = new Prisma.Decimal(updates.priceYearly);
    }
    if (updates.currency !== undefined) data.currency = updates.currency.toUpperCase();
    if (updates.regionalPricing !== undefined) {
      data.regionalPricing = updates.regionalPricing as Prisma.InputJsonValue;
    }
    if (updates.features !== undefined) {
      data.features = updates.features as Prisma.InputJsonValue;
    }
    if (updates.limits !== undefined) {
      data.limits = updates.limits as Prisma.InputJsonValue;
    }
    if (updates.providerIds !== undefined) {
      data.providerIds = updates.providerIds as Prisma.InputJsonValue;
    }
    if (updates.isActive !== undefined) data.isActive = updates.isActive;
    if (updates.sortOrder !== undefined) data.sortOrder = updates.sortOrder;

    const updated = await prisma.subscriptionPlan.update({
      where: { id },
      data,
    });

    return {
      before: serializePlan(existing),
      after: serializePlan(updated),
    };
  }
}
