import {
  deriveActivePaymentProvider,
  evictGatewayConfigCache,
  gatewayConfigService,
  maskKeyPrefix,
  resolveRazorpayCredentials,
  resolveStripeCredentials,
} from '../../src/services/billing/gateway-config.service';
import { resolveEffectiveTier } from '../../src/services/billing/entitlement.service';
import { prisma } from '../../src/utils/prisma';

jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    systemSetting: {
      findMany: jest.fn(),
      upsert: jest.fn(),
    },
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  },
}));

describe('GatewayConfigService & Entitlements', () => {
  const origEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    evictGatewayConfigCache();
    process.env = { ...origEnv };
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.STRIPE_TEST_SECRET_KEY;
    delete process.env.STRIPE_TEST_WEBHOOK_SECRET;
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    delete process.env.RAZORPAY_TEST_KEY_ID;
    delete process.env.RAZORPAY_TEST_KEY_SECRET;
    delete process.env.RAZORPAY_TEST_WEBHOOK_SECRET;
  });

  afterAll(() => {
    process.env = origEnv;
  });

  it('derives active_payment_provider accurately from master & per-gateway toggles', () => {
    expect(deriveActivePaymentProvider(false, true, true)).toBe('none');
    expect(deriveActivePaymentProvider(true, false, false)).toBe('none');
    expect(deriveActivePaymentProvider(true, true, false)).toBe('stripe');
    expect(deriveActivePaymentProvider(true, false, true)).toBe('razorpay');
    expect(deriveActivePaymentProvider(true, true, true)).toBe('both');
  });

  it('masks secret key prefixes safely', () => {
    expect(maskKeyPrefix('sk_test_1234567890abcdef')).toBe('sk_test_12...cdef');
    expect(maskKeyPrefix('short')).toBeNull();
  });

  it('flags modeMismatch when live mode has only test keys', () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_51abc123456789';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_1234567890';
    process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_123456';

    const stripeLive = resolveStripeCredentials('live');
    expect(stripeLive.secretKey).toBeNull();
    expect(stripeLive.modeMismatch).toBe(true);

    const rzpLive = resolveRazorpayCredentials('live');
    expect(rzpLive.keyId).toBeNull();
    expect(rzpLive.modeMismatch).toBe(true);

    const stripeTest = resolveStripeCredentials('test');
    expect(stripeTest.secretKey).toBe('sk_test_51abc123456789');
    expect(stripeTest.modeMismatch).toBe(false);
  });

  it('getPublicBillingConfig exposes availability without secret keys', async () => {
    process.env.STRIPE_TEST_SECRET_KEY = 'sk_test_super_secret_value';
    process.env.RAZORPAY_TEST_KEY_ID = 'rzp_test_public_key_id';
    process.env.RAZORPAY_TEST_KEY_SECRET = 'rzp_test_super_secret';

    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'billing_enabled', value: true },
      { key: 'stripe_enabled', value: true },
      { key: 'razorpay_enabled', value: true },
      { key: 'payment_mode', value: 'test' },
      { key: 'default_payment_provider', value: 'razorpay' },
      { key: 'default_currency', value: 'INR' },
    ]);

    const pub = await gatewayConfigService.getPublicBillingConfig();
    expect(pub.enabled).toBe(true);
    expect(pub.mode).toBe('test');
    expect(pub.defaultProvider).toBe('razorpay');
    expect(pub.gateways.stripe.available).toBe(true);
    expect(pub.gateways.razorpay.available).toBe(true);
    expect(pub.gateways.razorpay.keyId).toBe('rzp_test_public_key_id');
    expect(JSON.stringify(pub)).not.toContain('super_secret');
  });

  it('hides checkout in public config when master billing_enabled is false', async () => {
    process.env.STRIPE_TEST_SECRET_KEY = 'sk_test_123456789012';
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'billing_enabled', value: false },
      { key: 'stripe_enabled', value: true },
      { key: 'razorpay_enabled', value: false },
    ]);

    const pub = await gatewayConfigService.getPublicBillingConfig();
    expect(pub.enabled).toBe(false);
    expect(pub.gateways.stripe.available).toBe(false);
  });

  it('resolves effective user tier accurately across lifecycle states', () => {
    const now = new Date('2026-06-15T00:00:00Z');

    expect(resolveEffectiveTier({ role: 'admin', subscriptionTier: 'free' }, now)).toBe('enterprise');
    expect(
      resolveEffectiveTier(
        {
          subscriptionTier: 'pro',
          subscriptionStatus: 'active',
          subscriptionExpiresAt: new Date('2026-07-15T00:00:00Z'),
        },
        now
      )
    ).toBe('pro');

    // Cancelled but period has not ended yet -> keeps pro
    expect(
      resolveEffectiveTier(
        {
          subscriptionTier: 'pro',
          subscriptionStatus: 'cancelled',
          subscriptionExpiresAt: new Date('2026-06-20T00:00:00Z'),
        },
        now
      )
    ).toBe('pro');

    // Cancelled and past expiry -> downgraded to free
    expect(
      resolveEffectiveTier(
        {
          subscriptionTier: 'pro',
          subscriptionStatus: 'cancelled',
          subscriptionExpiresAt: new Date('2026-06-10T00:00:00Z'),
        },
        now
      )
    ).toBe('free');

    // Halted / expired -> free
    expect(
      resolveEffectiveTier({ subscriptionTier: 'pro', subscriptionStatus: 'halted' }, now)
    ).toBe('free');
    expect(
      resolveEffectiveTier({ subscriptionTier: 'pro', subscriptionStatus: 'expired' }, now)
    ).toBe('free');
  });
});
