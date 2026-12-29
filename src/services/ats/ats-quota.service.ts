import { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { AiQuotaInfo } from '../../types/parser.types';
import { logger } from '../../utils/logger';
import { resolveEffectiveTier } from '../billing/entitlement.service';

const DEFAULT_FREE_ATS_QUOTA = 5;
const DEFAULT_PRO_ATS_QUOTA = 50;

interface StoredAtsUsage {
  period?: string;
  count?: number;
  lastUsedAt?: string;
}

export function currentPeriod(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function getConfiguredFreeLimit(): number {
  const parsed = parseInt(process.env.AI_ATS_FREE_QUOTA || '', 10);
  if (!Number.isNaN(parsed) && parsed >= 0) return parsed;
  return DEFAULT_FREE_ATS_QUOTA;
}

function readUsage(preferences: unknown): { count: number } {
  const prefs = (preferences && typeof preferences === 'object' ? preferences : {}) as Record<
    string,
    unknown
  >;
  const usage = (
    prefs.aiAtsUsage && typeof prefs.aiAtsUsage === 'object' ? prefs.aiAtsUsage : {}
  ) as StoredAtsUsage;
  // Monthly window: usage from a previous period does not count.
  if (usage.period !== currentPeriod()) return { count: 0 };
  return { count: typeof usage.count === 'number' && usage.count >= 0 ? usage.count : 0 };
}

/**
 * Per-user monthly AI ATS analysis quota.
 * Stored in `users.preferences.aiAtsUsage` (JSONB) — no DB migration required.
 * - Free: 5 / month (AI_ATS_FREE_QUOTA, SubscriptionPlan.limits.aiAtsChecks, setting free_max_ai_ats_checks)
 * - Pro: 50 / month
 * - Enterprise / admin / super_admin: unlimited (-1)
 */
export class AiAtsQuotaService {
  async getQuota(userId?: string): Promise<AiQuotaInfo> {
    const fallback = (): AiQuotaInfo => {
      const limit = getConfiguredFreeLimit();
      return { used: 0, limit, remaining: limit };
    };
    if (!userId) return fallback();

    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          subscriptionTier: true,
          subscriptionStatus: true,
          subscriptionExpiresAt: true,
          role: true,
          preferences: true,
        },
      });
      if (!user) return fallback();

      const { count: used } = readUsage(user.preferences);
      const tier = resolveEffectiveTier(user);

      if (user.role === 'admin' || user.role === 'super_admin' || tier === 'enterprise') {
        return { used, limit: -1, remaining: -1 };
      }

      let limit = tier === 'pro' ? DEFAULT_PRO_ATS_QUOTA : getConfiguredFreeLimit();

      try {
        const plan = await prisma.subscriptionPlan.findUnique({
          where: { slug: tier },
          select: { limits: true },
        });
        const planLimits = plan?.limits as Record<string, unknown> | null;
        if (planLimits && typeof planLimits.aiAtsChecks === 'number') {
          limit = planLimits.aiAtsChecks;
        } else if (tier === 'free') {
          const setting = await prisma.systemSetting.findUnique({
            where: { key: 'free_max_ai_ats_checks' },
            select: { value: true },
          });
          if (setting && typeof setting.value === 'number') limit = setting.value;
        }
      } catch {
        // CMS tables unavailable (e.g. tests) — keep defaults
      }

      if (limit === -1) return { used, limit: -1, remaining: -1 };
      return { used, limit, remaining: Math.max(0, limit - used) };
    } catch (err) {
      logger.warn('Failed to read AI ATS quota; using default', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
      return fallback();
    }
  }

  async recordUsage(userId?: string): Promise<AiQuotaInfo> {
    if (!userId) {
      const limit = getConfiguredFreeLimit();
      return { used: 1, limit, remaining: Math.max(0, limit - 1) };
    }

    try {
      const current = await this.getQuota(userId);
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { preferences: true },
      });
      const prefs = (
        user?.preferences && typeof user.preferences === 'object' ? user.preferences : {}
      ) as Record<string, unknown>;
      const nextCount = current.used + 1;

      await prisma.user.update({
        where: { id: userId },
        data: {
          preferences: {
            ...prefs,
            aiAtsUsage: {
              period: currentPeriod(),
              count: nextCount,
              lastUsedAt: new Date().toISOString(),
            },
          } as Prisma.InputJsonValue,
        },
      });

      return {
        used: nextCount,
        limit: current.limit,
        remaining: current.limit === -1 ? -1 : Math.max(0, current.limit - nextCount),
      };
    } catch (err) {
      logger.warn('Failed to record AI ATS usage', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
      return this.getQuota(userId);
    }
  }
}
