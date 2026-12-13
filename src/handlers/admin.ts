import 'dotenv/config';
import serverless from 'serverless-http';
import { Router } from 'express';
import { authenticate, AuthRequest, requireAdmin } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import {
  createTemplateSchema,
  toggleTemplateStatusSchema,
  updateTemplateSchema,
} from '../validators/template.validators';
import { TemplateService } from '../services/template.service';
import { AnalyticsRange, AnalyticsService } from '../services/analytics.service';
import { auditService } from '../services/audit.service';
import { createApp, mountRouter } from '../utils/create-app';

const app = createApp();
const router = Router();

const templateService = new TemplateService();
const analyticsService = new AnalyticsService();

// Protect every /admin/* route with JWT auth + DB role check
router.use(authenticate, requireAdmin);

// ==================== ANALYTICS ====================

router.get('/analytics/overview', async (_req, res, next) => {
  try {
    const overview = await analyticsService.getOverview();
    res.json(overview);
  } catch (error) {
    next(error);
  }
});

router.get('/analytics/timeseries', async (req, res, next) => {
  try {
    const rawRange = typeof req.query.range === 'string' ? req.query.range : '30d';
    const range: AnalyticsRange =
      rawRange === '7d' || rawRange === '30d' || rawRange === '90d' ? rawRange : '30d';
    const data = await analyticsService.getTimeseries(range);
    res.json(data);
  } catch (error) {
    next(error);
  }
});

router.get('/analytics/templates', async (_req, res, next) => {
  try {
    const usage = await analyticsService.getTemplateUsage();
    res.json({ templates: usage });
  } catch (error) {
    next(error);
  }
});

// ==================== TEMPLATES CMS ====================

router.get('/templates', async (_req, res, next) => {
  try {
    const templates = await templateService.listAllTemplates();
    res.json({ templates });
  } catch (error) {
    next(error);
  }
});

router.get('/templates/:id', async (req, res, next) => {
  try {
    const template = await templateService.getTemplateById(req.params.id);
    res.json({ template });
  } catch (error) {
    next(error);
  }
});

router.post(
  '/templates',
  validateRequest(createTemplateSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const adminId = req.user!.id;
      const template = await templateService.createTemplate(req.body, adminId);

      await auditService.record({
        adminId,
        action: 'template.create',
        entityType: 'template',
        entityId: template.id,
        afterData: template,
        req,
      });

      res.status(201).json({ template });
    } catch (error) {
      next(error);
    }
  }
);

router.put(
  '/templates/:id',
  validateRequest(updateTemplateSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const adminId = req.user!.id;
      const { before, after } = await templateService.updateTemplate(
        req.params.id,
        req.body,
        adminId
      );

      await auditService.record({
        adminId,
        action: 'template.update',
        entityType: 'template',
        entityId: after.id,
        beforeData: before,
        afterData: after,
        req,
      });

      res.json({ template: after });
    } catch (error) {
      next(error);
    }
  }
);

router.patch(
  '/templates/:id/status',
  validateRequest(toggleTemplateStatusSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const adminId = req.user!.id;
      const { before, after } = await templateService.toggleTemplateStatus(
        req.params.id,
        req.body,
        adminId
      );

      await auditService.record({
        adminId,
        action: 'template.status',
        entityType: 'template',
        entityId: after.id,
        beforeData: { isActive: before.isActive, isDefault: before.isDefault },
        afterData: { isActive: after.isActive, isDefault: after.isDefault },
        req,
      });

      res.json({ template: after });
    } catch (error) {
      next(error);
    }
  }
);

router.post('/templates/:id/duplicate', async (req: AuthRequest, res, next) => {
  try {
    const adminId = req.user!.id;
    const template = await templateService.duplicateTemplate(req.params.id, adminId);

    await auditService.record({
      adminId,
      action: 'template.duplicate',
      entityType: 'template',
      entityId: template.id,
      afterData: { sourceId: req.params.id, slug: template.slug },
      req,
    });

    res.status(201).json({ template });
  } catch (error) {
    next(error);
  }
});

router.delete('/templates/:id', async (req: AuthRequest, res, next) => {
  try {
    const adminId = req.user!.id;
    const result = await templateService.deleteTemplate(req.params.id, adminId);

    await auditService.record({
      adminId,
      action: result.archived ? 'template.archive' : 'template.delete',
      entityType: 'template',
      entityId: req.params.id,
      beforeData: result.before,
      afterData: result.template,
      req,
    });

    res.json({
      deleted: result.deleted,
      archived: result.archived,
      resumeCount: result.resumeCount,
      template: result.template,
      message: result.archived
        ? `Template is referenced by ${result.resumeCount} resume(s) and was archived instead of deleted.`
        : 'Template deleted successfully.',
    });
  } catch (error) {
    next(error);
  }
});

mountRouter(app, '/admin', router);

export { app };
export const handler = serverless(app);
