import Joi from 'joi';

const hexColor = Joi.string().pattern(/^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/);

const blueprintSchema = Joi.object({
  layout: Joi.object({
    type: Joi.string().valid('single-column', 'two-column-left', 'two-column-right').required(),
    sidebarWidth: Joi.string().max(20).optional(),
    sidebarSections: Joi.array().items(Joi.string().max(40)).optional(),
    maxWidth: Joi.number().min(600).max(1200).required(),
    sectionSpacing: Joi.number().min(4).max(48).required(),
  }).required(),
  header: Joi.object({
    style: Joi.string().valid('classic', 'modern-banner', 'minimal', 'split').required(),
    alignment: Joi.string().valid('left', 'center', 'right').required(),
    showBottomBorder: Joi.boolean().required(),
    borderThickness: Joi.number().min(0).max(8).optional(),
    backgroundColor: hexColor.optional().allow('', null),
    nameTransform: Joi.string().valid('uppercase', 'none', 'capitalize').required(),
    contactSeparator: Joi.string().valid('dot', 'pipe', 'gap', 'icons').required(),
  }).required(),
  typography: Joi.object({
    fontFamily: Joi.string().min(2).max(120).required(),
    nameSize: Joi.number().min(14).max(40).required(),
    titleSize: Joi.number().min(9).max(24).required(),
    sectionHeaderSize: Joi.number().min(9).max(20).required(),
    bodySize: Joi.number().min(8).max(14).required(),
    lineHeight: Joi.number().min(1).max(2.2).required(),
  }).required(),
  colors: Joi.object({
    primary: hexColor.required(),
    secondary: hexColor.required(),
    text: hexColor.required(),
    muted: hexColor.required(),
    background: hexColor.required(),
    sidebarBg: hexColor.optional().allow('', null),
  }).required(),
  sections: Joi.object({
    headerTransform: Joi.string().valid('uppercase', 'capitalize', 'none').required(),
    headerDecoration: Joi.string()
      .valid('border-bottom', 'left-accent', 'background-pill', 'none')
      .required(),
    bulletStyle: Joi.string().valid('disc', 'hyphen', 'square', 'none').required(),
    dateAlignment: Joi.string().valid('right', 'inline').required(),
    skillsDisplay: Joi.string().valid('categorized', 'inline', 'grid', 'pills').required(),
  }).required(),
});

export const createTemplateSchema = Joi.object({
  slug: Joi.string()
    .pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .min(2)
    .max(64)
    .required()
    .messages({
      'string.pattern.base': 'Slug must be lowercase alphanumeric with hyphens (e.g. modern-exec)',
    }),
  name: Joi.string().trim().min(2).max(100).required(),
  description: Joi.string().trim().min(5).max(500).required(),
  category: Joi.string()
    .valid('professional', 'modern', 'minimal', 'academic', 'creative')
    .default('professional'),
  engineType: Joi.string().valid('builtin', 'schema').default('schema'),
  config: blueprintSchema.required(),
  defaultLayout: Joi.object().unknown(true).default({}),
  previewUrl: Joi.string().uri().allow('', null).optional(),
  atsScore: Joi.number().integer().min(0).max(100).default(95),
  bestFor: Joi.string().trim().max(300).allow('').default(''),
  features: Joi.array().items(Joi.string().trim().max(60)).max(10).default([]),
  requiredTier: Joi.string().valid('free', 'pro', 'enterprise').default('free'),
  isActive: Joi.boolean().default(true),
  isDefault: Joi.boolean().default(false),
  sortOrder: Joi.number().integer().min(0).max(1000).default(10),
});

export const updateTemplateSchema = Joi.object({
  name: Joi.string().trim().min(2).max(100).optional(),
  description: Joi.string().trim().min(5).max(500).optional(),
  category: Joi.string()
    .valid('professional', 'modern', 'minimal', 'academic', 'creative')
    .optional(),
  engineType: Joi.string().valid('builtin', 'schema').optional(),
  config: blueprintSchema.optional(),
  defaultLayout: Joi.object().unknown(true).optional(),
  previewUrl: Joi.string().uri().allow('', null).optional(),
  atsScore: Joi.number().integer().min(0).max(100).optional(),
  bestFor: Joi.string().trim().max(300).allow('').optional(),
  features: Joi.array().items(Joi.string().trim().max(60)).max(10).optional(),
  requiredTier: Joi.string().valid('free', 'pro', 'enterprise').optional(),
  isActive: Joi.boolean().optional(),
  isDefault: Joi.boolean().optional(),
  sortOrder: Joi.number().integer().min(0).max(1000).optional(),
}).min(1);

export const toggleTemplateStatusSchema = Joi.object({
  isActive: Joi.boolean().optional(),
  isDefault: Joi.boolean().optional(),
}).min(1);
