import 'dotenv/config';
import serverless from 'serverless-http';
import { Router } from 'express';
import { VersionService } from '../services/version.service';
import { authenticate, AuthRequest } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import { createVersionSchema, cleanupVersionsSchema } from '../validators/version.validators';
import { createApp, mountRouter } from '../utils/create-app';
import { BadRequestError } from '../utils/errors';

const app = createApp();
const router = Router();
const versionService = new VersionService();

// Create version snapshot
router.post(
  '/:resumeId/versions',
  authenticate,
  validateRequest(createVersionSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const version = await versionService.createVersion(
        req.params.resumeId,
        req.user!.id,
        req.body
      );
      res.status(201).json({ data: version });
    } catch (error) {
      next(error);
    }
  }
);

// List resume versions
router.get('/:resumeId/versions', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const versions = await versionService.listVersions(req.params.resumeId, req.user!.id);
    res.json({ data: versions });
  } catch (error) {
    next(error);
  }
});

// Compare versions (must be registered BEFORE /:resumeId/versions/:versionId to avoid shadowing)
router.get('/:resumeId/versions/compare', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const { version1, version2 } = req.query;

    if (typeof version1 !== 'string' || typeof version2 !== 'string' || !version1 || !version2) {
      throw new BadRequestError(
        'Both version1 and version2 query parameters are required',
        'VALIDATION_ERROR'
      );
    }

    const comparison = await versionService.compareVersions(
      req.params.resumeId,
      version1,
      version2,
      req.user!.id
    );
    res.json({ data: comparison });
  } catch (error) {
    next(error);
  }
});

// Get specific version
router.get('/:resumeId/versions/:versionId', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const version = await versionService.getVersionById(
      req.params.resumeId,
      req.params.versionId,
      req.user!.id
    );
    res.json({ data: version });
  } catch (error) {
    next(error);
  }
});

// Restore to specific version
router.post(
  '/:resumeId/versions/:versionId/restore',
  authenticate,
  async (req: AuthRequest, res, next) => {
    try {
      await versionService.restoreVersion(req.params.resumeId, req.params.versionId, req.user!.id);
      res.json({ message: 'Version restored successfully' });
    } catch (error) {
      next(error);
    }
  }
);

// Delete specific version
router.delete(
  '/:resumeId/versions/:versionId',
  authenticate,
  async (req: AuthRequest, res, next) => {
    try {
      await versionService.deleteVersion(req.params.resumeId, req.params.versionId, req.user!.id);
      res.json({ message: 'Version deleted successfully' });
    } catch (error) {
      next(error);
    }
  }
);

// Delete old versions (keep most recent N)
router.post(
  '/:resumeId/versions/cleanup',
  authenticate,
  validateRequest(cleanupVersionsSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const { keepCount = 10 } = req.body;
      const deletedCount = await versionService.deleteOldVersions(
        req.params.resumeId,
        req.user!.id,
        keepCount
      );
      res.json({
        message: `Deleted ${deletedCount} old versions`,
        deletedCount,
      });
    } catch (error) {
      next(error);
    }
  }
);

mountRouter(app, '/resumes', router);

export { app };
export const handler = serverless(app);
