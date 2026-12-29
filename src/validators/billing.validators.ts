import Joi from 'joi';

export const createCheckoutSchema = Joi.object({
  planSlug: Joi.string().trim().min(2).max(50).required(),
  billingCycle: Joi.string().valid('monthly', 'yearly').required(),
  provider: Joi.string().valid('stripe', 'razorpay').required(),
  currency: Joi.string().trim().length(3).uppercase().optional(),
});

export const confirmStripeSessionSchema = Joi.object({
  sessionId: Joi.string().trim().min(5).max(200).required(),
});

export const verifyRazorpaySchema = Joi.object({
  razorpay_payment_id: Joi.string().trim().min(3).max(150).required(),
  razorpay_subscription_id: Joi.string().trim().min(3).max(150).required(),
  razorpay_signature: Joi.string().trim().min(10).max(200).required(),
});

export const cancelSubscriptionSchema = Joi.object({
  immediate: Joi.boolean().optional(),
  reason: Joi.string().trim().max(300).allow('', null).optional(),
});

export const changePlanSchema = Joi.object({
  planSlug: Joi.string().trim().min(2).max(50).required(),
  billingCycle: Joi.string().valid('monthly', 'yearly').required(),
});

export const adminUpdateGatewaysSchema = Joi.object({
  billingEnabled: Joi.boolean().optional(),
  stripeEnabled: Joi.boolean().optional(),
  razorpayEnabled: Joi.boolean().optional(),
  paymentMode: Joi.string().valid('test', 'live').optional(),
  defaultPaymentProvider: Joi.string().valid('stripe', 'razorpay').optional(),
  defaultCurrency: Joi.string().trim().length(3).optional(),
  trialDays: Joi.number().integer().min(0).max(90).optional(),
  cancelAtPeriodEnd: Joi.boolean().optional(),
  allowPlanSwitch: Joi.boolean().optional(),
}).min(1);

export const adminRefundSchema = Joi.object({
  amount: Joi.number().positive().optional(),
  reason: Joi.string().trim().max(300).allow('', null).optional(),
});

export const adminCancelSubscriptionSchema = Joi.object({
  immediate: Joi.boolean().default(false),
});

export const adminSyncPlanGatewaySchema = Joi.object({
  provider: Joi.string().valid('stripe', 'razorpay').required(),
  billingCycle: Joi.string().valid('monthly', 'yearly').required(),
  currency: Joi.string().trim().length(3).uppercase().optional(),
  action: Joi.string().valid('validate', 'create').required(),
});
