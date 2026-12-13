import Joi from 'joi';

export const updateShareSettingsSchema = Joi.object({
  isPublic: Joi.boolean().required(),
});
