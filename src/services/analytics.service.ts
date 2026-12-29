import { prisma } from '../utils/prisma';

export type AnalyticsRange = '7d' | '30d' | '90d';

const RANGE_DAYS: Record<AnalyticsRange, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

function toDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export class AnalyticsService {
  /**
   * Overview KPIs, tier distribution, and recent activity
   */
  async getOverview() {
    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const [
      totalUsers,
      activeUsers7d,
      activeUsers30d,
      newUsers7d,
      newUsers30d,
      totalResumes,
      publishedResumes,
      publicResumes,
      resumeAgg,
      paidUsers,
      tierGroups,
      recentUsers,
      recentResumes,
      activeSubscriptions,
      revenue30dGroups,
    ] = await Promise.all([
      prisma.user.count({ where: { deletedAt: null } }),
      prisma.user.count({ where: { deletedAt: null, lastLoginAt: { gte: sevenDaysAgo } } }),
      prisma.user.count({ where: { deletedAt: null, lastLoginAt: { gte: thirtyDaysAgo } } }),
      prisma.user.count({ where: { deletedAt: null, createdAt: { gte: sevenDaysAgo } } }),
      prisma.user.count({ where: { deletedAt: null, createdAt: { gte: thirtyDaysAgo } } }),
      prisma.resume.count({ where: { deletedAt: null } }),
      prisma.resume.count({ where: { deletedAt: null, status: 'published' } }),
      prisma.resume.count({ where: { deletedAt: null, isPublic: true } }),
      prisma.resume.aggregate({
        where: { deletedAt: null },
        _sum: { exportCount: true, viewCount: true },
      }),
      prisma.user.count({
        where: {
          deletedAt: null,
          subscriptionTier: { not: 'free' },
          subscriptionStatus: 'active',
        },
      }),
      prisma.user.groupBy({
        by: ['subscriptionTier'],
        where: { deletedAt: null },
        _count: { id: true },
      }),
      prisma.user.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: {
          id: true,
          email: true,
          fullName: true,
          role: true,
          subscriptionTier: true,
          createdAt: true,
        },
      }),
      prisma.resume.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: {
          id: true,
          title: true,
          templateId: true,
          status: true,
          createdAt: true,
          user: {
            select: { email: true, fullName: true },
          },
        },
      }),
      prisma.subscription.count({
        where: { status: { in: ['active', 'trialing'] } },
      }),
      prisma.payment.groupBy({
        by: ['currency'],
        where: {
          status: { in: ['succeeded', 'partially_refunded'] },
          createdAt: { gte: thirtyDaysAgo },
        },
        _sum: { amount: true, refundedAmount: true },
      }),
    ]);

    const revenue30dByCurrency: Record<string, number> = {};
    for (const row of revenue30dGroups) {
      const net = Math.max(0, Number(row._sum.amount || 0) - Number(row._sum.refundedAmount || 0));
      revenue30dByCurrency[row.currency] = Number(net.toFixed(2));
    }

    return {
      kpis: {
        totalUsers,
        activeUsers7d,
        activeUsers30d,
        newUsers7d,
        newUsers30d,
        totalResumes,
        publishedResumes,
        publicResumes,
        totalExports: resumeAgg._sum.exportCount || 0,
        totalViews: resumeAgg._sum.viewCount || 0,
        paidUsers,
        activeSubscriptions,
        revenue30dByCurrency,
      },
      tierDistribution: tierGroups.map((g) => ({
        tier: g.subscriptionTier,
        count: g._count.id,
      })),
      recentUsers,
      recentResumes,
    };
  }

  /**
   * Daily timeseries buckets for user signups & resumes created
   */
  async getTimeseries(range: AnalyticsRange = '30d') {
    const days = RANGE_DAYS[range] || 30;
    const now = new Date();
    const startDate = new Date(now.getTime() - (days - 1) * 24 * 60 * 60 * 1000);
    startDate.setUTCHours(0, 0, 0, 0);

    const [users, resumes] = await Promise.all([
      prisma.user.findMany({
        where: { createdAt: { gte: startDate }, deletedAt: null },
        select: { createdAt: true },
      }),
      prisma.resume.findMany({
        where: { createdAt: { gte: startDate }, deletedAt: null },
        select: { createdAt: true },
      }),
    ]);

    // Pre-populate all days so chart has continuous X-axis with zero-filled gaps
    const buckets = new Map<string, { date: string; users: number; resumes: number }>();
    for (let i = 0; i < days; i++) {
      const d = new Date(startDate.getTime() + i * 24 * 60 * 60 * 1000);
      const key = toDateKey(d);
      buckets.set(key, { date: key, users: 0, resumes: 0 });
    }

    for (const u of users) {
      const bucket = buckets.get(toDateKey(u.createdAt));
      if (bucket) bucket.users += 1;
    }

    for (const r of resumes) {
      const bucket = buckets.get(toDateKey(r.createdAt));
      if (bucket) bucket.resumes += 1;
    }

    return {
      range,
      points: Array.from(buckets.values()),
    };
  }

  /**
   * Resume count and export count breakdown per template
   */
  async getTemplateUsage() {
    const [grouped, templates] = await Promise.all([
      prisma.resume.groupBy({
        by: ['templateId'],
        where: { deletedAt: null },
        _count: { id: true },
        _sum: { exportCount: true, viewCount: true },
        orderBy: { _count: { id: 'desc' } },
      }),
      prisma.resumeTemplate.findMany({
        select: { slug: true, name: true, requiredTier: true, isActive: true },
      }),
    ]);

    const metaMap = new Map(templates.map((t) => [t.slug, t]));

    return grouped.map((row) => {
      const meta = metaMap.get(row.templateId);
      return {
        templateId: row.templateId,
        name: meta?.name || row.templateId,
        requiredTier: meta?.requiredTier || 'free',
        isActive: meta?.isActive ?? true,
        resumeCount: row._count.id,
        exportCount: row._sum.exportCount || 0,
        viewCount: row._sum.viewCount || 0,
      };
    });
  }
}
