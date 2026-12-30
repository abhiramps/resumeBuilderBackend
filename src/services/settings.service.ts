import { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { NotFoundError } from '../utils/errors';
import {
  deriveActivePaymentProvider,
  evictGatewayConfigCache,
  gatewayConfigService,
} from './billing/gateway-config.service';

export class SettingsService {
  /**
   * Return public system settings (as a key-value map), active subscription plans,
   * and sanitized public billing gateway availability.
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
          regionalPricing: true,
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

    const billing = gatewayConfigService.buildPublicBillingConfigFromRows(settingsRows);

    return {
      settings,
      billing,
      plans: plans.map((p) => ({
        ...p,
        priceMonthly: Number(p.priceMonthly),
        priceYearly: Number(p.priceYearly),
      })),
    };
  }

  /**
   * Admin: list all settings across all categories
   */
  async listAllSettings() {
    return prisma.systemSetting.findMany({
      orderBy: [{ category: 'asc' }, { key: 'asc' }],
    });
  }

  /**
   * Admin: update a single setting by key
   */
  async updateSetting(key: string, value: unknown, adminId: string) {
    const existing = await prisma.systemSetting.findUnique({ where: { key } });
    if (!existing) {
      throw new NotFoundError(`Setting "${key}" not found`, 'SETTING_NOT_FOUND');
    }

    const updated = await prisma.systemSetting.update({
      where: { key },
      data: {
        value: value as Prisma.InputJsonValue,
        updatedBy: adminId,
      },
    });

    if (existing.category === 'billing') {
      evictGatewayConfigCache();
      await this.syncDerivedActiveProvider(adminId);
    }

    return { before: existing, after: updated };
  }

  /**
   * Admin: bulk update multiple settings in one transaction
   */
  async bulkUpdateSettings(updates: Array<{ key: string; value: unknown }>, adminId: string) {
    const keys = updates.map((u) => u.key);
    const existingRows = await prisma.systemSetting.findMany({
      where: { key: { in: keys } },
    });

    const existingMap = new Map(existingRows.map((r) => [r.key, r]));
    for (const key of keys) {
      if (!existingMap.has(key)) {
        throw new NotFoundError(`Setting "${key}" not found`, 'SETTING_NOT_FOUND');
      }
    }

    const updatedRows = await prisma.$transaction(
      updates.map((u) =>
        prisma.systemSetting.update({
          where: { key: u.key },
          data: {
            value: u.value as Prisma.InputJsonValue,
            updatedBy: adminId,
          },
        })
      )
    );

    if (existingRows.some((r) => r.category === 'billing')) {
      evictGatewayConfigCache();
      await this.syncDerivedActiveProvider(adminId);
    }

    return {
      before: existingRows,
      after: updatedRows,
    };
  }

  private async syncDerivedActiveProvider(adminId: string) {
    try {
      const snap = await gatewayConfigService.getSettings(true);
      const derived = deriveActivePaymentProvider(
        snap.billingEnabled,
        snap.stripeEnabled,
        snap.razorpayEnabled
      );
      await prisma.systemSetting.updateMany({
        where: { key: 'active_payment_provider' },
        data: { value: derived as Prisma.InputJsonValue, updatedBy: adminId },
      });
      evictGatewayConfigCache();
    } catch {
      // Best-effort sync
    }
  }
}
