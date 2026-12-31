jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    subscriptionPlan: {
      findUnique: jest.fn(),
    },
    systemSetting: {
      findUnique: jest.fn(),
    },
  },
}));

import { prisma } from '../../src/utils/prisma';
import {
  AiImportQuotaService,
  currentImportPeriod,
} from '../../src/services/parser/ai-quota.service';

describe('AiImportQuotaService (monthly quota reset)', () => {
  const service = new AiImportQuotaService();
  const thisMonth = currentImportPeriod();

  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.subscriptionPlan.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.systemSetting.findUnique as jest.Mock).mockResolvedValue(null);
  });

  it('counts usage recorded in the current UTC month', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      subscriptionTier: 'free',
      subscriptionStatus: 'active',
      subscriptionExpiresAt: null,
      role: 'user',
      preferences: {
        aiImportUsage: {
          period: thisMonth,
          count: 2,
          lastUsedAt: new Date().toISOString(),
        },
      },
    });

    const quota = await service.getQuota('user-1');
    expect(quota).toEqual({ used: 2, limit: 3, remaining: 1 });
  });

  it('resets usage to 0 when stored period is from a previous month', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      subscriptionTier: 'free',
      subscriptionStatus: 'active',
      subscriptionExpiresAt: null,
      role: 'user',
      preferences: {
        aiImportUsage: {
          period: '2020-01',
          count: 3,
          lastUsedAt: '2020-01-15T00:00:00.000Z',
        },
      },
    });

    const quota = await service.getQuota('user-1');
    expect(quota).toEqual({ used: 0, limit: 3, remaining: 3 });
  });

  it('resets legacy usage without a period field cleanly', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      subscriptionTier: 'pro',
      subscriptionStatus: 'active',
      subscriptionExpiresAt: null,
      role: 'user',
      preferences: {
        aiImportUsage: {
          count: 12,
        },
      },
    });

    const quota = await service.getQuota('user-pro');
    expect(quota).toEqual({ used: 0, limit: 50, remaining: 50 });
  });

  it('respects CMS SubscriptionPlan.limits.aiImports overrides', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      subscriptionTier: 'pro',
      subscriptionStatus: 'active',
      subscriptionExpiresAt: null,
      role: 'user',
      preferences: {
        aiImportUsage: {
          period: thisMonth,
          count: 10,
        },
      },
    });
    (prisma.subscriptionPlan.findUnique as jest.Mock).mockResolvedValue({
      limits: { aiImports: 75 },
    });

    const quota = await service.getQuota('user-pro');
    expect(quota).toEqual({ used: 10, limit: 75, remaining: 65 });
  });

  it('returns unlimited (-1) for admin users', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      subscriptionTier: 'free',
      subscriptionStatus: 'active',
      subscriptionExpiresAt: null,
      role: 'admin',
      preferences: {
        aiImportUsage: {
          period: thisMonth,
          count: 5,
        },
      },
    });

    const quota = await service.getQuota('admin-1');
    expect(quota).toEqual({ used: 5, limit: -1, remaining: -1 });
  });

  it('persists current period when recording usage', async () => {
    (prisma.user.findUnique as jest.Mock)
      .mockResolvedValueOnce({
        subscriptionTier: 'pro',
        subscriptionStatus: 'active',
        subscriptionExpiresAt: null,
        role: 'user',
        preferences: {
          theme: 'light',
          aiImportUsage: {
            period: '2020-01',
            count: 50,
          },
        },
      })
      .mockResolvedValueOnce({
        preferences: {
          theme: 'light',
          aiImportUsage: {
            period: '2020-01',
            count: 50,
          },
        },
      });
    (prisma.user.update as jest.Mock).mockResolvedValue({});

    const next = await service.recordUsage('user-pro');
    expect(next).toEqual({ used: 1, limit: 50, remaining: 49 });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-pro' },
      data: {
        preferences: expect.objectContaining({
          theme: 'light',
          aiImportUsage: expect.objectContaining({
            period: thisMonth,
            count: 1,
          }),
        }),
      },
    });
  });
});
