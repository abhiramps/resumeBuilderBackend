const mockResumeFindFirst = jest.fn();
const mockVersionAggregate = jest.fn();
const mockVersionCreate = jest.fn();
const mockGetUser = jest.fn();

jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    resume: {
      findFirst: (...args: unknown[]) => mockResumeFindFirst(...args),
    },
    resumeVersion: {
      aggregate: (...args: unknown[]) => mockVersionAggregate(...args),
      create: (...args: unknown[]) => mockVersionCreate(...args),
    },
  },
}));

jest.mock('../../src/utils/supabase', () => ({
  supabase: {
    auth: {
      getUser: (...args: unknown[]) => mockGetUser(...args),
    },
  },
  supabaseAdmin: { auth: { admin: {} } },
  createStatelessSupabaseClient: jest.fn(),
}));

import request from 'supertest';
import { VersionService } from '../../src/services/version.service';
import { app as versionsApp } from '../../src/handlers/versions';
import { updateShareSettingsSchema } from '../../src/validators/sharing.validators';
import { cleanupVersionsSchema } from '../../src/validators/version.validators';
import { exportPdfSchema } from '../../src/validators/export.validators';
import { updatePreferencesSchema } from '../../src/validators/user.validators';

describe('VersionService & Route Ordering', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('computes next versionNumber from max(versionNumber) + 1', async () => {
    const service = new VersionService();
    mockResumeFindFirst.mockResolvedValueOnce({
      id: 'res-1',
      userId: 'user-1',
      content: { summary: 'Hello' },
      templateId: 'modern',
    });
    mockVersionAggregate.mockResolvedValueOnce({
      _max: { versionNumber: 5 },
    });
    mockVersionCreate.mockResolvedValueOnce({
      id: 'ver-6',
      resumeId: 'res-1',
      userId: 'user-1',
      versionNumber: 6,
      versionName: 'Version 6',
      content: { summary: 'Hello' },
      templateId: 'modern',
    });

    const result = await service.createVersion('res-1', 'user-1');

    expect(mockVersionAggregate).toHaveBeenCalledWith({
      where: { resumeId: 'res-1' },
      _max: { versionNumber: true },
    });
    expect(mockVersionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          versionNumber: 6,
          versionName: 'Version 6',
        }),
      })
    );
    expect(result.versionNumber).toBe(6);
  });

  it('routes GET /resumes/:resumeId/versions/compare to compare handler (not :versionId)', async () => {
    mockGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'user-1',
          email: 'test@example.com',
          email_confirmed_at: '2026-01-01T00:00:00Z',
        },
      },
      error: null,
    });

    const res = await request(versionsApp)
      .get('/resumes/res-1/versions/compare')
      .set('Authorization', 'Bearer test-token');

    // Missing version1 & version2 returns 400 VALIDATION_ERROR from the compare route,
    // proving it was NOT shadowed by /:resumeId/versions/:versionId.
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('Additional Joi Validators', () => {
  it('validates updateShareSettingsSchema', () => {
    expect(updateShareSettingsSchema.validate({ isPublic: true }).error).toBeUndefined();
    expect(updateShareSettingsSchema.validate({ isPublic: 'yes' }).error).toBeDefined();
    expect(updateShareSettingsSchema.validate({}).error).toBeDefined();
  });

  it('validates cleanupVersionsSchema', () => {
    expect(cleanupVersionsSchema.validate({ keepCount: 5 }).error).toBeUndefined();
    expect(cleanupVersionsSchema.validate({}).value).toEqual({ keepCount: 10 });
    expect(cleanupVersionsSchema.validate({ keepCount: 0 }).error).toBeDefined();
    expect(cleanupVersionsSchema.validate({ keepCount: 101 }).error).toBeDefined();
  });

  it('validates exportPdfSchema', () => {
    expect(exportPdfSchema.validate({ html: '<div>Resume</div>', css: '' }).error).toBeUndefined();
    expect(exportPdfSchema.validate({ html: '' }).error).toBeDefined();
    expect(exportPdfSchema.validate({}).error).toBeDefined();
  });

  it('validates updatePreferencesSchema', () => {
    expect(updatePreferencesSchema.validate({ theme: 'dark' }).error).toBeUndefined();
    expect(updatePreferencesSchema.validate('invalid').error).toBeDefined();
  });
});
