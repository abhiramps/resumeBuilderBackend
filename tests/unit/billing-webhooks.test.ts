import crypto from 'crypto';
import Stripe from 'stripe';
import request from 'supertest';
import { app } from '../../src/handlers/webhooks';
import { prisma } from '../../src/utils/prisma';
import { evictGatewayConfigCache } from '../../src/services/billing/gateway-config.service';
import { stripeProvider } from '../../src/services/billing/stripe.provider';

jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    systemSetting: {
      findMany: jest.fn(),
    },
    webhookEvent: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    subscription: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      upsert: jest.fn(),
      update: jest.fn(),
    },
    subscriptionPlan: {
      findMany: jest.fn(),
    },
    payment: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      upsert: jest.fn(),
      update: jest.fn(),
    },
    user: {
      findFirst: jest.fn(),
      update: jest.fn(),
    },
  },
}));

describe('Webhooks Handler (/webhooks/stripe & /webhooks/razorpay)', () => {
  const origEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    evictGatewayConfigCache();
    process.env = {
      ...origEnv,
      STRIPE_TEST_SECRET_KEY: 'sk_test_1234567890abcdef',
      STRIPE_TEST_WEBHOOK_SECRET: 'whsec_test_123456',
      RAZORPAY_TEST_KEY_ID: 'rzp_test_1234567890',
      RAZORPAY_TEST_KEY_SECRET: 'rzp_test_secret_key',
      RAZORPAY_TEST_WEBHOOK_SECRET: 'rzp_whsec_test_secret',
    };
  });

  afterAll(() => {
    process.env = origEnv;
  });

  it('POST /webhooks/stripe rejects missing stripe-signature header with 400', async () => {
    const res = await request(app)
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ id: 'evt_1' }));

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('MISSING_WEBHOOK_SIGNATURE');
  });

  it('POST /webhooks/stripe deduplicates already-processed events idempotently', async () => {
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'payment_mode', value: 'test' },
    ]);

    jest.spyOn(stripeProvider, 'verifyWebhook').mockReturnValueOnce({
      id: 'evt_dup_1',
      type: 'invoice.paid',
      data: { object: {} },
    } as unknown as Stripe.Event);

    (prisma.webhookEvent.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'wh-1',
      provider: 'stripe',
      eventId: 'evt_dup_1',
      status: 'processed',
    });

    const res = await request(app)
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=123,v1=sig')
      .send(JSON.stringify({ id: 'evt_dup_1' }));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true, duplicate: true, status: 'processed' });
    expect(prisma.webhookEvent.create).not.toHaveBeenCalled();
  });

  it('POST /webhooks/razorpay rejects invalid HMAC signature with 400', async () => {
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'payment_mode', value: 'test' },
    ]);

    const res = await request(app)
      .post('/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', 'bad_hmac_signature')
      .send(JSON.stringify({ event: 'subscription.charged' }));

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_WEBHOOK_SIGNATURE');
  });

  it('POST /webhooks/razorpay processes valid subscription.charged webhook and activates user', async () => {
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'payment_mode', value: 'test' },
    ]);

    const bodyObj = {
      event: 'subscription.charged',
      created_at: 1750000000,
      payload: {
        subscription: {
          entity: {
            id: 'sub_rzp_live_99',
            plan_id: 'plan_rzp_pro_mo',
            status: 'active',
            current_start: 1750000000,
            current_end: 1752592000,
            notes: { userId: 'user-1', planSlug: 'pro', billingCycle: 'monthly' },
          },
        },
        payment: {
          entity: {
            id: 'pay_rzp_99',
            amount: 49900,
            currency: 'INR',
            status: 'captured',
            method: 'upi',
          },
        },
      },
    };
    const rawBody = JSON.stringify(bodyObj);
    const validSig = crypto
      .createHmac('sha256', 'rzp_whsec_test_secret')
      .update(rawBody)
      .digest('hex');

    (prisma.webhookEvent.findUnique as jest.Mock).mockResolvedValueOnce(null);
    (prisma.webhookEvent.create as jest.Mock).mockResolvedValueOnce({
      id: 'wh-rzp-1',
      provider: 'razorpay',
      eventId: 'evt_rzp_99',
      status: 'received',
    });
    (prisma.subscription.findUnique as jest.Mock).mockResolvedValueOnce(null);
    (prisma.subscription.upsert as jest.Mock).mockResolvedValueOnce({
      id: 'local-sub-99',
      userId: 'user-1',
      planId: 'pro',
      status: 'active',
    });
    (prisma.user.update as jest.Mock).mockResolvedValueOnce({ id: 'user-1' });
    (prisma.payment.upsert as jest.Mock).mockResolvedValueOnce({ id: 'pay-99' });
    (prisma.webhookEvent.update as jest.Mock).mockResolvedValueOnce({
      id: 'wh-rzp-1',
      status: 'processed',
    });

    const res = await request(app)
      .post('/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', validSig)
      .set('x-razorpay-event-id', 'evt_rzp_99')
      .send(rawBody);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true, status: 'processed' });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-1' },
        data: expect.objectContaining({ subscriptionTier: 'pro', subscriptionStatus: 'active' }),
      })
    );
    expect(prisma.payment.upsert).toHaveBeenCalledTimes(1);
  });

  it('POST /webhooks/stripe deduplicates invoice.paid when an existing payment row exists for the same invoice', async () => {
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'payment_mode', value: 'test' },
    ]);

    jest.spyOn(stripeProvider, 'verifyWebhook').mockReturnValueOnce({
      id: 'evt_inv_dedupe_1',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_dedupe_123',
          customer: 'cus_123',
          amount_paid: 900,
          currency: 'usd',
          status: 'paid',
          hosted_invoice_url: 'https://invoice.stripe.com/i/test',
          payments: {
            data: [{ payment: { payment_intent: 'pi_dedupe_123' } }],
          },
        },
      },
    } as unknown as Stripe.Event);

    (prisma.webhookEvent.findUnique as jest.Mock).mockResolvedValueOnce(null);
    (prisma.webhookEvent.create as jest.Mock).mockResolvedValueOnce({
      id: 'wh-inv-1',
      provider: 'stripe',
      eventId: 'evt_inv_dedupe_1',
      status: 'received',
    });
    (prisma.user.findFirst as jest.Mock).mockResolvedValueOnce({ id: 'user-1' });
    (prisma.payment.findFirst as jest.Mock).mockResolvedValueOnce({
      id: 'existing-pay-1',
      subscriptionId: 'sub-1',
      status: 'succeeded',
      stripePaymentIntentId: null,
      stripeChargeId: null,
      invoiceUrl: null,
      paidAt: new Date('2026-12-29T15:41:27.000Z'),
    });
    (prisma.payment.update as jest.Mock).mockResolvedValueOnce({ id: 'existing-pay-1' });
    (prisma.webhookEvent.update as jest.Mock).mockResolvedValueOnce({
      id: 'wh-inv-1',
      status: 'processed',
    });

    const res = await request(app)
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=123,v1=sig')
      .send(JSON.stringify({ id: 'evt_inv_dedupe_1' }));

    expect(res.status).toBe(200);
    expect(prisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'existing-pay-1' },
        data: expect.objectContaining({ stripePaymentIntentId: 'pi_dedupe_123' }),
      })
    );
    expect(prisma.payment.upsert).not.toHaveBeenCalled();
  });

  it('POST /webhooks/stripe does not downgrade user when an older subscription is deleted while a newer active subscription exists', async () => {
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'payment_mode', value: 'test' },
    ]);

    jest.spyOn(stripeProvider, 'verifyWebhook').mockReturnValueOnce({
      id: 'evt_old_sub_deleted',
      type: 'customer.subscription.deleted',
      data: {
        object: {
          id: 'sub_old_cancelled',
          customer: 'cus_123',
          status: 'canceled',
          cancel_at_period_end: false,
          canceled_at: Math.floor(Date.now() / 1000),
          metadata: { userId: 'user-1', planSlug: 'pro', billingCycle: 'monthly' },
          items: { data: [{ price: { id: 'price_mo', recurring: { interval: 'month' } } }] },
        },
      },
    } as unknown as Stripe.Event);

    const activePeriodEnd = new Date(Date.now() + 25 * 86400 * 1000);
    (prisma.webhookEvent.findUnique as jest.Mock).mockResolvedValueOnce(null);
    (prisma.webhookEvent.create as jest.Mock).mockResolvedValueOnce({
      id: 'wh-del-1',
      provider: 'stripe',
      eventId: 'evt_old_sub_deleted',
      status: 'received',
    });
    (prisma.subscription.upsert as jest.Mock).mockResolvedValueOnce({
      id: 'local-old-sub',
      userId: 'user-1',
      planId: 'pro',
      status: 'cancelled',
    });
    (prisma.subscription.findFirst as jest.Mock).mockResolvedValueOnce({
      id: 'local-new-sub',
      userId: 'user-1',
      planId: 'pro',
      status: 'active',
      cancelAtPeriodEnd: false,
      currentPeriodEnd: activePeriodEnd,
      trialEnd: null,
    });
    (prisma.user.update as jest.Mock).mockResolvedValueOnce({ id: 'user-1' });
    (prisma.webhookEvent.update as jest.Mock).mockResolvedValueOnce({
      id: 'wh-del-1',
      status: 'processed',
    });

    const res = await request(app)
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=123,v1=sig')
      .send(JSON.stringify({ id: 'evt_old_sub_deleted' }));

    expect(res.status).toBe(200);
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-1' },
        data: expect.objectContaining({
          subscriptionTier: 'pro',
          subscriptionStatus: 'active',
          subscriptionExpiresAt: activePeriodEnd,
        }),
      })
    );
  });

  it('POST /webhooks/stripe charge.refunded matches invoice-keyed payment and stores providerRefundId', async () => {
    (prisma.systemSetting.findMany as jest.Mock).mockResolvedValueOnce([
      { key: 'payment_mode', value: 'test' },
    ]);

    jest.spyOn(stripeProvider, 'verifyWebhook').mockReturnValueOnce({
      id: 'evt_charge_ref_1',
      type: 'charge.refunded',
      data: {
        object: {
          id: 'ch_test_1',
          payment_intent: 'pi_test_1',
          invoice: 'in_test_1',
          amount_refunded: 900,
          refunded: true,
          refunds: { data: [{ id: 're_test_1' }] },
        },
      },
    } as unknown as Stripe.Event);

    (prisma.webhookEvent.findUnique as jest.Mock).mockResolvedValueOnce(null);
    (prisma.webhookEvent.create as jest.Mock).mockResolvedValueOnce({
      id: 'wh-ref-1',
      provider: 'stripe',
      eventId: 'evt_charge_ref_1',
      status: 'received',
    });
    (prisma.payment.findFirst as jest.Mock).mockResolvedValueOnce({
      id: 'pay-inv-1',
      amount: 9,
      providerRefundId: null,
    });
    (prisma.payment.update as jest.Mock).mockResolvedValueOnce({ id: 'pay-inv-1' });
    (prisma.webhookEvent.update as jest.Mock).mockResolvedValueOnce({
      id: 'wh-ref-1',
      status: 'processed',
    });

    const res = await request(app)
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=123,v1=sig')
      .send(JSON.stringify({ id: 'evt_charge_ref_1' }));

    expect(res.status).toBe(200);
    expect(prisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'pay-inv-1' },
        data: expect.objectContaining({
          status: 'refunded',
          providerRefundId: 're_test_1',
        }),
      })
    );
  });
});
