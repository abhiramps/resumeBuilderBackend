import Joi from 'joi';

export const exportPdfSchema = Joi.object({
  html: Joi.string().min(1).required(),
  css: Joi.string().allow('').optional(),
  title: Joi.string().max(255).allow('').optional(),
  resumeId: Joi.string().uuid().optional(),
});
