import { prisma } from '../utils/prisma';
import { NotFoundError } from '../utils/errors';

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
}
