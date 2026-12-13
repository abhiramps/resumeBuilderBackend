import 'dotenv/config';
import serverless from 'serverless-http';
import { Router } from 'express';
import { UserRole } from '@prisma/client';
import { authenticate, AuthRequest, requireAdmin } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import {
  createTemplateSchema,
  toggleTemplateStatusSchema,
  updateTemplateSchema,
} from '../validators/template.validators';
import {
  adminUpdateResumeSchema,
  adminUpdateUserSchema,
  bulkUpdateSettingsSchema,
  createPlanSchema,
  updatePlanSchema,
  updateSettingSchema,
} from '../validators/admin.validators';
import { TemplateService } from '../services/template.service';
import { AnalyticsRange, AnalyticsService } from '../services/analytics.service';
import { AdminUserService } from '../services/admin-user.service';
import { AdminResumeService } from '../services/admin-resume.service';
import { SettingsService } from '../services/settings.service';
import { PlanService } from '../services/plan.service';
import { auditService } from '../services/audit.service';
import { createApp, mountRouter } from '../utils/create-app';

const app = createApp();
const router = Router();

const templateService = new TemplateService();
const analyticsService = new AnalyticsService();
const adminUserService = new AdminUserService();
const adminResumeService = new AdminResumeService();
const settingsService = new SettingsService();
const planService = new PlanService();

// Allow CORS preflight requests through before auth middleware (HTTP API ANY routes forward OPTIONS)
router.options('*', (_req, res) => {
  res.sendStatus(204);
});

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

// ==================== USERS MANAGEMENT ====================

router.get('/users', async (req, res, next) => {
  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 20;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const rawRole = typeof req.query.role === 'string' ? req.query.role : undefined;
    const role =
      rawRole === 'user' || rawRole === 'admin' || rawRole === 'super_admin'
        ? (rawRole as UserRole)
        : undefined;
    const tier = typeof req.query.tier === 'string' && req.query.tier ? req.query.tier : undefined;
    const isActive =
      req.query.isActive === 'true' ? true : req.query.isActive === 'false' ? false : undefined;

    const result = await adminUserService.listUsers({
      page,
      limit,
      search,
      role,
      tier,
      isActive,
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.get('/users/:id', async (req, res, next) => {
  try {
    const user = await adminUserService.getUserById(req.params.id);
    res.json({ user });
  } catch (error) {
    next(error);
  }
});

router.patch(
  '/users/:id',
  validateRequest(adminUpdateUserSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const caller = { id: req.user!.id, role: req.user!.role! };
      const { before, after } = await adminUserService.updateUser(req.params.id, req.body, caller);

      await auditService.record({
        adminId: caller.id,
        action: 'user.update',
        entityType: 'user',
        entityId: req.params.id,
        beforeData: before,
        afterData: after,
        req,
      });

      res.json({ user: after });
    } catch (error) {
      next(error);
    }
  }
);

router.post('/users/:id/suspend', async (req: AuthRequest, res, next) => {
  try {
    const caller = { id: req.user!.id, role: req.user!.role! };
    const { before, after } = await adminUserService.setUserActiveStatus(
      req.params.id,
      false,
      caller
    );

    await auditService.record({
      adminId: caller.id,
      action: 'user.suspend',
      entityType: 'user',
      entityId: req.params.id,
      beforeData: { isActive: before.isActive },
      afterData: { isActive: after.isActive },
      req,
    });

    res.json({ user: after });
  } catch (error) {
    next(error);
  }
});

router.post('/users/:id/reactivate', async (req: AuthRequest, res, next) => {
  try {
    const caller = { id: req.user!.id, role: req.user!.role! };
    const { before, after } = await adminUserService.setUserActiveStatus(
      req.params.id,
      true,
      caller
    );

    await auditService.record({
      adminId: caller.id,
      action: 'user.reactivate',
      entityType: 'user',
      entityId: req.params.id,
      beforeData: { isActive: before.isActive },
      afterData: { isActive: after.isActive },
      req,
    });

    res.json({ user: after });
  } catch (error) {
    next(error);
  }
});

// ==================== RESUMES MANAGEMENT ====================

router.get('/resumes', async (req, res, next) => {
  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 20;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const templateId =
      typeof req.query.templateId === 'string' && req.query.templateId
        ? req.query.templateId
        : undefined;
    const status =
      typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
    const isPublic =
      req.query.isPublic === 'true' ? true : req.query.isPublic === 'false' ? false : undefined;
    const includeDeleted = req.query.includeDeleted === 'true';

    const result = await adminResumeService.listResumes({
      page,
      limit,
      search,
      templateId,
      status,
      isPublic,
      includeDeleted,
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.get('/resumes/:id', async (req, res, next) => {
  try {
    const resume = await adminResumeService.getResumeById(req.params.id);
    res.json({ resume });
  } catch (error) {
    next(error);
  }
});

router.put(
  '/resumes/:id',
  validateRequest(adminUpdateResumeSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const adminId = req.user!.id;
      const { before, after } = await adminResumeService.updateResume(
        req.params.id,
        req.body,
        adminId
      );

      await auditService.record({
        adminId,
        action: 'resume.update',
        entityType: 'resume',
        entityId: req.params.id,
        beforeData: {
          title: before.title,
          templateId: before.templateId,
          status: before.status,
          isPublic: before.isPublic,
        },
        afterData: {
          title: after.title,
          templateId: after.templateId,
          status: after.status,
          isPublic: after.isPublic,
        },
        req,
      });

      res.json({ resume: after });
    } catch (error) {
      next(error);
    }
  }
);

router.delete('/resumes/:id', async (req: AuthRequest, res, next) => {
  try {
    const adminId = req.user!.id;
    const { before, after } = await adminResumeService.softDeleteResume(req.params.id);

    await auditService.record({
      adminId,
      action: 'resume.delete',
      entityType: 'resume',
      entityId: req.params.id,
      beforeData: { deletedAt: before.deletedAt, isPublic: before.isPublic },
      afterData: { deletedAt: after.deletedAt, isPublic: after.isPublic },
      req,
    });

    res.json({ resume: after, message: 'Resume soft-deleted successfully.' });
  } catch (error) {
    next(error);
  }
});

router.post('/resumes/:id/restore', async (req: AuthRequest, res, next) => {
  try {
    const adminId = req.user!.id;
    const { before, after } = await adminResumeService.restoreResume(req.params.id);

    await auditService.record({
      adminId,
      action: 'resume.restore',
      entityType: 'resume',
      entityId: req.params.id,
      beforeData: { deletedAt: before.deletedAt },
      afterData: { deletedAt: after.deletedAt },
      req,
    });

    res.json({ resume: after, message: 'Resume restored successfully.' });
  } catch (error) {
    next(error);
  }
});

// ==================== AUDIT LOGS ====================

router.get('/audit-logs', async (req, res, next) => {
  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 25;
    const entityType =
      typeof req.query.entityType === 'string' && req.query.entityType
        ? req.query.entityType
        : undefined;
    const action =
      typeof req.query.action === 'string' && req.query.action ? req.query.action : undefined;
    const adminId =
      typeof req.query.adminId === 'string' && req.query.adminId ? req.query.adminId : undefined;

    const result = await auditService.listLogs({
      page,
      limit,
      entityType,
      action,
      adminId,
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

// ==================== SETTINGS & CONFIGURATION ====================

router.get('/settings', async (_req, res, next) => {
  try {
    const settings = await settingsService.listAllSettings();
    res.json({ settings });
  } catch (error) {
    next(error);
  }
});

// Registered before /settings/:key so /bulk is not shadowed
router.put(
  '/settings/bulk',
  validateRequest(bulkUpdateSettingsSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const adminId = req.user!.id;
      const { before, after } = await settingsService.bulkUpdateSettings(
        req.body.settings,
        adminId
      );

      await auditService.record({
        adminId,
        action: 'setting.bulk_update',
        entityType: 'setting',
        entityId: null,
        beforeData: before,
        afterData: after,
        req,
      });

      res.json({ settings: after });
    } catch (error) {
      next(error);
    }
  }
);

router.put(
  '/settings/:key',
  validateRequest(updateSettingSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const adminId = req.user!.id;
      const { before, after } = await settingsService.updateSetting(
        req.params.key,
        req.body.value,
        adminId
      );

      await auditService.record({
        adminId,
        action: 'setting.update',
        entityType: 'setting',
        entityId: req.params.key,
        beforeData: { value: before.value },
        afterData: { value: after.value },
        req,
      });

      res.json({ setting: after });
    } catch (error) {
      next(error);
    }
  }
);

// ==================== SUBSCRIPTION PLANS (BILLING PREP) ====================

router.get('/plans', async (_req, res, next) => {
  try {
    const plans = await planService.listAllPlans();
    res.json({ plans });
  } catch (error) {
    next(error);
  }
});

router.post('/plans', validateRequest(createPlanSchema), async (req: AuthRequest, res, next) => {
  try {
    const adminId = req.user!.id;
    const plan = await planService.createPlan(req.body);

    await auditService.record({
      adminId,
      action: 'plan.create',
      entityType: 'plan',
      entityId: plan.id,
      afterData: plan,
      req,
    });

    res.status(201).json({ plan });
  } catch (error) {
    next(error);
  }
});

router.put('/plans/:id', validateRequest(updatePlanSchema), async (req: AuthRequest, res, next) => {
  try {
    const adminId = req.user!.id;
    const { before, after } = await planService.updatePlan(req.params.id, req.body);

    await auditService.record({
      adminId,
      action: 'plan.update',
      entityType: 'plan',
      entityId: req.params.id,
      beforeData: before,
      afterData: after,
      req,
    });

    res.json({ plan: after });
  } catch (error) {
    next(error);
  }
});

mountRouter(app, '/admin', router);

export { app };
export const handler = serverless(app);
