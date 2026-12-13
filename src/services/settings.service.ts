import { prisma } from '../utils/prisma';

export class SettingsService {
  /**
   * Return public system settings (as a key-value map) and active subscription plans
   */
  async getPublicConfig() {
    const [settingsRows, plans] = await Promise.all([
      prisma.systemSetting.findMany({
        where: { isPublic: true },
        select: { key: true, value: true },
      }),
      prisma.subscriptionPlan.findMany({
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          slug: true,
          name: true,
          description: true,
          priceMonthly: true,
          priceYearly: true,
          currency: true,
          features: true,
          limits: true,
          sortOrder: true,
        },
      }),
    ]);

    const settings: Record<string, unknown> = {};
    for (const row of settingsRows) {
      settings[row.key] = row.value;
    }

    return {
      settings,
      plans: plans.map((p) => ({
        ...p,
        priceMonthly: Number(p.priceMonthly),
        priceYearly: Number(p.priceYearly),
      })),
    };
  }
}
