import request from 'supertest';
import { app } from '../../src/handlers/admin';
import { prisma } from '../../src/utils/prisma';
import { supabase } from '../../src/utils/supabase';
import { evictRoleCache, evictToken } from '../../src/middleware/auth.middleware';

jest.mock('../../src/utils/supabase', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(),
    },
  },
}));

jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
    },
    systemSetting: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    subscriptionPlan: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    adminAuditLog: {
      create: jest.fn(),
    },
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  },
}));

const mockedGetUser = supabase.auth.getUser as jest.Mock;
const mockedUserFindUnique = prisma.user.findUnique as jest.Mock;

function mockAdminAuth(token = 'admin-jwt') {
  mockedGetUser.mockResolvedValueOnce({
    data: {
      user: {
        id: 'admin-1',
        email: 'admin@example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
      },
    },
    error: null,
  });
  mockedUserFindUnique.mockResolvedValueOnce({ role: 'admin', isActive: true });
  return `Bearer ${token}`;
}

describe('Admin Phase 4 Handler (Settings & Subscription Plans)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    evictRoleCache();
    evictToken('admin-jwt');
  });

  it('GET /admin/settings returns all system settings', async () => {
    const authHeader = mockAdminAuth();
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'maintenance_mode', value: false, category: 'general', isPublic: true },
    ]);

    const res = await request(app).get('/admin/settings').set('Authorization', authHeader);
    expect(res.status).toBe(200);
    expect(res.body.settings).toHaveLength(1);
    expect(res.body.settings[0].key).toBe('maintenance_mode');
  });

  it('PUT /admin/settings/bulk updates multiple settings and records audit log', async () => {
    const authHeader = mockAdminAuth();
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'maintenance_mode', value: false },
      { key: 'billing_enabled', value: false },
    ]);
    (prisma.systemSetting.update as jest.Mock)
      .mockResolvedValueOnce({ key: 'maintenance_mode', value: true })
      .mockResolvedValueOnce({ key: 'billing_enabled', value: true });

    const res = await request(app)
      .put('/admin/settings/bulk')
      .set('Authorization', authHeader)
      .send({
        settings: [
          { key: 'maintenance_mode', value: true },
          { key: 'billing_enabled', value: true },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.settings).toHaveLength(2);
    expect(prisma.adminAuditLog.create).toHaveBeenCalledTimes(1);
  });

  it('POST /admin/plans creates a plan with Stripe & Razorpay provider IDs', async () => {
    const authHeader = mockAdminAuth();
    (prisma.subscriptionPlan.findUnique as jest.Mock).mockResolvedValueOnce(null);
    (prisma.subscriptionPlan.create as jest.Mock).mockResolvedValueOnce({
      id: 'plan-1',
      slug: 'enterprise',
      name: 'Enterprise',
      priceMonthly: '29.00',
      priceYearly: '290.00',
      currency: 'USD',
      providerIds: { stripeMonthly: 'price_123', razorpayMonthly: 'plan_abc' },
      isActive: true,
    });

    const res = await request(app)
      .post('/admin/plans')
      .set('Authorization', authHeader)
      .send({
        slug: 'enterprise',
        name: 'Enterprise',
        priceMonthly: 29,
        priceYearly: 290,
        currency: 'USD',
        providerIds: { stripeMonthly: 'price_123', razorpayMonthly: 'plan_abc' },
        isActive: true,
      });

    expect(res.status).toBe(201);
    expect(res.body.plan.priceMonthly).toBe(29);
    expect(prisma.adminAuditLog.create).toHaveBeenCalledTimes(1);
  });

  it('PUT /admin/plans/:id updates an existing plan', async () => {
    const authHeader = mockAdminAuth();
    (prisma.subscriptionPlan.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'plan-1',
      slug: 'pro',
      priceMonthly: '9.00',
      priceYearly: '79.00',
    });
    (prisma.subscriptionPlan.update as jest.Mock).mockResolvedValueOnce({
      id: 'plan-1',
      slug: 'pro',
      priceMonthly: '12.00',
      priceYearly: '99.00',
      isActive: true,
    });

    const res = await request(app)
      .put('/admin/plans/plan-1')
      .set('Authorization', authHeader)
      .send({ priceMonthly: 12, priceYearly: 99, isActive: true });

    expect(res.status).toBe(200);
    expect(res.body.plan.priceMonthly).toBe(12);
    expect(prisma.adminAuditLog.create).toHaveBeenCalledTimes(1);
  });
});
