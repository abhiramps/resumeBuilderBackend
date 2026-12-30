import 'dotenv/config';
import serverless from 'serverless-http';
import { Router } from 'express';
import { authenticate, AuthRequest } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import {
  cancelSubscriptionSchema,
  changePlanSchema,
  confirmStripeSessionSchema,
  createCheckoutSchema,
  verifyRazorpaySchema,
} from '../validators/billing.validators';
import { billingService } from '../services/billing/billing.service';
import { createApp, mountRouter } from '../utils/create-app';

const app = createApp();
const router = Router();

router.use(authenticate);

// Current user's subscription summary, entitlements, and recent payments
router.get('/subscription', async (req: AuthRequest, res, next) => {
  try {
    const summary = await billingService.getUserSubscriptionSummary(req.user!.id);
    res.json(summary);
  } catch (error) {
    next(error);
  }
});

// Paginated user payment history
router.get('/payments', async (req: AuthRequest, res, next) => {
  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 20;
    const result = await billingService.getUserPayments(req.user!.id, page, limit);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

// Start a Stripe Checkout Session or Razorpay Subscription checkout
router.post(
  '/checkout',
  validateRequest(createCheckoutSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      const result = await billingService.createCheckout(req.user!.id, req.body, origin);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  }
);

// Confirm Stripe Checkout Session immediately after return redirect
router.post(
  '/stripe/confirm-session',
  validateRequest(confirmStripeSessionSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const summary = await billingService.confirmStripeCheckoutSession(
        req.user!.id,
        req.body.sessionId
      );
      res.json(summary);
    } catch (error) {
      next(error);
    }
  }
);

// Verify Razorpay Checkout callback signature and activate subscription
router.post(
  '/razorpay/verify',
  validateRequest(verifyRazorpaySchema),
  async (req: AuthRequest, res, next) => {
    try {
      const summary = await billingService.verifyRazorpayCheckout(req.user!.id, req.body);
      res.json(summary);
    } catch (error) {
      next(error);
    }
  }
);

// Create a Stripe Billing Portal session URL
router.post('/portal', async (req: AuthRequest, res, next) => {
  try {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const result = await billingService.createCustomerPortal(req.user!.id, origin);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

// Cancel user's active subscription
router.post(
  '/cancel',
  validateRequest(cancelSubscriptionSchema),
  async (req: AuthRequest, res, next) => {
    try {
      await billingService.cancelUserSubscription(req.user!.id);
      const summary = await billingService.getUserSubscriptionSummary(req.user!.id);
      res.json(summary);
    } catch (error) {
      next(error);
    }
  }
);

// Resume a subscription scheduled to cancel at period end
router.post('/resume', async (req: AuthRequest, res, next) => {
  try {
    const summary = await billingService.resumeUserSubscription(req.user!.id);
    res.json(summary);
  } catch (error) {
    next(error);
  }
});

// Switch plan or billing cycle (Stripe)
router.post(
  '/change-plan',
  validateRequest(changePlanSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const summary = await billingService.changeUserPlan(req.user!.id, req.body);
      res.json(summary);
    } catch (error) {
      next(error);
    }
  }
);

mountRouter(app, '/billing', router);

export { app };
export const handler = serverless(app);
