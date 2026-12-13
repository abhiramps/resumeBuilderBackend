import 'dotenv/config';
import serverless from 'serverless-http';
import { Router } from 'express';
import { UserService } from '../services/user.service';
import { authenticate, AuthRequest } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import { updateProfileSchema, updatePreferencesSchema } from '../validators/user.validators';
import { createApp, mountRouter } from '../utils/create-app';

const app = createApp();
const router = Router();
const userService = new UserService();

// Get current user profile
router.get('/me', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const profile = await userService.getProfile(req.user!.id);
    res.json(profile);
  } catch (error) {
    next(error);
  }
});

// Update profile (strictly allowlisted fields via updateProfileSchema)
router.put(
  '/me',
  authenticate,
  validateRequest(updateProfileSchema),
  async (req: AuthRequest, res, next) => {
    try {
      const profile = await userService.updateProfile(req.user!.id, req.body);
      res.json(profile);
    } catch (error) {
      next(error);
    }
  }
);

// Delete account
router.delete('/me', authenticate, async (req: AuthRequest, res, next) => {
  try {
    await userService.deleteAccount(req.user!.id, req.accessToken);
    res.json({ message: 'Account deleted successfully' });
  } catch (error) {
    next(error);
  }
});

// Update preferences
router.put(
  '/me/preferences',
  authenticate,
  validateRequest(updatePreferencesSchema),
  async (req: AuthRequest, res, next) => {
    try {
      await userService.updatePreferences(req.user!.id, req.body);
      res.json({ message: 'Preferences updated successfully' });
    } catch (error) {
      next(error);
    }
  }
);

mountRouter(app, '/users', router);

export { app };
export const handler = serverless(app);
