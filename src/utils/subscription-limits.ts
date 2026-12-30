import { prisma } from './prisma';
import { resolveEffectiveTier } from '../services/billing/entitlement.service';
import { NotFoundError, QuotaExceededError } from './errors';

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

export interface ResumeQuotaStatus {
  allowed: boolean;
  used: number;
  limit: number;
  remaining: number;
  plan: string;
}

function formatPlanLabel(slug: string): string {
  if (!slug) return 'current';
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}

export const getResumeQuotaStatus = async (userId: string): Promise<ResumeQuotaStatus> => {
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
    throw new NotFoundError('User profile not found', 'USER_NOT_FOUND');
  }

  const tier = resolveEffectiveTier(user);
  const defaultLimits = SUBSCRIPTION_LIMITS[tier as keyof typeof SUBSCRIPTION_LIMITS];
  let limit: number = defaultLimits ? defaultLimits.max_resumes : SUBSCRIPTION_LIMITS.free.max_resumes;

  // Prefer CMS-configured SubscriptionPlan / SystemSetting limits when available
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

  const used = user.resumeCount;

  // -1 means unlimited
  if (limit === -1) {
    return { allowed: true, used, limit: -1, remaining: -1, plan: tier };
  }

  return {
    allowed: used < limit,
    used,
    limit,
    remaining: Math.max(0, limit - used),
    plan: tier,
  };
};

export const assertCanCreateResume = async (userId: string): Promise<ResumeQuotaStatus> => {
  const status = await getResumeQuotaStatus(userId);
  if (!status.allowed) {
    const planLabel = formatPlanLabel(status.plan);
    throw new QuotaExceededError(
      403,
      `You've reached your ${planLabel} plan limit of ${status.limit} ${
        status.limit === 1 ? 'resume' : 'resumes'
      } (${status.used}/${status.limit}). Delete an existing resume or upgrade your plan to create more.`,
      'RESUME_LIMIT_REACHED',
      {
        resource: 'resumes',
        used: status.used,
        limit: status.limit,
        remaining: 0,
        plan: status.plan,
        upgradeUrl: '/pricing',
      }
    );
  }
  return status;
};

export const checkSubscriptionLimits = async (
  userId: string,
  limitType: keyof typeof SUBSCRIPTION_LIMITS.free
): Promise<boolean> => {
  if (limitType === 'max_resumes') {
    const status = await getResumeQuotaStatus(userId);
    return status.allowed;
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      role: true,
      subscriptionTier: true,
      subscriptionStatus: true,
      subscriptionExpiresAt: true,
    },
  });

  if (!user) {
    throw new NotFoundError('User profile not found', 'USER_NOT_FOUND');
  }

  const tier = resolveEffectiveTier(user);
  const defaultLimits = SUBSCRIPTION_LIMITS[tier as keyof typeof SUBSCRIPTION_LIMITS];
  const limit: number = defaultLimits ? defaultLimits[limitType] : 0;
  return limit === -1 || limit > 0;
};
