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
