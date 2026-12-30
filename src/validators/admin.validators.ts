import Joi from 'joi';

export const adminUpdateUserSchema = Joi.object({
  fullName: Joi.string().trim().max(150).allow('', null).optional(),
  avatarUrl: Joi.string().uri().allow('', null).optional(),
  role: Joi.string().valid('user', 'admin', 'super_admin').optional(),
  subscriptionTier: Joi.string().valid('free', 'pro', 'enterprise').optional(),
  subscriptionStatus: Joi.string()
    .valid('active', 'cancelled', 'expired', 'trialing', 'past_due')
    .optional(),
  subscriptionExpiresAt: Joi.date().iso().allow(null).optional(),
  isActive: Joi.boolean().optional(),
}).min(1);

export const adminUpdateResumeSchema = Joi.object({
  title: Joi.string().trim().min(1).max(255).optional(),
  description: Joi.string().trim().max(1000).allow('', null).optional(),
  templateId: Joi.string().trim().min(1).max(100).optional(),
  status: Joi.string().valid('draft', 'published').optional(),
  isPublic: Joi.boolean().optional(),
  content: Joi.object().unknown(true).optional(),
  changesSummary: Joi.string().trim().max(300).optional(),
}).min(1);

export const updateSettingSchema = Joi.object({
  value: Joi.any().required(),
});

export const bulkUpdateSettingsSchema = Joi.object({
  settings: Joi.array()
    .items(
      Joi.object({
        key: Joi.string().trim().min(1).max(100).required(),
        value: Joi.any().required(),
      })
    )
    .min(1)
    .max(50)
    .required(),
});

const regionalPricingSchema = Joi.object()
  .pattern(
    Joi.string().trim().length(3).uppercase(),
    Joi.object({
      monthly: Joi.number().min(0).max(10000000).required(),
      yearly: Joi.number().min(0).max(100000000).required(),
    })
  )
  .default({});

export const createPlanSchema = Joi.object({
  slug: Joi.string()
    .pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .min(2)
    .max(50)
    .required(),
  name: Joi.string().trim().min(2).max(100).required(),
  description: Joi.string().trim().max(500).allow('', null).optional(),
  priceMonthly: Joi.number().min(0).max(100000).required(),
  priceYearly: Joi.number().min(0).max(1000000).required(),
  currency: Joi.string().trim().length(3).default('USD'),
  regionalPricing: regionalPricingSchema.optional(),
  features: Joi.array().items(Joi.string().trim().max(150)).default([]),
  limits: Joi.object().unknown(true).default({}),
  providerIds: Joi.object({
    stripeMonthly: Joi.string().trim().max(150).allow('', null).optional(),
    stripeYearly: Joi.string().trim().max(150).allow('', null).optional(),
    razorpayMonthly: Joi.string().trim().max(150).allow('', null).optional(),
    razorpayYearly: Joi.string().trim().max(150).allow('', null).optional(),
  })
    .unknown(true)
    .default({}),
  isActive: Joi.boolean().default(false),
  sortOrder: Joi.number().integer().min(0).max(1000).default(10),
});

export const updatePlanSchema = Joi.object({
  name: Joi.string().trim().min(2).max(100).optional(),
  description: Joi.string().trim().max(500).allow('', null).optional(),
  priceMonthly: Joi.number().min(0).max(100000).optional(),
  priceYearly: Joi.number().min(0).max(1000000).optional(),
  currency: Joi.string().trim().length(3).optional(),
  regionalPricing: regionalPricingSchema.optional(),
  features: Joi.array().items(Joi.string().trim().max(150)).optional(),
  limits: Joi.object().unknown(true).optional(),
  providerIds: Joi.object({
    stripeMonthly: Joi.string().trim().max(150).allow('', null).optional(),
    stripeYearly: Joi.string().trim().max(150).allow('', null).optional(),
    razorpayMonthly: Joi.string().trim().max(150).allow('', null).optional(),
    razorpayYearly: Joi.string().trim().max(150).allow('', null).optional(),
  })
    .unknown(true)
    .optional(),
  isActive: Joi.boolean().optional(),
  sortOrder: Joi.number().integer().min(0).max(1000).optional(),
}).min(1);
