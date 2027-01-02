import { prisma } from '../utils/prisma';
import {
  CreateResumeData,
  UpdateResumeData,
  Resume,
  ResumeListOptions,
  ResumeSearchOptions,
  ResumeContent,
  ResumePreviewSummary,
} from '../types/resume.types';
import { ShareResumeResponse, PublicResumeView, ResumeAnalytics } from '../types/sharing.types';
import { ExportedResume, ImportResumeData, BulkExportData } from '../types/import-export.types';
import { assertCanCreateResume } from '../utils/subscription-limits';
import { entitlementService } from './billing/entitlement.service';
import { NotFoundError, BadRequestError, ConflictError } from '../utils/errors';
import { Prisma } from '@prisma/client';
import { nanoid } from 'nanoid';
import { config } from '../config';

const RESUME_LIST_SELECT = {
  id: true,
  userId: true,
  title: true,
  description: true,
  templateId: true,
  status: true,
  isPublic: true,
  publicSlug: true,
  atsScore: true,
  viewCount: true,
  exportCount: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ResumeSelect;

function buildPreviewSummary(rawContent: unknown): ResumePreviewSummary {
  const content =
    rawContent && typeof rawContent === 'object' ? (rawContent as Record<string, unknown>) : {};
  const personal =
    content.personalInfo && typeof content.personalInfo === 'object'
      ? (content.personalInfo as Record<string, unknown>)
      : {};
  const summaryText = typeof content.summary === 'string' ? content.summary.trim() : '';
  const summarySnippet =
    summaryText.length > 140 ? `${summaryText.slice(0, 137).trimEnd()}...` : summaryText;
  const experience = Array.isArray(content.experience) ? content.experience : [];
  const headlineRoles = experience
    .slice(0, 2)
    .map((entry) => {
      const item = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
      const role =
        (typeof item.jobTitle === 'string' && item.jobTitle.trim()) ||
        (typeof item.position === 'string' && item.position.trim()) ||
        '';
      const company = typeof item.company === 'string' ? item.company.trim() : '';
      return { role, company };
    })
    .filter((r) => r.role || r.company);
  const skills = Array.isArray(content.skills) ? content.skills : [];

  return {
    fullName: typeof personal.fullName === 'string' ? personal.fullName.trim() : '',
    title: typeof personal.title === 'string' ? personal.title.trim() : '',
    summarySnippet,
    headlineRoles,
    skillCount: skills.length,
  };
}

export class ResumeService {
  async create(userId: string, data: CreateResumeData): Promise<Resume> {
    // Check subscription limits (throws rich 403 RESUME_LIMIT_REACHED with quota details)
    await assertCanCreateResume(userId);

    const templateId = data.templateId || 'modern';
    await entitlementService.assertTemplateAccess(userId, templateId);

    const resume = await prisma.resume.create({
      data: {
        userId,
        title: data.title,
        templateId,
        content: (data.content || {}) as Prisma.InputJsonValue,
        status: 'draft',
      },
    });

    await this.adjustResumeCount(userId, 1);

    return resume as Resume;
  }

  async getById(resumeId: string, userId: string): Promise<Resume> {
    const resume = await prisma.resume.findFirst({
      where: {
        id: resumeId,
        userId,
        deletedAt: null,
      },
    });

    if (!resume) {
      throw new NotFoundError('Resume not found', 'RESUME_NOT_FOUND');
    }

    return resume as Resume;
  }

  async list(
    userId: string,
    options: ResumeListOptions = {}
  ): Promise<{ resumes: Resume[]; total: number }> {
    const {
      page = 1,
      limit = 10,
      status,
      template,
      sortBy = 'updatedAt',
      sortOrder = 'desc',
      includePreview = false,
    } = options;
    const offset = (page - 1) * limit;

    const where: Prisma.ResumeWhereInput = {
      userId,
      deletedAt: null,
      ...(status && { status }),
      ...(template && { templateId: template }),
    };

    // Build orderBy clause
    const orderBy: Prisma.ResumeOrderByWithRelationInput = {};
    if (sortBy === 'title') {
      orderBy.title = sortOrder;
    } else if (sortBy === 'createdAt') {
      orderBy.createdAt = sortOrder;
    } else {
      orderBy.updatedAt = sortOrder;
    }

    const select = includePreview ? { ...RESUME_LIST_SELECT, content: true } : RESUME_LIST_SELECT;

    const [resumes, total] = await Promise.all([
      prisma.resume.findMany({
        where,
        orderBy,
        skip: offset,
        take: limit,
        // Exclude large content field from list view unless lightweight preview projection is requested
        select,
      }),
      prisma.resume.count({ where }),
    ]);

    const mapped = includePreview
      ? resumes.map((row) => {
          const { content, ...rest } = row as Record<string, unknown>;
          return {
            ...rest,
            previewSummary: buildPreviewSummary(content),
          };
        })
      : resumes;

    return {
      resumes: mapped as unknown as Resume[],
      total,
    };
  }

  async search(
    userId: string,
    query: string,
    options: ResumeSearchOptions = {}
  ): Promise<{ resumes: Resume[]; total: number }> {
    const {
      page = 1,
      limit = 10,
      status,
      template,
      sortBy = 'relevance',
      sortOrder = 'desc',
    } = options;
    const offset = (page - 1) * limit;

    // Build search conditions
    const searchTerms = query.trim().toLowerCase();

    if (!searchTerms) {
      // If no search query, return regular list
      const listOptions: ResumeListOptions = {
        page: options.page,
        limit: options.limit,
        status: options.status,
        template: options.template,
        sortBy: options.sortBy === 'relevance' ? 'updatedAt' : options.sortBy,
        sortOrder: options.sortOrder,
      };
      return this.list(userId, listOptions);
    }

    // Search in title, description, and content
    const where: Prisma.ResumeWhereInput = {
      userId,
      deletedAt: null,
      ...(status && { status }),
      ...(template && { templateId: template }),
      OR: [
        {
          title: {
            contains: searchTerms,
            mode: 'insensitive',
          },
        },
        {
          description: {
            contains: searchTerms,
            mode: 'insensitive',
          },
        },
        // Search in JSON content (Prisma supports JSON path queries)
        {
          content: {
            path: ['personalInfo', 'fullName'],
            string_contains: searchTerms,
          },
        },
        {
          content: {
            path: ['summary'],
            string_contains: searchTerms,
          },
        },
      ],
    };

    // Build orderBy clause
    let orderBy: Prisma.ResumeOrderByWithRelationInput = {};
    if (sortBy === 'relevance') {
      // For relevance, prioritize title matches, then sort by updated date
      orderBy = { updatedAt: 'desc' };
    } else if (sortBy === 'title') {
      orderBy.title = sortOrder;
    } else if (sortBy === 'createdAt') {
      orderBy.createdAt = sortOrder;
    } else {
      orderBy.updatedAt = sortOrder;
    }

    const [resumes, total] = await Promise.all([
      prisma.resume.findMany({
        where,
        orderBy,
        skip: offset,
        take: limit,
        select: RESUME_LIST_SELECT,
      }),
      prisma.resume.count({ where }),
    ]);

    return {
      resumes: resumes as unknown as Resume[],
      total,
    };
  }

  async update(resumeId: string, userId: string, updates: UpdateResumeData): Promise<Resume> {
    // Verify ownership
    const existing = await this.getById(resumeId, userId);

    // Enforce Pro template access only when switching to a different template
    if (updates.templateId !== undefined && updates.templateId !== existing.templateId) {
      await entitlementService.assertTemplateAccess(userId, updates.templateId);
    }

    const updateData: Prisma.ResumeUpdateInput = {};
    if (updates.title !== undefined) updateData.title = updates.title;
    if (updates.templateId !== undefined) updateData.templateId = updates.templateId;
    if (updates.status !== undefined) updateData.status = updates.status;
    if (updates.content !== undefined)
      updateData.content = updates.content as Prisma.InputJsonValue;

    // Optional atomic optimistic concurrency guard for mobile offline sync
    if (updates.expectedUpdatedAt) {
      const expectedDate = new Date(updates.expectedUpdatedAt);
      if (!Number.isNaN(expectedDate.getTime())) {
        const result = await prisma.resume.updateMany({
          where: {
            id: resumeId,
            userId,
            deletedAt: null,
            updatedAt: { lte: expectedDate },
          },
          data: updateData,
        });
        if (result.count === 0) {
          const latest = await this.getById(resumeId, userId);
          throw new ConflictError(
            'This resume was updated on another device.',
            'RESUME_CONFLICT',
            { latest }
          );
        }
        return this.getById(resumeId, userId);
      }
    }

    const resume = await prisma.resume.update({
      where: { id: resumeId },
      data: updateData,
    });

    return resume as Resume;
  }

  async delete(resumeId: string, userId: string): Promise<void> {
    // Verify ownership
    await this.getById(resumeId, userId);

    // Soft delete
    await prisma.resume.update({
      where: { id: resumeId },
      data: { deletedAt: new Date() },
    });

    await this.adjustResumeCount(userId, -1);
  }

  async share(resumeId: string, userId: string): Promise<ShareResumeResponse> {
    // Verify ownership
    const resume = await this.getById(resumeId, userId);

    // Check if already shared
    if (resume.isPublic && resume.publicSlug) {
      return {
        slug: resume.publicSlug,
        url: `${config.frontend.url}/public/${resume.publicSlug}`,
        isPublic: true,
      };
    }

    // Generate unique slug
    const slug = nanoid(12);

    // Update resume to be public
    await prisma.resume.update({
      where: { id: resumeId },
      data: {
        isPublic: true,
        publicSlug: slug,
      },
    });

    return {
      slug,
      url: `${config.frontend.url}/public/${slug}`,
      isPublic: true,
    };
  }

  async getPublicResume(slug: string): Promise<PublicResumeView> {
    const resume = await prisma.resume.findFirst({
      where: {
        publicSlug: slug,
        isPublic: true,
        deletedAt: null,
      },
    });

    if (!resume) {
      throw new NotFoundError(
        'This shared resume link is unavailable, private, or no longer exists.',
        'PUBLIC_RESUME_NOT_FOUND'
      );
    }

    // Increment view count
    await prisma.resume.update({
      where: { id: resume.id },
      data: { viewCount: { increment: 1 } },
    });

    return {
      id: resume.id,
      title: resume.title,
      templateId: resume.templateId,
      content: resume.content,
      viewCount: resume.viewCount + 1,
      createdAt: resume.createdAt,
      updatedAt: resume.updatedAt,
    };
  }

  async unshare(resumeId: string, userId: string): Promise<void> {
    // Verify ownership
    await this.getById(resumeId, userId);

    // Update resume to be private
    await prisma.resume.update({
      where: { id: resumeId },
      data: {
        isPublic: false,
        publicSlug: null,
      },
    });
  }

  async getAnalytics(resumeId: string, userId: string): Promise<ResumeAnalytics> {
    // Verify ownership
    const resume = await this.getById(resumeId, userId);

    return {
      resumeId: resume.id,
      viewCount: resume.viewCount,
      exportCount: resume.exportCount,
      lastViewedAt: null, // Can be enhanced with view tracking table
      lastExportedAt: resume.lastExportedAt,
    };
  }

  async updateShareSettings(resumeId: string, userId: string, isPublic: boolean): Promise<Resume> {
    // Verify ownership
    const resume = await this.getById(resumeId, userId);

    const updateData: Prisma.ResumeUpdateInput = {
      isPublic,
    };

    // If making private, clear the slug; if making public without a slug, generate one
    if (!isPublic) {
      updateData.publicSlug = null;
    } else if (!resume.publicSlug) {
      updateData.publicSlug = nanoid(12);
    }

    const updatedResume = await prisma.resume.update({
      where: { id: resumeId },
      data: updateData,
    });

    return updatedResume as Resume;
  }

  async export(resumeId: string, userId: string): Promise<ExportedResume> {
    const resume = await this.getById(resumeId, userId);

    // Update export count
    await prisma.resume.update({
      where: { id: resumeId },
      data: {
        exportCount: { increment: 1 },
        lastExportedAt: new Date(),
      },
    });

    return {
      version: '1.0',
      exportedAt: new Date().toISOString(),
      resume: {
        title: resume.title,
        templateId: resume.templateId,
        content: resume.content as ResumeContent,
        status: resume.status,
      },
    };
  }

  async import(userId: string, data: ImportResumeData): Promise<Resume> {
    // Support both flat { title, templateId, content } and wrapped { version, resume: { ... } }
    const resumePayload = data.resume ?? {
      title: data.title,
      templateId: data.templateId,
      content: data.content,
    };

    // Validate import data
    if (!resumePayload || !resumePayload.content) {
      throw new BadRequestError(
        'Invalid import data: resume content is required.',
        'INVALID_IMPORT_DATA'
      );
    }

    // Check version compatibility
    if (data.version && data.version !== '1.0' && data.version !== '1.0.0') {
      throw new BadRequestError(
        `Unsupported import version: ${data.version}.`,
        'UNSUPPORTED_IMPORT_VERSION'
      );
    }

    // Check subscription limits & template access
    await assertCanCreateResume(userId);
    const templateId = resumePayload.templateId || 'professional';
    await entitlementService.assertTemplateAccess(userId, templateId);

    // Create resume from imported data
    const resume = await prisma.resume.create({
      data: {
        userId,
        title: resumePayload.title || 'Imported Resume',
        templateId,
        content: resumePayload.content as Prisma.InputJsonValue,
        status: 'draft',
      },
    });

    await this.adjustResumeCount(userId, 1);

    return resume as Resume;
  }

  async duplicate(resumeId: string, userId: string): Promise<Resume> {
    // Get original resume
    const original = await this.getById(resumeId, userId);

    // Check subscription limits & template access
    await assertCanCreateResume(userId);
    await entitlementService.assertTemplateAccess(userId, original.templateId);

    // Create duplicate
    const duplicate = await prisma.resume.create({
      data: {
        userId,
        title: `${original.title} (Copy)`,
        templateId: original.templateId,
        content: original.content as Prisma.InputJsonValue,
        status: 'draft',
      },
    });

    await this.adjustResumeCount(userId, 1);

    return duplicate as Resume;
  }

  async bulkExport(userId: string, resumeIds?: string[]): Promise<BulkExportData> {
    // Build where clause
    const where: Prisma.ResumeWhereInput = {
      userId,
      deletedAt: null,
      ...(resumeIds && resumeIds.length > 0 && { id: { in: resumeIds } }),
    };

    const resumes = await prisma.resume.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
    });

    return {
      version: '1.0',
      exportedAt: new Date().toISOString(),
      resumes: resumes.map((resume) => ({
        id: resume.id,
        title: resume.title,
        templateId: resume.templateId,
        content: resume.content as ResumeContent,
        status: resume.status,
        createdAt: resume.createdAt.toISOString(),
        updatedAt: resume.updatedAt.toISOString(),
      })),
    };
  }

  private async adjustResumeCount(userId: string, delta: number): Promise<void> {
    await prisma.user.update({
      where: { id: userId },
      data: { resumeCount: { increment: delta } },
    });
  }
}
