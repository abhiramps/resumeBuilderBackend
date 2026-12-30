import { prisma } from './prisma';
import { resolveEffectiveTier } from '../services/billing/entitlement.service';

const SUBSCRIPTION_LIMITS = {
  free: {
    max_resumes: 5,
    max_templates: 5,
    ai_generations_per_month: 10,
  },
  pro: {
    max_resumes: 20,
    max_templates: 50,
    ai_generations_per_month: 100,
  },
  enterprise: {
    max_resumes: -1, // unlimited
    max_templates: -1, // unlimited
    ai_generations_per_month: -1, // unlimited
  },
};

export const checkSubscriptionLimits = async (
  userId: string,
  limitType: keyof typeof SUBSCRIPTION_LIMITS.free
): Promise<boolean> => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      role: true,
      subscriptionTier: true,
      subscriptionStatus: true,
      subscriptionExpiresAt: true,
      resumeCount: true,
    },
  });

  if (!user) {
    throw new Error('User not found');
  }

  const tier = resolveEffectiveTier(user);
  const defaultLimits = SUBSCRIPTION_LIMITS[tier as keyof typeof SUBSCRIPTION_LIMITS];
  let limit: number = defaultLimits ? defaultLimits[limitType] : 0;

  // Prefer CMS-configured SubscriptionPlan / SystemSetting limits when available
  if (limitType === 'max_resumes') {
    try {
      const plan = await prisma.subscriptionPlan.findUnique({
        where: { slug: tier },
        select: { limits: true },
      });
      const planLimits = plan?.limits as Record<string, unknown> | null;
      if (planLimits && typeof planLimits.maxResumes === 'number') {
        limit = planLimits.maxResumes;
      } else if (tier === 'free') {
        const freeSetting = await prisma.systemSetting.findUnique({
          where: { key: 'free_max_resumes' },
          select: { value: true },
        });
        if (freeSetting && typeof freeSetting.value === 'number') {
          limit = freeSetting.value;
        }
      }
    } catch {
      // Fall back to static defaults if CMS tables are unavailable
    }
  }

  // -1 means unlimited
  if (limit === -1) {
    return true;
  }

  if (limitType === 'max_resumes') {
    return user.resumeCount < limit;
  }

  return true;
};
