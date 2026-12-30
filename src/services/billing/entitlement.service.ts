import { prisma } from '../../utils/prisma';
import { ForbiddenError } from '../../utils/errors';

export interface EffectiveUserTierInput {
  role?: string | null;
  subscriptionTier?: string | null;
  subscriptionStatus?: string | null;
  subscriptionExpiresAt?: Date | string | null;
}

export interface UserEntitlements {
  effectiveTier: string;
  subscriptionStatus: string;
  subscriptionExpiresAt: Date | null;
  limits: {
    maxResumes: number;
    maxExportsPerMonth: number;
    aiImports: number;
    aiAtsChecks: number;
    premiumTemplates: boolean;
  };
}

const DEFAULT_TIER_LIMITS: Record<
  string,
  {
    maxResumes: number;
    maxExportsPerMonth: number;
    aiImports: number;
    aiAtsChecks: number;
    premiumTemplates: boolean;
  }
> = {
  free: {
    maxResumes: 5,
    maxExportsPerMonth: 10,
    aiImports: 3,
    aiAtsChecks: 5,
    premiumTemplates: false,
  },
  pro: {
    maxResumes: -1,
    maxExportsPerMonth: -1,
    aiImports: 50,
    aiAtsChecks: 50,
    premiumTemplates: true,
  },
  enterprise: {
    maxResumes: -1,
    maxExportsPerMonth: -1,
    aiImports: -1,
    aiAtsChecks: -1,
    premiumTemplates: true,
  },
};

// Small grace window (24h) for renewals/webhook propagation before downgrading an active sub
const EXPIRY_GRACE_MS = 24 * 60 * 60 * 1000;

export function resolveEffectiveTier(
  user: EffectiveUserTierInput,
  now: Date = new Date()
): string {
  const role = (user.role || 'user').toLowerCase();
  if (role === 'admin' || role === 'super_admin') {
    return 'enterprise';
  }

  const rawTier = (user.subscriptionTier || 'free').toLowerCase();
  if (rawTier === 'free') {
    return 'free';
  }

  const status = (user.subscriptionStatus || 'active').toLowerCase();
  if (status === 'expired' || status === 'halted') {
    return 'free';
  }

  const expiresAt = user.subscriptionExpiresAt ? new Date(user.subscriptionExpiresAt) : null;
  if (expiresAt && !Number.isNaN(expiresAt.getTime())) {
    if (status === 'cancelled') {
      return expiresAt.getTime() > now.getTime() ? rawTier : 'free';
    }
    if (status === 'past_due') {
      return expiresAt.getTime() + EXPIRY_GRACE_MS > now.getTime() ? rawTier : 'free';
    }
    if (expiresAt.getTime() + EXPIRY_GRACE_MS < now.getTime()) {
      return 'free';
    }
  } else if (status === 'cancelled') {
    return 'free';
  }

  return rawTier;
}

export class EntitlementService {
  async getUserEntitlements(userId: string): Promise<UserEntitlements> {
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
      return {
        effectiveTier: 'free',
        subscriptionStatus: 'active',
        subscriptionExpiresAt: null,
        limits: { ...DEFAULT_TIER_LIMITS.free },
      };
    }

    const effectiveTier = resolveEffectiveTier(user);
    const baseLimits = {
      ...(DEFAULT_TIER_LIMITS[effectiveTier] || DEFAULT_TIER_LIMITS.free),
    };

    try {
      const plan = await prisma.subscriptionPlan.findUnique({
        where: { slug: effectiveTier },
        select: { limits: true },
      });
      const planLimits = (plan?.limits && typeof plan.limits === 'object'
        ? plan.limits
        : null) as Record<string, unknown> | null;

      if (planLimits) {
        if (typeof planLimits.maxResumes === 'number') baseLimits.maxResumes = planLimits.maxResumes;
        if (typeof planLimits.maxExportsPerMonth === 'number') {
          baseLimits.maxExportsPerMonth = planLimits.maxExportsPerMonth;
        }
        if (typeof planLimits.aiImports === 'number') baseLimits.aiImports = planLimits.aiImports;
        if (typeof planLimits.aiAtsChecks === 'number') {
          baseLimits.aiAtsChecks = planLimits.aiAtsChecks;
        }
        if (typeof planLimits.premiumTemplates === 'boolean') {
          baseLimits.premiumTemplates = planLimits.premiumTemplates;
        }
      }
    } catch {
      // Fallback gracefully when CMS tables are unavailable (e.g., isolated unit tests)
    }

    return {
      effectiveTier,
      subscriptionStatus: user.subscriptionStatus || 'active',
      subscriptionExpiresAt: user.subscriptionExpiresAt,
      limits: baseLimits,
    };
  }

  async assertTemplateAccess(userId: string, templateSlug: string): Promise<void> {
    try {
      const [gatingSetting, template] = await Promise.all([
        prisma.systemSetting.findUnique({
          where: { key: 'enable_premium_templates' },
          select: { value: true },
        }),
        prisma.resumeTemplate.findUnique({
          where: { slug: templateSlug },
          select: { requiredTier: true },
        }),
      ]);

      if (gatingSetting?.value !== true) return;
      if (!template || !template.requiredTier || template.requiredTier === 'free') return;

      const entitlements = await this.getUserEntitlements(userId);
      if (entitlements.limits.premiumTemplates || entitlements.effectiveTier !== 'free') {
        return;
      }

      throw new ForbiddenError(
        'This template requires a paid plan. Upgrade your plan to unlock Pro templates.',
        'PREMIUM_TEMPLATE_REQUIRED',
        {
          resource: 'premium_templates',
          templateSlug,
          requiredTier: template.requiredTier,
          plan: entitlements.effectiveTier,
          upgradeUrl: '/pricing',
        }
      );
    } catch (err) {
      if (err instanceof ForbiddenError) throw err;
      // Do not fail resume operations if CMS lookup is unavailable
    }
  }
}

export const entitlementService = new EntitlementService();
