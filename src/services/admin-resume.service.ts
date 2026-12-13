import { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { NotFoundError } from '../utils/errors';

export interface AdminResumeListParams {
  page?: number;
  limit?: number;
  search?: string;
  templateId?: string;
  status?: string;
  isPublic?: boolean;
  includeDeleted?: boolean;
}

export interface AdminResumeUpdateInput {
  title?: string;
  description?: string | null;
  templateId?: string;
  status?: string;
  isPublic?: boolean;
  content?: Record<string, unknown>;
  changesSummary?: string;
}

export class AdminResumeService {
  async listResumes(params: AdminResumeListParams) {
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(100, Math.max(1, params.limit || 20));
    const skip = (page - 1) * limit;

    const where: Prisma.ResumeWhereInput = {};
    if (!params.includeDeleted) {
      where.deletedAt = null;
    }
    if (params.templateId) where.templateId = params.templateId;
    if (params.status) where.status = params.status;
    if (params.isPublic !== undefined) where.isPublic = params.isPublic;
    if (params.search?.trim()) {
      const q = params.search.trim();
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { user: { email: { contains: q, mode: 'insensitive' } } },
        { user: { fullName: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [resumes, total] = await Promise.all([
      prisma.resume.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip,
        take: limit,
        select: {
          id: true,
          userId: true,
          title: true,
          description: true,
          templateId: true,
          status: true,
          isPublic: true,
          publicSlug: true,
          viewCount: true,
          exportCount: true,
          version: true,
          createdAt: true,
          updatedAt: true,
          deletedAt: true,
          user: {
            select: { id: true, email: true, fullName: true },
          },
          _count: {
            select: { versions: true },
          },
        },
      }),
      prisma.resume.count({ where }),
    ]);

    return {
      resumes,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async getResumeById(resumeId: string) {
    const resume = await prisma.resume.findUnique({
      where: { id: resumeId },
      include: {
        user: {
          select: { id: true, email: true, fullName: true, subscriptionTier: true },
        },
        versions: {
          orderBy: { versionNumber: 'desc' },
          take: 10,
          select: {
            id: true,
            versionNumber: true,
            versionName: true,
            changesSummary: true,
            createdBy: true,
            createdAt: true,
          },
        },
      },
    });

    if (!resume) {
      throw new NotFoundError('Resume not found', 'RESUME_NOT_FOUND');
    }

    return resume;
  }

  /**
   * Update a resume as admin. Automatically saves a version backup snapshot
   * before overwriting content or templateId so admin changes are reversible.
   */
  async updateResume(resumeId: string, updates: AdminResumeUpdateInput, adminId: string) {
    const existing = await prisma.resume.findUnique({ where: { id: resumeId } });
    if (!existing) {
      throw new NotFoundError('Resume not found', 'RESUME_NOT_FOUND');
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (updates.content !== undefined || updates.templateId !== undefined) {
        const latestVersion = await tx.resumeVersion.findFirst({
          where: { resumeId },
          orderBy: { versionNumber: 'desc' },
          select: { versionNumber: true },
        });
        const nextVersionNumber = (latestVersion?.versionNumber || 0) + 1;

        await tx.resumeVersion.create({
          data: {
            resumeId,
            userId: existing.userId,
            versionNumber: nextVersionNumber,
            versionName: `Admin backup v${nextVersionNumber}`,
            content: existing.content as Prisma.InputJsonValue,
            templateId: existing.templateId,
            createdBy: adminId,
            changesSummary: updates.changesSummary || 'Automatic backup before admin edit',
          },
        });
      }

      const data: Prisma.ResumeUpdateInput = {
        version: { increment: 1 },
      };
      if (updates.title !== undefined) data.title = updates.title;
      if (updates.description !== undefined) data.description = updates.description;
      if (updates.templateId !== undefined) data.templateId = updates.templateId;
      if (updates.status !== undefined) data.status = updates.status;
      if (updates.isPublic !== undefined) data.isPublic = updates.isPublic;
      if (updates.content !== undefined) {
        data.content = updates.content as Prisma.InputJsonValue;
      }

      return tx.resume.update({
        where: { id: resumeId },
        data,
      });
    });

    return { before: existing, after: updated };
  }

  async softDeleteResume(resumeId: string) {
    const existing = await prisma.resume.findUnique({ where: { id: resumeId } });
    if (!existing) {
      throw new NotFoundError('Resume not found', 'RESUME_NOT_FOUND');
    }

    const updated = await prisma.resume.update({
      where: { id: resumeId },
      data: { deletedAt: new Date(), isPublic: false },
    });

    return { before: existing, after: updated };
  }

  async restoreResume(resumeId: string) {
    const existing = await prisma.resume.findUnique({ where: { id: resumeId } });
    if (!existing) {
      throw new NotFoundError('Resume not found', 'RESUME_NOT_FOUND');
    }

    const updated = await prisma.resume.update({
      where: { id: resumeId },
      data: { deletedAt: null },
    });

    return { before: existing, after: updated };
  }
}
