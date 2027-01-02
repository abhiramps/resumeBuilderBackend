import Joi from 'joi';

const uriField = (
  label: string,
  options: { allowEmpty?: boolean; example?: string } = {}
) => {
  const { allowEmpty = true, example } = options;
  const uriMessage = example
    ? `${label} must be a valid URL starting with http:// or https:// (e.g. ${example})`
    : `${label} must be a valid URL starting with http:// or https://`;

  let schema = Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .optional();

  if (allowEmpty) {
    schema = schema.allow('');
  }

  return schema.label(label).messages({
    'string.uri': uriMessage,
    'string.uriCustomScheme': uriMessage,
  });
};

const personalInfoSchema = Joi.object({
  fullName: Joi.string().required().max(255).label('Full name'),
  email: Joi.string()
    .email()
    .required()
    .label('Email address')
    .messages({ 'string.email': 'Email address must be a valid email' }),
  phone: Joi.string().optional().max(50).label('Phone number'),
  location: Joi.string().optional().max(255).label('Location'),
  website: uriField('Website URL', { allowEmpty: false, example: 'https://example.com' }),
  linkedin: uriField('LinkedIn URL', {
    allowEmpty: false,
    example: 'https://linkedin.com/in/yourprofile',
  }),
  github: uriField('GitHub URL', { allowEmpty: false, example: 'https://github.com/username' }),
});

// Relaxed schema for updates (allows empty/partial data)
const personalInfoUpdateSchema = Joi.object({
  fullName: Joi.string().optional().allow('').max(255).label('Full name'),
  title: Joi.string().optional().allow('').max(255).label('Professional title'),
  email: Joi.string()
    .email()
    .optional()
    .allow('')
    .label('Email address')
    .messages({ 'string.email': 'Email address must be a valid email' }),
  phone: Joi.string().optional().allow('').max(50).label('Phone number'),
  location: Joi.string().optional().allow('').max(255).label('Location'),
  website: uriField('Website URL', { example: 'https://example.com' }),
  linkedin: uriField('LinkedIn URL', { example: 'https://linkedin.com/in/yourprofile' }),
  github: uriField('GitHub URL', { example: 'https://github.com/username' }),
  portfolio: uriField('Portfolio URL', { example: 'https://yourportfolio.com' }),
});

const experienceSchema = Joi.object({
  id: Joi.string().optional(),
  company: Joi.string().optional().allow('').max(255),
  jobTitle: Joi.string().optional().allow('').max(255),
  position: Joi.string().optional().allow('').max(255),
  location: Joi.string().optional().allow('').max(255),
  startDate: Joi.string().optional().allow(''),
  endDate: Joi.string().optional().allow(''),
  current: Joi.boolean().optional(),
  description: Joi.string().optional().allow('').max(2000),
  highlights: Joi.array().items(Joi.string().allow('').max(1000)).optional(),
  achievements: Joi.array().items(Joi.string().allow('').max(1000)).optional(),
}).unknown(true);

const educationSchema = Joi.object({
  id: Joi.string().optional(),
  institution: Joi.string().optional().allow('').max(255),
  degree: Joi.string().optional().allow('').max(255),
  field: Joi.string().optional().allow('').max(255),
  location: Joi.string().optional().allow('').max(255),
  startDate: Joi.string().optional().allow(''),
  endDate: Joi.string().optional().allow(''),
  gpa: Joi.string().optional().allow('').max(10),
  description: Joi.string().optional().allow('').max(1000),
  coursework: Joi.array().items(Joi.string().allow('').max(255)).optional(),
}).unknown(true);

const skillSchema = Joi.object({
  id: Joi.string().optional(),
  name: Joi.string().optional().allow('').max(100),
  level: Joi.string().optional().allow(''),
  category: Joi.string().optional().allow('').max(100),
}).unknown(true);

const certificationSchema = Joi.object({
  id: Joi.string().optional(),
  name: Joi.string().optional().allow('').max(255),
  issuer: Joi.string().optional().allow('').max(255),
  date: Joi.string().optional().allow(''),
  issueDate: Joi.string().optional().allow(''),
  issuedDate: Joi.string().optional().allow(''),
  expiryDate: Joi.string().optional().allow(''),
  credentialId: Joi.string().optional().allow('').max(255).label('Credential ID'),
  url: uriField('Credential URL', { example: 'https://credential.example.com' }),
}).unknown(true);

const projectSchema = Joi.object({
  id: Joi.string().optional(),
  name: Joi.string().optional().allow('').max(255).label('Project name'),
  title: Joi.string().optional().allow('').max(255).label('Project title'),
  description: Joi.string().optional().allow('').max(2000).label('Project description'),
  technologies: Joi.array().items(Joi.string().allow('').max(100)).optional(),
  techStack: Joi.array().items(Joi.string().allow('').max(100)).optional(),
  achievements: Joi.array().items(Joi.string().allow('').max(1000)).optional(),
  url: uriField('Project URL', { example: 'https://your-project.com' }),
  liveUrl: uriField('Project live URL', { example: 'https://your-project.com' }),
  github: uriField('Project GitHub URL', { example: 'https://github.com/username/repo' }),
  githubUrl: uriField('Project GitHub URL', { example: 'https://github.com/username/repo' }),
  startDate: Joi.string().optional().allow(''),
  endDate: Joi.string().optional().allow(''),
}).unknown(true);

const languageSchema = Joi.object({
  id: Joi.string().required(),
  name: Joi.string().required().max(100),
  proficiency: Joi.string().valid('basic', 'conversational', 'fluent', 'native').required(),
});

const customSectionSchema = Joi.object({
  id: Joi.string().optional(),
  title: Joi.string().optional().allow('').max(255),
  content: Joi.string().optional().allow(''),
  order: Joi.number().integer().optional(),
}).unknown(true);

const sectionMetadataSchema = Joi.object({
  id: Joi.string().required(),
  type: Joi.string().required().max(100),
  title: Joi.string().required().max(255),
  enabled: Joi.boolean().required(),
  order: Joi.number().integer().min(0).required(),
});

const layoutSchema = Joi.object({
  pageMargins: Joi.object({
    top: Joi.number().min(0).max(5).required(),
    right: Joi.number().min(0).max(5).required(),
    bottom: Joi.number().min(0).max(5).required(),
    left: Joi.number().min(0).max(5).required(),
  }).optional(),
  sectionSpacing: Joi.number().min(0).max(100).optional(),
  lineHeight: Joi.number().min(1).max(3).optional(),
  fontSize: Joi.object({
    name: Joi.number().min(10).max(50).optional(),
    title: Joi.number().min(8).max(30).optional(),
    sectionHeader: Joi.number().min(8).max(30).optional(),
    body: Joi.number().min(8).max(20).optional(),
  }).optional(),
  fontFamily: Joi.string().max(100).optional(),
  colors: Joi.object({
    primary: Joi.string()
      .pattern(/^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/)
      .optional(),
    secondary: Joi.string()
      .pattern(/^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/)
      .optional(),
    text: Joi.string()
      .pattern(/^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/)
      .optional(),
  }).optional(),
});

const additionalInfoSchema = Joi.object({
  id: Joi.string().required(),
  title: Joi.string().optional().allow('').max(255),
  content: Joi.array().items(Joi.string().allow('').max(1000)).optional(),
});

const contentSchema = Joi.object({
  personalInfo: personalInfoSchema.optional(),
  summary: Joi.string().optional().max(2000).label('Professional summary'),
  experience: Joi.array().items(experienceSchema).optional(),
  education: Joi.array().items(educationSchema).optional(),
  skills: Joi.array().items(skillSchema).optional(),
  certifications: Joi.array().items(certificationSchema).optional(),
  projects: Joi.array().items(projectSchema).optional(),
  languages: Joi.array().items(languageSchema).optional(),
  additionalInfo: Joi.array().items(additionalInfoSchema).optional(),
  customSections: Joi.array().items(customSectionSchema).optional(),
  sectionOrder: Joi.array().items(sectionMetadataSchema).optional(),
  layout: layoutSchema.optional(),
});

// Relaxed content schema for updates
const contentUpdateSchema = Joi.object({
  personalInfo: personalInfoUpdateSchema.optional(),
  summary: Joi.string().optional().allow('').max(2000).label('Professional summary'),
  experience: Joi.array().items(experienceSchema).optional(),
  education: Joi.array().items(educationSchema).optional(),
  skills: Joi.array().items(skillSchema).optional(),
  certifications: Joi.array().items(certificationSchema).optional(),
  projects: Joi.array().items(projectSchema).optional(),
  languages: Joi.array().items(languageSchema).optional(),
  additionalInfo: Joi.array().items(additionalInfoSchema).optional(),
  customSections: Joi.array().items(customSectionSchema).optional(),
  sectionOrder: Joi.array().items(sectionMetadataSchema).optional(),
  layout: layoutSchema.optional(),
});

export const createResumeSchema = Joi.object({
  title: Joi.string().required().min(1).max(255).trim().label('Resume title'),
  templateId: Joi.string().optional().max(100),
  content: contentSchema.optional(),
});

export const updateResumeSchema = Joi.object({
  title: Joi.string().optional().min(1).max(255).trim().label('Resume title'),
  templateId: Joi.string().optional().max(100),
  content: contentUpdateSchema.optional(),
  status: Joi.string().valid('draft', 'published').optional(),
  expectedUpdatedAt: Joi.string().isoDate().optional(),
});

export const parseResumeSchema = Joi.object({
  fileName: Joi.string().optional().max(255).trim(),
  mimeType: Joi.string().optional().max(150).trim(),
  // 5 MB binary -> ~6.9 MB base64 string
  contentBase64: Joi.string().optional().max(7_200_000),
  rawText: Joi.string().optional().max(500_000),
  forceAi: Joi.boolean().optional(),
  skipAi: Joi.boolean().optional(),
}).or('contentBase64', 'rawText');

export const importResumeSchema = Joi.object({
  version: Joi.string().optional(),
  title: Joi.string().optional().min(1).max(255).trim(),
  templateId: Joi.string().optional().max(100),
  content: contentUpdateSchema.optional(),
  resume: Joi.object({
    title: Joi.string().optional().min(1).max(255).trim(),
    templateId: Joi.string().optional().max(100),
    content: contentUpdateSchema.required(),
  }).optional(),
}).or('content', 'resume');

const atsText = (max: number) => Joi.string().allow('').max(max);

const atsItemSchema = Joi.object({
  id: Joi.string().required().max(100),
  heading: atsText(300).optional(),
  subheading: atsText(300).optional(),
  dates: atsText(100).optional(),
  description: atsText(4000).optional(),
  bullets: Joi.array().items(atsText(1500)).max(40).optional(),
  tags: Joi.array().items(atsText(100)).max(120).optional(),
});

export const atsAnalyzeSchema = Joi.object({
  resumeId: Joi.string()
    .guid({ version: ['uuidv4', 'uuidv5'] })
    .optional(),
  jobDescription: atsText(8000).optional(),
  ruleScore: Joi.number().min(0).max(100).optional(),
  resume: Joi.object({
    personalInfo: Joi.object({
      fullName: atsText(255).optional(),
      title: atsText(255).optional(),
      email: atsText(255).optional(),
      phone: atsText(60).optional(),
      location: atsText(255).optional(),
      linkedin: atsText(500).optional(),
      github: atsText(500).optional(),
      portfolio: atsText(500).optional(),
      website: atsText(500).optional(),
    }).required(),
    sections: Joi.array()
      .items(
        Joi.object({
          id: Joi.string().required().max(100),
          type: Joi.string().required().max(50),
          title: atsText(200).required(),
          items: Joi.array().items(atsItemSchema).max(60).required(),
        })
      )
      .max(30)
      .required(),
  }).required(),
});
