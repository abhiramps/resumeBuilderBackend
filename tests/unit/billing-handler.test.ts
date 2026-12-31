import crypto from 'crypto';
import request from 'supertest';
import { app } from '../../src/handlers/billing';
import { prisma } from '../../src/utils/prisma';
import { supabase } from '../../src/utils/supabase';
import { evictToken } from '../../src/middleware/auth.middleware';
import { evictGatewayConfigCache } from '../../src/services/billing/gateway-config.service';
import { stripeProvider } from '../../src/services/billing/stripe.provider';
import { razorpayProvider } from '../../src/services/billing/razorpay.provider';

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
      update: jest.fn(),
    },
    subscriptionPlan: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
    subscription: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      upsert: jest.fn(),
      update: jest.fn(),
    },
    payment: {
      findMany: jest.fn(),
      count: jest.fn(),
      upsert: jest.fn(),
    },
    systemSetting: {
      findMany: jest.fn(),
    },
  },
}));

const mockedGetUser = supabase.auth.getUser as jest.Mock;

function mockUserAuth(token = 'user-jwt') {
  mockedGetUser.mockResolvedValueOnce({
    data: {
      user: {
        id: 'user-1',
        email: 'user@example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
      },
    },
    error: null,
  });
  return `Bearer ${token}`;
}

describe('Billing Handler (/billing/*)', () => {
  const origEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    evictToken('user-jwt');
    evictGatewayConfigCache();
    process.env = {
      ...origEnv,
      STRIPE_TEST_SECRET_KEY: 'sk_test_1234567890abcdef',
      STRIPE_TEST_WEBHOOK_SECRET: 'whsec_test_123',
      RAZORPAY_TEST_KEY_ID: 'rzp_test_1234567890',
      RAZORPAY_TEST_KEY_SECRET: 'rzp_test_secret_key',
      RAZORPAY_TEST_WEBHOOK_SECRET: 'rzp_whsec_test_123',
    };
  });

  afterAll(() => {
    process.env = origEnv;
  });

  it('POST /billing/checkout returns 503 when billing_enabled is false', async () => {
    const auth = mockUserAuth();
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'billing_enabled', value: false },
      { key: 'stripe_enabled', value: true },
    ]);

    const res = await request(app).post('/billing/checkout').set('Authorization', auth).send({
      planSlug: 'pro',
      billingCycle: 'monthly',
      provider: 'stripe',
    });

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('BILLING_DISABLED');
  });

  it('POST /billing/checkout returns 503 when requested gateway is turned OFF', async () => {
    const auth = mockUserAuth();
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'billing_enabled', value: true },
      { key: 'stripe_enabled', value: false },
      { key: 'razorpay_enabled', value: true },
      { key: 'payment_mode', value: 'test' },
    ]);

    const res = await request(app).post('/billing/checkout').set('Authorization', auth).send({
      planSlug: 'pro',
      billingCycle: 'monthly',
      provider: 'stripe',
    });

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('GATEWAY_DISABLED');
  });

  it('POST /billing/checkout creates Stripe Checkout Session when Stripe is enabled', async () => {
    const auth = mockUserAuth();
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'billing_enabled', value: true },
      { key: 'stripe_enabled', value: true },
      { key: 'razorpay_enabled', value: false },
      { key: 'payment_mode', value: 'test' },
    ]);
    (prisma.user.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'user-1',
      email: 'user@example.com',
      fullName: 'Test User',
      isActive: true,
      stripeCustomerId: 'cus_123',
      providerCustomerIds: { stripe: 'cus_123' },
    });
    (prisma.subscriptionPlan.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'plan-pro',
      slug: 'pro',
      name: 'Pro',
      priceMonthly: 9,
      priceYearly: 79,
      currency: 'USD',
      isActive: true,
      providerIds: { stripeMonthly: 'price_test_pro_mo' },
    });
    (prisma.subscription.findFirst as jest.Mock).mockResolvedValueOnce(null);

    jest.spyOn(stripeProvider, 'ensureCustomer').mockResolvedValueOnce('cus_123');
    jest.spyOn(stripeProvider, 'createCheckoutSession').mockResolvedValueOnce({
      sessionId: 'cs_test_abc',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_abc',
    });

    const res = await request(app).post('/billing/checkout').set('Authorization', auth).send({
      planSlug: 'pro',
      billingCycle: 'monthly',
      provider: 'stripe',
    });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      provider: 'stripe',
      sessionId: 'cs_test_abc',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_abc',
    });
  });

  it('POST /billing/checkout rejects duplicate active subscription with 409', async () => {
    const auth = mockUserAuth();
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'billing_enabled', value: true },
      { key: 'stripe_enabled', value: true },
      { key: 'payment_mode', value: 'test' },
    ]);
    (prisma.user.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'user-1',
      email: 'user@example.com',
      isActive: true,
    });
    (prisma.subscriptionPlan.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'plan-pro',
      slug: 'pro',
      name: 'Pro',
      isActive: true,
      providerIds: { stripeMonthly: 'price_test_pro_mo' },
    });
    (prisma.subscription.findFirst as jest.Mock).mockResolvedValueOnce({
      id: 'sub-existing',
      status: 'active',
    });

    const res = await request(app).post('/billing/checkout').set('Authorization', auth).send({
      planSlug: 'pro',
      billingCycle: 'monthly',
      provider: 'stripe',
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_SUBSCRIBED');
  });

  it('POST /billing/razorpay/verify rejects tampered signature with 400', async () => {
    const auth = mockUserAuth();
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'payment_mode', value: 'test' },
    ]);

    const res = await request(app)
      .post('/billing/razorpay/verify')
      .set('Authorization', auth)
      .send({
        razorpay_payment_id: 'pay_12345',
        razorpay_subscription_id: 'sub_12345',
        razorpay_signature: 'invalid_signature_value_0000',
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_SIGNATURE');
  });

  it('POST /billing/razorpay/verify accepts valid HMAC signature and activates user', async () => {
    const auth = mockUserAuth();
    const paymentId = 'pay_valid_123';
    const subId = 'sub_valid_123';
    const validSig = crypto
      .createHmac('sha256', 'rzp_test_secret_key')
      .update(`${paymentId}|${subId}`)
      .digest('hex');

    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValue([
      { key: 'billing_enabled', value: true },
      { key: 'razorpay_enabled', value: true },
      { key: 'payment_mode', value: 'test' },
    ]);

    (prisma.subscription.findUnique as jest.Mock).mockResolvedValue({
      id: 'local-sub-1',
      userId: 'user-1',
      planId: 'pro',
      billingCycle: 'monthly',
    });

    jest.spyOn(razorpayProvider, 'fetchSubscription').mockResolvedValueOnce({
      id: subId,
      plan_id: 'plan_rzp_pro_mo',
      status: 'active',
      current_start: Math.floor(Date.now() / 1000),
      current_end: Math.floor(Date.now() / 1000) + 30 * 86400,
      notes: { userId: 'user-1', planSlug: 'pro', billingCycle: 'monthly' },
    });

    jest.spyOn(razorpayProvider, 'fetchPayment').mockResolvedValueOnce({
      id: paymentId,
      amount: 49900,
      currency: 'INR',
      status: 'captured',
      method: 'upi',
    });

    (prisma.subscription.upsert as jest.Mock).mockResolvedValueOnce({
      id: 'local-sub-1',
      userId: 'user-1',
      planId: 'pro',
      status: 'active',
    });
    (prisma.user.update as jest.Mock).mockResolvedValueOnce({ id: 'user-1' });
    (prisma.payment.upsert as jest.Mock).mockResolvedValueOnce({ id: 'pay-row-1' });

    // For getUserSubscriptionSummary return
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      fullName: 'Test User',
      role: 'user',
      subscriptionTier: 'pro',
      subscriptionStatus: 'active',
      subscriptionExpiresAt: new Date(Date.now() + 30 * 86400 * 1000),
      trialEndsAt: null,
      stripeCustomerId: null,
      providerCustomerIds: {},
    });
    (prisma.subscriptionPlan.findUnique as jest.Mock).mockResolvedValueOnce({
      limits: { maxResumes: -1, maxExportsPerMonth: -1, aiImports: 50, aiAtsChecks: 50, premiumTemplates: true },
    });
    (prisma.subscription.findFirst as jest.Mock).mockResolvedValueOnce({
      id: 'local-sub-1',
      planId: 'pro',
      status: 'active',
      billingCycle: 'monthly',
      provider: 'razorpay',
      providerSubscriptionId: subId,
      cancelAtPeriodEnd: false,
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * 86400 * 1000),
      cancelledAt: null,
      trialEnd: null,
    });
    (prisma.payment.findMany as jest.Mock).mockResolvedValueOnce([]);

    const res = await request(app)
      .post('/billing/razorpay/verify')
      .set('Authorization', auth)
      .send({
        razorpay_payment_id: paymentId,
        razorpay_subscription_id: subId,
        razorpay_signature: validSig,
      });

    expect(res.status).toBe(200);
    expect(res.body.effectiveTier).toBe('pro');
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-1' },
        data: expect.objectContaining({ subscriptionTier: 'pro', subscriptionStatus: 'active' }),
      })
    );
  });
});
