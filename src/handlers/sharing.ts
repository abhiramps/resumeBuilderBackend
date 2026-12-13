import 'dotenv/config';
import serverless from 'serverless-http';
import { Router } from 'express';
import { ResumeService } from '../services/resume.service';
import { authenticate, AuthRequest, optionalAuth } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import { updateShareSettingsSchema } from '../validators/sharing.validators';
import { createApp, mountRouter } from '../utils/create-app';

const app = createApp();
const router = Router();
const resumeService = new ResumeService();

// Share resume (make public)
router.post('/:id/share', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const result = await resumeService.share(req.params.id, req.user!.id);
    res.json({ data: result });
  } catch (error) {
    next(error);
  }
});

// Unshare resume (make private)
router.delete('/:id/share', authenticate, async (req: AuthRequest, res, next) => {
  try {
    await resumeService.unshare(req.params.id, req.user!.id);
    res.json({ message: 'Resume is now private' });
  } catch (error) {
    next(error);
  }
});

// Update share settings
router.patch(
  '/:id/share',
  authenticate,
  validateRequest(updateShareSettingsSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const resume = await resumeService.updateShareSettings(
        req.params.id,
        req.user!.id,
        req.body.isPublic
      );
      res.json({ data: resume });
    } catch (error) {
      next(error);
    }
  }
);

// Get resume analytics
router.get('/:id/analytics', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const analytics = await resumeService.getAnalytics(req.params.id, req.user!.id);
    res.json({ data: analytics });
  } catch (error) {
    next(error);
  }
});

// Get public resume (no auth required)
router.get('/public/:slug', optionalAuth, async (req: AuthRequest, res, next) => {
  try {
    const resume = await resumeService.getPublicResume(req.params.slug);
    res.json({ data: resume });
  } catch (error) {
    next(error);
  }
});

mountRouter(app, '/resumes', router);

export { app };
export const handler = serverless(app);
