import request from 'supertest';
import { app } from '../../src/handlers/admin';
import { prisma } from '../../src/utils/prisma';
import { supabase } from '../../src/utils/supabase';
import { evictRoleCache, evictToken } from '../../src/middleware/auth.middleware';
import { evictGatewayConfigCache } from '../../src/services/billing/gateway-config.service';
import { stripeProvider } from '../../src/services/billing/stripe.provider';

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
      upsert: jest.fn(),
    },
    payment: {
      findUnique: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    subscription: {
      findMany: jest.fn(),
      count: jest.fn(),
    },
    webhookEvent: {
      findMany: jest.fn(),
      count: jest.fn(),
    },
    adminAuditLog: {
      create: jest.fn(),
    },
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  },
}));

const mockedGetUser = supabase.auth.getUser as jest.Mock;
const mockedUserFindUnique = prisma.user.findUnique as jest.Mock;

function mockAuth(role: 'user' | 'admin' | 'super_admin' = 'admin', token = 'admin-jwt') {
  mockedGetUser.mockResolvedValueOnce({
    data: {
      user: {
        id: `${role}-1`,
        email: `${role}@example.com`,
        email_confirmed_at: '2026-01-01T00:00:00Z',
      },
    },
    error: null,
  });
  mockedUserFindUnique.mockResolvedValueOnce({ role, isActive: true });
  return `Bearer ${token}`;
}

describe('Admin Billing Control Center (/admin/billing/*)', () => {
  const origEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    evictRoleCache();
    evictToken('admin-jwt');
    evictToken('user-jwt');
    evictGatewayConfigCache();
    process.env = {
      ...origEnv,
      STRIPE_TEST_SECRET_KEY: 'sk_test_1234567890abcdef',
      STRIPE_TEST_WEBHOOK_SECRET: 'whsec_test_123',
      RAZORPAY_TEST_KEY_ID: 'rzp_test_1234567890',
      RAZORPAY_TEST_KEY_SECRET: 'rzp_test_secret_key',
      RAZORPAY_TEST_WEBHOOK_SECRET: 'rzp_whsec_test',
    };
  });

  afterAll(() => {
    process.env = origEnv;
  });

  it('rejects non-admin users with 403 on GET /admin/billing/gateways/status', async () => {
    const auth = mockAuth('user', 'user-jwt');
    const res = await request(app)
      .get('/admin/billing/gateways/status')
      .set('Authorization', auth);

    expect(res.status).toBe(403);
  });

  it('GET /admin/billing/gateways/status returns sanitized readiness without secret values', async () => {
    const auth = mockAuth('admin');
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'billing_enabled', value: true },
      { key: 'stripe_enabled', value: true },
      { key: 'razorpay_enabled', value: false },
      { key: 'payment_mode', value: 'test' },
    ]);

    const res = await request(app)
      .get('/admin/billing/gateways/status')
      .set('Authorization', auth);

    expect(res.status).toBe(200);
    expect(res.body.activePaymentProvider).toBe('stripe');
    expect(res.body.gateways.stripe.configured).toBe(true);
    expect(res.body.gateways.stripe.available).toBe(true);
    expect(res.body.gateways.razorpay.enabled).toBe(false);
    expect(res.body.gateways.razorpay.available).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain('rzp_test_secret_key');
    expect(JSON.stringify(res.body)).not.toContain('sk_test_1234567890abcdef');
  });

  it('PATCH /admin/billing/gateways toggles gateways ON/OFF and records audit log', async () => {
    const auth = mockAuth('admin');
    (prisma.systemSetting.findMany as jest.Mock)
      .mockResolvedValueOnce([
        { key: 'billing_enabled', value: false },
        { key: 'stripe_enabled', value: false },
        { key: 'razorpay_enabled', value: false },
        { key: 'payment_mode', value: 'test' },
      ])
      .mockResolvedValueOnce([
        { key: 'billing_enabled', value: true },
        { key: 'stripe_enabled', value: true },
        { key: 'razorpay_enabled', value: true },
        { key: 'payment_mode', value: 'test' },
      ]);
    (prisma.systemSetting.upsert as jest.Mock).mockResolvedValue({});

    const res = await request(app)
      .patch('/admin/billing/gateways')
      .set('Authorization', auth)
      .send({
        billingEnabled: true,
        stripeEnabled: true,
        razorpayEnabled: true,
      });

    expect(res.status).toBe(200);
    expect(res.body.activePaymentProvider).toBe('both');
    expect(prisma.adminAuditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'billing.gateway_update',
          entityType: 'billing_gateway',
        }),
      })
    );
  });

  it('POST /admin/billing/payments/:id/refund issues partial refund and audits action', async () => {
    const auth = mockAuth('admin');
    (prisma.payment.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'pay-1',
      amount: '9.00',
      refundedAmount: null,
      currency: 'USD',
      status: 'succeeded',
      provider: 'stripe',
      stripePaymentIntentId: 'pi_123',
      stripeChargeId: 'ch_123',
    });
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'payment_mode', value: 'test' },
    ]);
    jest.spyOn(stripeProvider, 'refundPayment').mockResolvedValueOnce({
      refundId: 're_123',
      amount: 4.5,
      currency: 'USD',
      status: 'succeeded',
    });
    (prisma.payment.update as jest.Mock).mockResolvedValueOnce({
      id: 'pay-1',
      amount: '9.00',
      refundedAmount: '4.50',
      currency: 'USD',
      status: 'partially_refunded',
      providerRefundId: 're_123',
    });

    const res = await request(app)
      .post('/admin/billing/payments/pay-1/refund')
      .set('Authorization', auth)
      .send({ amount: 4.5, reason: 'Partial goodwill refund' });

    expect(res.status).toBe(200);
    expect(res.body.payment.status).toBe('partially_refunded');
    expect(res.body.payment.refundedAmount).toBe(4.5);
    expect(prisma.adminAuditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'billing.payment_refund',
          entityType: 'payment',
        }),
      })
    );
  });
});
