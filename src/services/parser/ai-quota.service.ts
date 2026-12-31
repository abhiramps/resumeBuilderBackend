import { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { AiQuotaInfo } from '../../types/parser.types';
import { logger } from '../../utils/logger';
import { resolveEffectiveTier } from '../billing/entitlement.service';

const DEFAULT_FREE_AI_IMPORT_QUOTA = 3;
const DEFAULT_PRO_AI_IMPORT_QUOTA = 50;

interface StoredAiImportUsage {
  period?: string;
  count?: number;
  lastUsedAt?: string;
}

export function currentImportPeriod(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function getConfiguredFreeLimit(): number {
  const parsed = parseInt(process.env.AI_IMPORT_FREE_QUOTA || '', 10);
  if (!Number.isNaN(parsed) && parsed >= 0) return parsed;
  return DEFAULT_FREE_AI_IMPORT_QUOTA;
}

function readMonthlyUsage(preferences: unknown, now: Date = new Date()): { count: number } {
  const prefs = (
    preferences && typeof preferences === 'object' ? preferences : {}
  ) as Record<string, unknown>;
  const usage = (
    prefs.aiImportUsage && typeof prefs.aiImportUsage === 'object' ? prefs.aiImportUsage : {}
  ) as StoredAiImportUsage;

  const activePeriod = currentImportPeriod(now);

  // Monthly window: prefer explicit period; fall back to lastUsedAt month for legacy records.
  if (typeof usage.period === 'string') {
    if (usage.period !== activePeriod) return { count: 0 };
  } else if (typeof usage.lastUsedAt === 'string') {
    const parsedDate = new Date(usage.lastUsedAt);
    if (Number.isNaN(parsedDate.getTime()) || currentImportPeriod(parsedDate) !== activePeriod) {
      return { count: 0 };
    }
  } else {
    return { count: 0 };
  }

  return { count: typeof usage.count === 'number' && usage.count >= 0 ? usage.count : 0 };
}

/**
 * Persistent per-user monthly AI resume import quota service.
 * Tracks usage in `users.preferences.aiImportUsage` (JSONB) — zero DB migration required.
 * - Free tier: 3 AI-enhanced parses / month (default, overridable via SubscriptionPlan.limits.aiImports or AI_IMPORT_FREE_QUOTA)
 * - Pro tier: 50 AI-enhanced parses / month
 * - Enterprise / admin / super_admin: unlimited (-1)
 */
export class AiImportQuotaService {
  async getQuota(userId?: string): Promise<AiQuotaInfo> {
    if (!userId) {
      const limit = getConfiguredFreeLimit();
      return { used: 0, limit, remaining: limit };
    }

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

      if (!user) {
        const limit = getConfiguredFreeLimit();
        return { used: 0, limit, remaining: limit };
      }

      const { count: used } = readMonthlyUsage(user.preferences);

      // Admins & enterprise users get unlimited AI parses
      const tier = resolveEffectiveTier(user);
      if (user.role === 'admin' || user.role === 'super_admin' || tier === 'enterprise') {
        return { used, limit: -1, remaining: -1 };
      }

      let limit = tier === 'pro' ? DEFAULT_PRO_AI_IMPORT_QUOTA : getConfiguredFreeLimit();

      // Respect CMS SubscriptionPlan.limits.aiImports (and free_max_ai_imports setting) if configured
      try {
        const plan = await prisma.subscriptionPlan.findUnique({
          where: { slug: tier },
          select: { limits: true },
        });
        const planLimits = plan?.limits as Record<string, unknown> | null;
        if (planLimits && typeof planLimits.aiImports === 'number') {
          limit = planLimits.aiImports;
        } else if (tier === 'free') {
          const freeSetting = await prisma.systemSetting.findUnique({
            where: { key: 'free_max_ai_imports' },
            select: { value: true },
          });
          if (freeSetting && typeof freeSetting.value === 'number') {
            limit = freeSetting.value;
          }
        }
      } catch {
        // Ignore if CMS tables are unavailable in tests
      }

      if (limit === -1) {
        return { used, limit: -1, remaining: -1 };
      }

      return {
        used,
        limit,
        remaining: Math.max(0, limit - used),
      };
    } catch (err) {
      logger.warn('Failed to read AI import quota; falling back to default limit', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
      const limit = getConfiguredFreeLimit();
      return { used: 0, limit, remaining: limit };
    }
  }

  /**
   * Increment user's AI import usage count after a successful AI enhancement.
   * Returns the updated quota info.
   */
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

      const prefs = (user?.preferences && typeof user.preferences === 'object'
        ? user.preferences
        : {}) as Record<string, unknown>;
      const nextCount = current.used + 1;

      await prisma.user.update({
        where: { id: userId },
        data: {
          preferences: {
            ...prefs,
            aiImportUsage: {
              period: currentImportPeriod(),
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
      logger.warn('Failed to record AI import usage', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
      return this.getQuota(userId);
    }
  }
}
