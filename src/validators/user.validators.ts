import Joi from 'joi';

export const updateProfileSchema = Joi.object({
  fullName: Joi.string().trim().min(1).max(120),
  avatarUrl: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow(null, ''),
}).min(1);

export const updatePreferencesSchema = Joi.object().unknown(true).required();
