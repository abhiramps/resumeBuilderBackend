import { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { ConflictError, NotFoundError } from '../utils/errors';
import { CreateTemplateInput } from '../types/template.types';

export class TemplateService {
  /**
   * List active resume templates for public/editor consumption
   */
  async listActiveTemplates(category?: string) {
    return prisma.resumeTemplate.findMany({
      where: {
        isActive: true,
        ...(category ? { category } : {}),
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /**
   * Get a single active template by its slug
   */
  async getActiveTemplateBySlug(slug: string) {
    const template = await prisma.resumeTemplate.findFirst({
      where: {
        slug,
        isActive: true,
      },
    });

    if (!template) {
      throw new NotFoundError(`Template "${slug}" not found`, 'TEMPLATE_NOT_FOUND');
    }

    return template;
  }

  /**
   * Admin: list all templates (active & inactive) with resume usage counts
   */
  async listAllTemplates() {
    const [templates, usageCounts] = await Promise.all([
      prisma.resumeTemplate.findMany({
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      }),
      prisma.resume.groupBy({
        by: ['templateId'],
        where: { deletedAt: null },
        _count: { id: true },
      }),
    ]);

    const countMap = new Map<string, number>();
    for (const row of usageCounts) {
      countMap.set(row.templateId, row._count.id);
    }

    return templates.map((tpl) => ({
      ...tpl,
      resumeCount: countMap.get(tpl.slug) || 0,
    }));
  }

  /**
   * Admin: get a single template by ID
   */
  async getTemplateById(id: string) {
    const template = await prisma.resumeTemplate.findUnique({ where: { id } });
    if (!template) {
      throw new NotFoundError('Template not found', 'TEMPLATE_NOT_FOUND');
    }

    const resumeCount = await prisma.resume.count({
      where: { templateId: template.slug, deletedAt: null },
    });

    return { ...template, resumeCount };
  }

  /**
   * Admin: create a new resume template
   */
  async createTemplate(input: CreateTemplateInput, adminId: string) {
    const existing = await prisma.resumeTemplate.findUnique({
      where: { slug: input.slug },
    });
    if (existing) {
      throw new ConflictError(
        `A template with slug "${input.slug}" already exists`,
        'TEMPLATE_SLUG_EXISTS'
      );
    }

    return prisma.$transaction(async (tx) => {
      if (input.isDefault) {
        await tx.resumeTemplate.updateMany({
          where: { isDefault: true },
          data: { isDefault: false },
        });
      }

      return tx.resumeTemplate.create({
        data: {
          slug: input.slug,
          name: input.name,
          description: input.description,
          category: input.category || 'professional',
          engineType: input.engineType || 'schema',
          config: input.config as unknown as Prisma.InputJsonValue,
          defaultLayout: (input.defaultLayout || {}) as Prisma.InputJsonValue,
          previewUrl: input.previewUrl || null,
          atsScore: input.atsScore ?? 95,
          bestFor: input.bestFor || '',
          features: input.features || [],
          requiredTier: input.requiredTier || 'free',
          isActive: input.isActive ?? true,
          isDefault: input.isDefault ?? false,
          sortOrder: input.sortOrder ?? 10,
          createdBy: adminId,
          updatedBy: adminId,
        },
      });
    });
  }

  /**
   * Admin: update an existing resume template (increments version)
   */
  async updateTemplate(
    id: string,
    input: Partial<Omit<CreateTemplateInput, 'slug'>>,
    adminId: string
  ) {
    const existing = await prisma.resumeTemplate.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundError('Template not found', 'TEMPLATE_NOT_FOUND');
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (input.isDefault) {
        await tx.resumeTemplate.updateMany({
          where: { isDefault: true, id: { not: id } },
          data: { isDefault: false },
        });
      }

      const data: Prisma.ResumeTemplateUpdateInput = {
        updatedBy: adminId,
        version: { increment: 1 },
      };

      if (input.name !== undefined) data.name = input.name;
      if (input.description !== undefined) data.description = input.description;
      if (input.category !== undefined) data.category = input.category;
      if (input.engineType !== undefined) data.engineType = input.engineType;
      if (input.config !== undefined) {
        data.config = input.config as unknown as Prisma.InputJsonValue;
      }
      if (input.defaultLayout !== undefined) {
        data.defaultLayout = input.defaultLayout as Prisma.InputJsonValue;
      }
      if (input.previewUrl !== undefined) data.previewUrl = input.previewUrl || null;
      if (input.atsScore !== undefined) data.atsScore = input.atsScore;
      if (input.bestFor !== undefined) data.bestFor = input.bestFor;
      if (input.features !== undefined) data.features = input.features;
      if (input.requiredTier !== undefined) data.requiredTier = input.requiredTier;
      if (input.isActive !== undefined) data.isActive = input.isActive;
      if (input.isDefault !== undefined) data.isDefault = input.isDefault;
      if (input.sortOrder !== undefined) data.sortOrder = input.sortOrder;

      return tx.resumeTemplate.update({
        where: { id },
        data,
      });
    });

    return { before: existing, after: updated };
  }

  /**
   * Admin: toggle active or default status
   */
  async toggleTemplateStatus(
    id: string,
    updates: { isActive?: boolean; isDefault?: boolean },
    adminId: string
  ) {
    return this.updateTemplate(id, updates, adminId);
  }

  /**
   * Admin: duplicate an existing template as a new schema template
   */
  async duplicateTemplate(id: string, adminId: string) {
    const source = await prisma.resumeTemplate.findUnique({ where: { id } });
    if (!source) {
      throw new NotFoundError('Template not found', 'TEMPLATE_NOT_FOUND');
    }

    let suffix = 1;
    let candidateSlug = `${source.slug}-copy`;
    while (await prisma.resumeTemplate.findUnique({ where: { slug: candidateSlug } })) {
      suffix += 1;
      candidateSlug = `${source.slug}-copy-${suffix}`;
    }

    return prisma.resumeTemplate.create({
      data: {
        slug: candidateSlug,
        name: `${source.name} (Copy)`,
        description: source.description,
        category: source.category,
        engineType: 'schema',
        config: source.config as Prisma.InputJsonValue,
        defaultLayout: source.defaultLayout as Prisma.InputJsonValue,
        previewUrl: source.previewUrl,
        atsScore: source.atsScore,
        bestFor: source.bestFor,
        features: source.features,
        requiredTier: source.requiredTier,
        isActive: false,
        isDefault: false,
        sortOrder: source.sortOrder + 1,
        createdBy: adminId,
        updatedBy: adminId,
      },
    });
  }

  /**
   * Admin: delete template if unused, or soft-archive (isActive: false) if resumes reference it
   */
  async deleteTemplate(id: string, adminId: string) {
    const existing = await prisma.resumeTemplate.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundError('Template not found', 'TEMPLATE_NOT_FOUND');
    }

    const resumeCount = await prisma.resume.count({
      where: { templateId: existing.slug },
    });

    if (resumeCount > 0) {
      const archived = await prisma.resumeTemplate.update({
        where: { id },
        data: { isActive: false, isDefault: false, updatedBy: adminId },
      });
      return {
        deleted: false,
        archived: true,
        resumeCount,
        template: archived,
        before: existing,
      };
    }

    await prisma.resumeTemplate.delete({ where: { id } });
    return {
      deleted: true,
      archived: false,
      resumeCount: 0,
      template: null,
      before: existing,
    };
  }
}
