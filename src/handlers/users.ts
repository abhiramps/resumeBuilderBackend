import 'dotenv/config';
import serverless from 'serverless-http';
import express, { Router } from 'express';
import helmet from 'helmet';
import { UserService } from '../services/user.service';
import { authenticate, AuthRequest } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import { updateProfileSchema } from '../validators/auth.validators';
import { errorHandler } from '../middleware/error.middleware';
import { requestLogger } from '../middleware/request-logger.middleware';

const app = express();
const router = Router();
const userService = new UserService();

// Middleware
app.use(requestLogger);
app.use(helmet());
// CORS is handled by API Gateway - see serverless.yml
app.use(express.json());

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
router.put('/me/preferences', authenticate, async (req: AuthRequest, res, next) => {
    try {
        await userService.updatePreferences(req.user!.id, req.body);
        res.json({ message: 'Preferences updated successfully' });
    } catch (error) {
        next(error);
    }
});

// Mount routes - handle both /users/* and /* paths
app.use('/users', router);
app.use('/', router);

// Error handler
app.use(errorHandler);

export const handler = serverless(app);
