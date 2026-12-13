import Joi from 'joi';

export const createVersionSchema = Joi.object({
  versionName: Joi.string().optional().max(255).trim(),
  changesSummary: Joi.string().optional().max(1000).trim(),
});

export const cleanupVersionsSchema = Joi.object({
  keepCount: Joi.number().integer().min(1).max(100).default(10),
});
