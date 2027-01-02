import 'dotenv/config';
import serverless from 'serverless-http';
import { Router } from 'express';
import { AuthService } from '../services/auth.service';
import { validateRequest } from '../middleware/validation.middleware';
import {
  signUpSchema,
  signInSchema,
  resetPasswordSchema,
  refreshTokenSchema,
  verifyEmailSchema,
  resendVerificationSchema,
  googleIdTokenSchema,
} from '../validators/auth.validators';
import {
  authenticate,
  authenticateAllowUnverified,
  AuthRequest,
} from '../middleware/auth.middleware';
import { createApp, mountRouter } from '../utils/create-app';
import { BadRequestError } from '../utils/errors';

const ALLOWED_OAUTH_PROVIDERS = new Set(['google', 'github']);

const app = createApp();
const router = Router();
const authService = new AuthService();

// Sign up
router.post('/signup', validateRequest(signUpSchema), async (req, res, next) => {
  try {
    const result = await authService.signUp(req.body);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

// Sign in
router.post('/signin', validateRequest(signInSchema), async (req, res, next) => {
  try {
    const result = await authService.signIn(req.body);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

// Sign out (allow unconfirmed tokens to sign out cleanly)
router.post('/signout', authenticateAllowUnverified, async (req: AuthRequest, res, next) => {
  try {
    await authService.signOut(req.accessToken!);
    res.json({ message: 'Signed out successfully' });
  } catch (error) {
    next(error);
  }
});

// Reset password
router.post('/reset-password', validateRequest(resetPasswordSchema), async (req, res, next) => {
  try {
    await authService.resetPassword(req.body.email);
    res.json({ message: 'Password reset email sent' });
  } catch (error) {
    next(error);
  }
});

// Verify email
router.post('/verify', validateRequest(verifyEmailSchema), async (req, res, next) => {
  try {
    await authService.verifyEmail(req.body.token, req.body.type);
    res.json({ message: 'Email verified successfully' });
  } catch (error) {
    next(error);
  }
});

// Resend verification email
router.post(
  '/verification/resend',
  validateRequest(resendVerificationSchema),
  async (req, res, next) => {
    try {
      await authService.resendVerificationEmail(req.body.email);
      res.json({ message: 'Verification email sent' });
    } catch (error) {
      next(error);
    }
  }
);

// Native mobile Google Sign-In via Credential Manager ID token (registered before /oauth/:provider)
router.post(
  '/oauth/id-token',
  validateRequest(googleIdTokenSchema),
  async (req, res, next) => {
    try {
      const result = await authService.signInWithGoogleIdToken(req.body.idToken, req.body.nonce);
      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

// OAuth callback (must be registered BEFORE /oauth/:provider to avoid route shadowing)
router.get('/oauth/callback', async (req, res, next) => {
  try {
    const { code } = req.query;
    if (typeof code !== 'string' || !code.trim()) {
      throw new BadRequestError('Missing OAuth authorization code', 'VALIDATION_ERROR');
    }
    const result = await authService.handleOAuthCallback(code);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

// OAuth sign in
router.get('/oauth/:provider', async (req, res, next) => {
  try {
    const { provider } = req.params;
    if (!ALLOWED_OAUTH_PROVIDERS.has(provider)) {
      throw new BadRequestError('Unsupported OAuth provider', 'INVALID_OAUTH_PROVIDER');
    }
    const result = await authService.signInWithOAuth(provider as 'google' | 'github');
    res.json(result);
  } catch (error) {
    next(error);
  }
});

// Get current session
router.get('/session', authenticate, async (req: AuthRequest, res, next) => {
  try {
    // Ensure user exists in database (important for OAuth users)
    const user = await authService.ensureUserExists(req.supabaseUser!);
    res.json({ user });
  } catch (error) {
    next(error);
  }
});

// Refresh token
router.post('/refresh', validateRequest(refreshTokenSchema), async (req, res, next) => {
  try {
    const { refresh_token } = req.body;
    const result = await authService.refreshSession(refresh_token);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

// Get sessions
router.get('/sessions', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const sessions = await authService.getSessions(req.user!.id);
    res.json(sessions);
  } catch (error) {
    next(error);
  }
});

// Revoke session
router.delete('/sessions/:id', authenticate, async (req, res, next) => {
  try {
    await authService.revokeSession(req.params.id);
    res.json({ message: 'Session revoked successfully' });
  } catch (error) {
    next(error);
  }
});

mountRouter(app, '/auth', router);

export { app };
export const handler = serverless(app);
