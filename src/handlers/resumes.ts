import 'dotenv/config';
import serverless from 'serverless-http';
import { Router } from 'express';
import { ResumeService } from '../services/resume.service';
import { authenticate, AuthRequest } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import {
  createResumeSchema,
  importResumeSchema,
  updateResumeSchema,
} from '../validators/resume.validators';
import { createApp, mountRouter } from '../utils/create-app';
import { BadRequestError } from '../utils/errors';

const app = createApp();
const router = Router();
const resumeService = new ResumeService();

function parsePositiveInt(value: unknown, fallback: number, max?: number): number {
  if (typeof value !== 'string') return fallback;
  const parsed = parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed < 1) return fallback;
  return max !== undefined ? Math.min(parsed, max) : parsed;
}

// Import resume
router.post(
  '/import',
  authenticate,
  validateRequest(importResumeSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const resume = await resumeService.import(req.user!.id, req.body);
      res.status(201).json({ data: resume });
    } catch (error) {
      next(error);
    }
  }
);

// Bulk JSON export (distinct from POST /resumes/export which routes to exportPdf Lambda)
router.post('/bulk-export', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const { resumeIds } = req.body ?? {};
    if (
      resumeIds !== undefined &&
      (!Array.isArray(resumeIds) || !resumeIds.every((id) => typeof id === 'string'))
    ) {
      throw new BadRequestError('resumeIds must be an array of resume IDs.', 'VALIDATION_ERROR');
    }
    const data = await resumeService.bulkExport(req.user!.id, resumeIds);
    res.json({ data });
  } catch (error) {
    next(error);
  }
});

// Create resume
router.post(
  '/',
  authenticate,
  validateRequest(createResumeSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const resume = await resumeService.create(req.user!.id, req.body);
      res.status(201).json({ data: resume });
    } catch (error) {
      next(error);
    }
  }
);

// Search resumes
router.get('/search', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const { q, page, limit, status, template, sortBy, sortOrder } = req.query;

    if (!q || typeof q !== 'string') {
      throw new BadRequestError('Search query parameter "q" is required', 'VALIDATION_ERROR');
    }

    const pageNum = parsePositiveInt(page, 1);
    const limitNum = parsePositiveInt(limit, 10, 100);

    const result = await resumeService.search(req.user!.id, q, {
      page: pageNum,
      limit: limitNum,
      status: status as 'draft' | 'published' | undefined,
      template: template as string | undefined,
      sortBy: sortBy as 'updatedAt' | 'createdAt' | 'title' | 'relevance' | undefined,
      sortOrder: sortOrder as 'asc' | 'desc' | undefined,
    });

    res.json({
      data: result.resumes,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total: result.total,
        totalPages: Math.ceil(result.total / limitNum),
      },
    });
  } catch (error) {
    next(error);
  }
});

// List resumes
router.get('/', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const { page, limit, status, template, sortBy, sortOrder, includePreview } = req.query;
    const pageNum = parsePositiveInt(page, 1);
    const limitNum = parsePositiveInt(limit, 10, 100);

    const result = await resumeService.list(req.user!.id, {
      page: pageNum,
      limit: limitNum,
      status: status as 'draft' | 'published' | undefined,
      template: template as string | undefined,
      sortBy: sortBy as 'updatedAt' | 'createdAt' | 'title' | undefined,
      sortOrder: sortOrder as 'asc' | 'desc' | undefined,
      includePreview: includePreview === 'true',
    });

    res.set('Cache-Control', 'private, max-age=1');

    res.json({
      data: result.resumes,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total: result.total,
        totalPages: Math.ceil(result.total / limitNum),
      },
    });
  } catch (error) {
    next(error);
  }
});

// Get resume by ID
router.get('/:id', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const resume = await resumeService.getById(req.params.id, req.user!.id);
    res.json({ data: resume });
  } catch (error) {
    next(error);
  }
});

// Update resume
router.put(
  '/:id',
  authenticate,
  validateRequest(updateResumeSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const resume = await resumeService.update(req.params.id, req.user!.id, req.body);
      res.json({ data: resume });
    } catch (error) {
      next(error);
    }
  }
);

// Export resume as JSON
router.get('/:id/export', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const data = await resumeService.export(req.params.id, req.user!.id);
    res.json({ data });
  } catch (error) {
    next(error);
  }
});

// Duplicate resume
router.post('/:id/duplicate', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const resume = await resumeService.duplicate(req.params.id, req.user!.id);
    res.status(201).json({ data: resume });
  } catch (error) {
    next(error);
  }
});

// Delete resume
router.delete('/:id', authenticate, async (req: AuthRequest, res, next) => {
  try {
    await resumeService.delete(req.params.id, req.user!.id);
    res.json({ message: 'Resume deleted successfully' });
  } catch (error) {
    next(error);
  }
});

mountRouter(app, '/resumes', router);

export { app };
export const handler = serverless(app);
