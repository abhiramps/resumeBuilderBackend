import express from 'express';
import request from 'supertest';
import Joi from 'joi';
import { Prisma } from '@prisma/client';

jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    user: { findUnique: jest.fn(), update: jest.fn() },
    subscriptionPlan: { findUnique: jest.fn() },
    systemSetting: { findUnique: jest.fn() },
    resumeTemplate: { findUnique: jest.fn() },
    resume: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
  },
}));

import { prisma } from '../../src/utils/prisma';
import { errorHandler } from '../../src/middleware/error.middleware';
import { validateRequest } from '../../src/middleware/validation.middleware';
import { updateResumeSchema } from '../../src/validators/resume.validators';
import { QuotaExceededError } from '../../src/utils/errors';
import { assertCanCreateResume } from '../../src/utils/subscription-limits';
import { entitlementService } from '../../src/services/billing/entitlement.service';
import { ResumeService } from '../../src/services/resume.service';

const mockPrisma = prisma as unknown as {
  user: { findUnique: jest.Mock; update: jest.Mock };
  subscriptionPlan: { findUnique: jest.Mock };
  systemSetting: { findUnique: jest.Mock };
  resumeTemplate: { findUnique: jest.Mock };
  resume: { findFirst: jest.Mock; create: jest.Mock; update: jest.Mock };
};

describe('Backend Error Handling & Quota Contract', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('errorHandler & validateRequest middleware', () => {
    const buildTestApp = () => {
      const app = express();
      app.use(express.json({ limit: '1kb' }));

      app.post(
        '/validate',
        validateRequest(
          Joi.object({
            title: Joi.string().min(2).required(),
            email: Joi.string().email().required(),
          })
        ),
        (_req, res) => res.json({ ok: true })
      );

      app.put('/validate-resume', validateRequest(updateResumeSchema), (_req, res) =>
        res.json({ ok: true })
      );

      app.get('/quota', () => {
        throw new QuotaExceededError(403, 'Limit reached', 'RESUME_LIMIT_REACHED', {
          resource: 'resumes',
          used: 5,
          limit: 5,
          remaining: 0,
          plan: 'free',
          upgradeUrl: '/pricing',
        });
      });

      app.get('/prisma/:code', (req) => {
        throw new Prisma.PrismaClientKnownRequestError('Prisma error', {
          code: req.params.code,
          clientVersion: '7.0.0',
        });
      });

      app.use(errorHandler);
      return app;
    };

    it('returns VALIDATION_ERROR with structured details.fields (never JSON string in code)', async () => {
      const app = buildTestApp();
      const res = await request(app).post('/validate').send({ title: 'a', email: 'bad' });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(Array.isArray(res.body.error.details?.fields)).toBe(true);
      expect(res.body.error.details.fields).toHaveLength(2);
      expect(res.body.error.details.fields[0].field).toBe('title');
    });

    it('returns human-readable LinkedIn URL error with field path when saving invalid URL', async () => {
      const app = buildTestApp();
      const res = await request(app)
        .put('/validate-resume')
        .send({
          content: {
            personalInfo: {
              linkedin: 'linkedin.com',
            },
          },
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.message).toContain('LinkedIn URL');
      expect(res.body.error.message).toContain('https://');
      expect(res.body.error.message).not.toContain('Content.personalInfo.linkedin');
      expect(res.body.error.details.fields).toEqual([
        {
          field: 'content.personalInfo.linkedin',
          message: expect.stringContaining('LinkedIn URL must be a valid URL'),
        },
      ]);
    });

    it('returns all field errors and readable summary when multiple resume URLs are invalid', async () => {
      const app = buildTestApp();
      const res = await request(app)
        .put('/validate-resume')
        .send({
          content: {
            personalInfo: {
              linkedin: 'linkedin.com',
              github: 'github.com/user',
            },
          },
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.message).toContain('LinkedIn URL');
      expect(res.body.error.message).toContain('1 more issue');
      expect(res.body.error.details.fields).toHaveLength(2);
      expect(res.body.error.details.fields[0].field).toBe('content.personalInfo.linkedin');
      expect(res.body.error.details.fields[1].field).toBe('content.personalInfo.github');
    });

    it('emits structured details on QuotaExceededError', async () => {
      const app = buildTestApp();
      const res = await request(app).get('/quota');

      expect(res.status).toBe(403);
      expect(res.body).toEqual({
        success: false,
        error: {
          code: 'RESUME_LIMIT_REACHED',
          message: 'Limit reached',
          details: {
            resource: 'resumes',
            used: 5,
            limit: 5,
            remaining: 0,
            plan: 'free',
            upgradeUrl: '/pricing',
          },
        },
      });
    });

    it('maps malformed JSON to 400 INVALID_JSON and oversized payload to 413 PAYLOAD_TOO_LARGE', async () => {
      const app = buildTestApp();

      const badJson = await request(app)
        .post('/validate')
        .set('Content-Type', 'application/json')
        .send('{"title":');
      expect(badJson.status).toBe(400);
      expect(badJson.body.error.code).toBe('INVALID_JSON');

      const oversized = await request(app)
        .post('/validate')
        .send({ title: 'x'.repeat(2048), email: 'test@example.com' });
      expect(oversized.status).toBe(413);
      expect(oversized.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    });

    it('maps Prisma P2002, P2025, and P2023 to structured HTTP errors', async () => {
      const app = buildTestApp();

      const conflict = await request(app).get('/prisma/P2002');
      expect(conflict.status).toBe(409);
      expect(conflict.body.error.code).toBe('RESOURCE_CONFLICT');

      const notFound = await request(app).get('/prisma/P2025');
      expect(notFound.status).toBe(404);
      expect(notFound.body.error.code).toBe('RESOURCE_NOT_FOUND');

      const invalidId = await request(app).get('/prisma/P2023');
      expect(invalidId.status).toBe(400);
      expect(invalidId.body.error.code).toBe('INVALID_ID');
    });
  });

  describe('assertCanCreateResume', () => {
    it('throws 403 RESUME_LIMIT_REACHED with quota details when free user hits limit', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        role: 'user',
        subscriptionTier: 'free',
        subscriptionStatus: 'active',
        subscriptionExpiresAt: null,
        resumeCount: 5,
      });
      mockPrisma.subscriptionPlan.findUnique.mockResolvedValue({
        limits: { maxResumes: 5 },
      });

      await expect(assertCanCreateResume('user-1')).rejects.toMatchObject({
        statusCode: 403,
        code: 'RESUME_LIMIT_REACHED',
        details: {
          resource: 'resumes',
          used: 5,
          limit: 5,
          remaining: 0,
          plan: 'free',
          upgradeUrl: '/pricing',
        },
      });
    });

    it('throws 404 USER_NOT_FOUND when user does not exist', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(null);

      await expect(assertCanCreateResume('missing-user')).rejects.toMatchObject({
        statusCode: 404,
        code: 'USER_NOT_FOUND',
      });
    });
  });

  describe('Pro template enforcement on ResumeService', () => {
    it('rejects Pro template creation for Free user when enable_premium_templates is enabled', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        role: 'user',
        subscriptionTier: 'free',
        subscriptionStatus: 'active',
        subscriptionExpiresAt: null,
        resumeCount: 1,
      });
      mockPrisma.subscriptionPlan.findUnique.mockResolvedValue({
        limits: { maxResumes: 5, premiumTemplates: false },
      });
      mockPrisma.systemSetting.findUnique.mockResolvedValue({ value: true });
      mockPrisma.resumeTemplate.findUnique.mockResolvedValue({ requiredTier: 'pro' });

      const service = new ResumeService();
      await expect(
        service.create('user-1', { title: 'My Resume', templateId: 'executive-pro' })
      ).rejects.toMatchObject({
        statusCode: 403,
        code: 'PREMIUM_TEMPLATE_REQUIRED',
        details: {
          resource: 'premium_templates',
          templateSlug: 'executive-pro',
          requiredTier: 'pro',
          plan: 'free',
          upgradeUrl: '/pricing',
        },
      });
    });

    it('allows Pro template access for Pro users', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        role: 'user',
        subscriptionTier: 'pro',
        subscriptionStatus: 'active',
        subscriptionExpiresAt: null,
      });
      mockPrisma.subscriptionPlan.findUnique.mockResolvedValue({
        limits: { premiumTemplates: true },
      });
      mockPrisma.systemSetting.findUnique.mockResolvedValue({ value: true });
      mockPrisma.resumeTemplate.findUnique.mockResolvedValue({ requiredTier: 'pro' });

      await expect(
        entitlementService.assertTemplateAccess('pro-user', 'executive-pro')
      ).resolves.toBeUndefined();
    });
  });
});
