import { ResumeService } from '../../src/services/resume.service';
import { updateResumeSchema } from '../../src/validators/resume.validators';
import { prisma } from '../../src/utils/prisma';
import { ConflictError } from '../../src/utils/errors';

jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    resume: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
  },
}));

jest.mock('../../src/services/billing/entitlement.service', () => ({
  entitlementService: {
    assertTemplateAccess: jest.fn().mockResolvedValue(undefined),
  },
}));

const mockedFindFirst = prisma.resume.findFirst as jest.Mock;
const mockedFindMany = prisma.resume.findMany as jest.Mock;
const mockedCount = prisma.resume.count as jest.Mock;
const mockedUpdate = prisma.resume.update as jest.Mock;
const mockedUpdateMany = prisma.resume.updateMany as jest.Mock;

describe('Mobile Resume Sync & Preview Projection', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('allows optional ISO expectedUpdatedAt in updateResumeSchema', () => {
    const valid = updateResumeSchema.validate({
      title: 'Updated Resume',
      expectedUpdatedAt: '2026-12-31T10:00:00.000Z',
    });
    expect(valid.error).toBeUndefined();

    const invalid = updateResumeSchema.validate({
      title: 'Updated Resume',
      expectedUpdatedAt: 'not-a-date',
    });
    expect(invalid.error).toBeDefined();
  });

  it('throws 409 RESUME_CONFLICT with latest server resume when expectedUpdatedAt is stale (atomic updateMany)', async () => {
    const serverResume = {
      id: 'res-1',
      userId: 'user-1',
      title: 'Cloud Title',
      templateId: 'modern',
      status: 'draft',
      content: { summary: 'Latest from web' },
      updatedAt: new Date('2026-12-31T12:00:00.000Z'),
    };
    mockedFindFirst.mockResolvedValueOnce(serverResume);
    mockedUpdateMany.mockResolvedValueOnce({ count: 0 });
    mockedFindFirst.mockResolvedValueOnce(serverResume);

    const service = new ResumeService();
    const promise = service.update('res-1', 'user-1', {
      title: 'Phone Offline Edit',
      expectedUpdatedAt: '2026-12-31T10:00:00.000Z',
    });

    await expect(promise).rejects.toBeInstanceOf(ConflictError);
    await expect(promise).rejects.toMatchObject({
      statusCode: 409,
      code: 'RESUME_CONFLICT',
      details: { latest: serverResume },
    });
    expect(mockedUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'res-1',
          userId: 'user-1',
          deletedAt: null,
          updatedAt: { lte: new Date('2026-12-31T10:00:00.000Z') },
        }),
      })
    );
    expect(mockedUpdate).not.toHaveBeenCalled();
  });

  it('succeeds when expectedUpdatedAt matches (atomic updateMany) or is omitted (backwards compatible)', async () => {
    const existing = {
      id: 'res-1',
      userId: 'user-1',
      title: 'Old Title',
      templateId: 'modern',
      status: 'draft',
      content: {},
      updatedAt: new Date('2026-12-31T12:00:00.000Z'),
    };
    mockedFindFirst.mockResolvedValueOnce(existing);
    mockedUpdateMany.mockResolvedValueOnce({ count: 1 });
    mockedFindFirst.mockResolvedValueOnce({ ...existing, title: 'New Title' });

    const service = new ResumeService();
    const updated = await service.update('res-1', 'user-1', {
      title: 'New Title',
      expectedUpdatedAt: '2026-12-31T12:00:00.000Z',
    });
    expect(updated.title).toBe('New Title');
    expect(mockedUpdateMany).toHaveBeenCalledTimes(1);

    mockedFindFirst.mockResolvedValueOnce(existing);
    mockedUpdate.mockResolvedValueOnce({ ...existing, title: 'Web Edit' });
    const webUpdated = await service.update('res-1', 'user-1', { title: 'Web Edit' });
    expect(webUpdated.title).toBe('Web Edit');
  });

  it('attaches lightweight previewSummary and strips raw content when includePreview is true', async () => {
    mockedFindMany.mockResolvedValueOnce([
      {
        id: 'res-1',
        userId: 'user-1',
        title: 'Senior SWE',
        description: null,
        templateId: 'modern',
        status: 'draft',
        isPublic: false,
        publicSlug: null,
        atsScore: 86,
        viewCount: 0,
        exportCount: 1,
        createdAt: new Date('2026-12-30T00:00:00Z'),
        updatedAt: new Date('2026-12-31T00:00:00Z'),
        content: {
          personalInfo: { fullName: 'Alex Rivera', title: 'Staff Mobile Engineer' },
          summary: 'Building fast native apps for millions of job seekers.',
          experience: [
            { jobTitle: 'Staff Engineer', company: 'Acme Corp' },
            { position: 'Senior Engineer', company: 'Beta Inc' },
            { jobTitle: 'Engineer', company: 'Old Co' },
          ],
          skills: [{ name: 'Kotlin' }, { name: 'Compose' }],
        },
      },
    ]);
    mockedCount.mockResolvedValueOnce(1);

    const service = new ResumeService();
    const result = await service.list('user-1', { includePreview: true });

    expect(result.resumes).toHaveLength(1);
    const first = result.resumes[0] as unknown as Record<string, unknown>;
    expect(first.content).toBeUndefined();
    expect(first.previewSummary).toEqual({
      fullName: 'Alex Rivera',
      title: 'Staff Mobile Engineer',
      summarySnippet: 'Building fast native apps for millions of job seekers.',
      headlineRoles: [
        { role: 'Staff Engineer', company: 'Acme Corp' },
        { role: 'Senior Engineer', company: 'Beta Inc' },
      ],
      skillCount: 2,
    });
  });

  it('omits content and previewSummary when includePreview is not requested', async () => {
    mockedFindMany.mockResolvedValueOnce([
      {
        id: 'res-1',
        userId: 'user-1',
        title: 'Senior SWE',
        description: null,
        templateId: 'modern',
        status: 'draft',
        isPublic: false,
        publicSlug: null,
        atsScore: 86,
        viewCount: 0,
        exportCount: 1,
        createdAt: new Date('2026-12-30T00:00:00Z'),
        updatedAt: new Date('2026-12-31T00:00:00Z'),
      },
    ]);
    mockedCount.mockResolvedValueOnce(1);

    const service = new ResumeService();
    const result = await service.list('user-1', {});

    const first = result.resumes[0] as unknown as Record<string, unknown>;
    expect(first.previewSummary).toBeUndefined();
    expect(mockedFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.not.objectContaining({ content: true }),
      })
    );
  });
});
