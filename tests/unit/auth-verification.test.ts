import { Response } from 'express';
import { User } from '@supabase/supabase-js';
import {
  AuthRequest,
  authenticate,
  authenticateAllowUnverified,
  evictToken,
  optionalAuth,
} from '../../src/middleware/auth.middleware';
import { AuthService, mapSupabaseAuthError } from '../../src/services/auth.service';
import { verifyEmailSchema } from '../../src/validators/auth.validators';
import { createStatelessSupabaseClient, supabase } from '../../src/utils/supabase';
import { prisma } from '../../src/utils/prisma';
import { ConflictError, ForbiddenError, UnauthorizedError } from '../../src/utils/errors';

jest.mock('../../src/utils/supabase', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(),
    },
  },
  supabaseAdmin: {
    auth: {
      admin: {
        signOut: jest.fn(),
      },
    },
  },
  createStatelessSupabaseClient: jest.fn(),
}));

jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    systemSetting: {
      findUnique: jest.fn(),
    },
    user: {
      upsert: jest.fn(),
      findUnique: jest.fn(),
    },
  },
}));

const mockedGetUser = supabase.auth.getUser as jest.Mock;
const mockedCreateClient = createStatelessSupabaseClient as jest.Mock;
const mockedUserUpsert = prisma.user.upsert as jest.Mock;
const mockedUserFindUnique = prisma.user.findUnique as jest.Mock;
const mockedSystemSettingFindUnique = prisma.systemSetting.findUnique as jest.Mock;

describe('Auth Middleware Email Confirmation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const runMiddleware = (
    mw: typeof authenticate,
    req: Partial<AuthRequest>
  ): Promise<unknown> =>
    new Promise((resolve) => {
      mw(req as AuthRequest, {} as Response, (err?: unknown) => resolve(err));
    });

  it('rejects unconfirmed users with 403 EMAIL_NOT_CONFIRMED in authenticate', async () => {
    const token = 'unverified-token-1';
    evictToken(token);
    mockedGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-unverified',
          email: 'unverified@example.com',
          email_confirmed_at: null,
        },
      },
      error: null,
    });

    const req: Partial<AuthRequest> = {
      headers: { authorization: `Bearer ${token}` },
    };

    const err = await runMiddleware(authenticate, req);
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as ForbiddenError).statusCode).toBe(403);
    expect((err as ForbiddenError).code).toBe('EMAIL_NOT_CONFIRMED');
  });

  it('allows confirmed users in authenticate and populates req.user and req.supabaseUser', async () => {
    const token = 'verified-token-1';
    evictToken(token);
    mockedGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-verified',
          email: 'verified@example.com',
          email_confirmed_at: '2026-01-01T00:00:00Z',
        },
      },
      error: null,
    });

    const req: Partial<AuthRequest> = {
      headers: { authorization: `Bearer ${token}` },
    };

    const err = await runMiddleware(authenticate, req);
    expect(err).toBeUndefined();
    expect(req.user).toEqual({ id: 'u-verified', email: 'verified@example.com' });
    expect(req.supabaseUser?.email_confirmed_at).toBe('2026-01-01T00:00:00Z');
  });

  it('allows unconfirmed users in authenticateAllowUnverified for signout', async () => {
    const token = 'unverified-signout-token';
    evictToken(token);
    mockedGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-unverified',
          email: 'unverified@example.com',
          email_confirmed_at: null,
        },
      },
      error: null,
    });

    const req: Partial<AuthRequest> = {
      headers: { authorization: `Bearer ${token}` },
    };

    const err = await runMiddleware(authenticateAllowUnverified, req);
    expect(err).toBeUndefined();
    expect(req.user).toEqual({ id: 'u-unverified', email: 'unverified@example.com' });
    expect(req.accessToken).toBe(token);
  });

  it('ignores unconfirmed users in optionalAuth', async () => {
    const token = 'unverified-optional-token';
    evictToken(token);
    mockedGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-unverified',
          email: 'unverified@example.com',
          email_confirmed_at: null,
        },
      },
      error: null,
    });

    const req: Partial<AuthRequest> = {
      headers: { authorization: `Bearer ${token}` },
    };

    const err = await runMiddleware(optionalAuth, req);
    expect(err).toBeUndefined();
    expect(req.user).toBeUndefined();
    expect(req.supabaseUser).toBeUndefined();
  });
});

describe('AuthService Email Verification & Validators', () => {
  const authService = new AuthService();

  beforeEach(() => {
    jest.clearAllMocks();
    mockedSystemSettingFindUnique.mockResolvedValue({ value: true });
  });

  it('throws 409 AUTH_USER_EXISTS without calling Prisma upsert on Supabase duplicate-signup empty identities', async () => {
    mockedCreateClient.mockReturnValueOnce({
      auth: {
        signUp: jest.fn().mockResolvedValueOnce({
          data: {
            user: {
              id: 'fake-anti-enum-id',
              email: 'dup@example.com',
              identities: [],
            },
            session: null,
          },
          error: null,
        }),
      },
    });

    await expect(
      authService.signUp({
        email: 'dup@example.com',
        password: 'Password123!',
        fullName: 'Duplicate User',
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTH_USER_EXISTS',
    });

    expect(mockedUserUpsert).not.toHaveBeenCalled();
  });

  it('rejects unconfirmed user in signIn with 401 EMAIL_NOT_CONFIRMED', async () => {
    mockedCreateClient.mockReturnValueOnce({
      auth: {
        signInWithPassword: jest.fn().mockResolvedValueOnce({
          data: {
            user: {
              id: 'u1',
              email: 'unverified@example.com',
              email_confirmed_at: null,
            },
            session: { access_token: 'tok', refresh_token: 'ref' },
          },
          error: null,
        }),
      },
    });

    await expect(
      authService.signIn({ email: 'unverified@example.com', password: 'Password123!' })
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'EMAIL_NOT_CONFIRMED',
    });
    expect(mockedUserUpsert).not.toHaveBeenCalled();
  });

  it('rejects unconfirmed user in refreshSession with 401 EMAIL_NOT_CONFIRMED', async () => {
    mockedCreateClient.mockReturnValueOnce({
      auth: {
        refreshSession: jest.fn().mockResolvedValueOnce({
          data: {
            user: {
              id: 'u1',
              email: 'unverified@example.com',
              email_confirmed_at: null,
            },
            session: { access_token: 'tok', refresh_token: 'ref' },
          },
          error: null,
        }),
      },
    });

    await expect(authService.refreshSession('refresh-tok')).rejects.toMatchObject({
      statusCode: 401,
      code: 'EMAIL_NOT_CONFIRMED',
    });
    expect(mockedUserFindUnique).not.toHaveBeenCalled();
  });

  it('includes email_confirmed_at and isEmailVerified in ensureUserExists', async () => {
    mockedUserUpsert.mockResolvedValueOnce({
      id: 'u2',
      email: 'verified@example.com',
      fullName: 'Verified User',
      role: 'user',
      isActive: true,
      storageUsedBytes: BigInt(0),
    });

    const confirmedAt = '2026-01-01T12:00:00Z';
    const result = await authService.ensureUserExists({
      id: 'u2',
      email: 'verified@example.com',
      email_confirmed_at: confirmedAt,
      user_metadata: { full_name: 'Verified User' },
    } as unknown as User);

    expect(result).toMatchObject({
      id: 'u2',
      email_confirmed_at: confirmedAt,
      isEmailVerified: true,
    });
  });

  it('passes explicit type to verifyOtp and defaults type to email', async () => {
    const verifyOtp = jest.fn().mockResolvedValue({ error: null });
    mockedCreateClient.mockReturnValue({ auth: { verifyOtp } });

    await authService.verifyEmail('hash-signup', 'signup');
    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: 'hash-signup', type: 'signup' });

    await authService.verifyEmail('hash-default');
    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: 'hash-default', type: 'email' });
  });

  it('maps OTP expired and invalid verification token errors only in verifyOtp context while keeping other expired errors separate', async () => {
    const otpExpired = mapSupabaseAuthError(
      Object.assign(new Error('Email link is invalid or has expired'), { status: 403 }),
      'verifyOtp'
    );
    expect(otpExpired.statusCode).toBe(400);
    expect(otpExpired.code).toBe('OTP_EXPIRED');

    const invalidTok = mapSupabaseAuthError(
      Object.assign(new Error('Token hash is invalid'), { status: 400 }),
      'verifyOtp'
    );
    expect(invalidTok.statusCode).toBe(400);
    expect(invalidTok.code).toBe('INVALID_VERIFICATION_TOKEN');

    // Non-OTP flows (e.g., OAuth callback code expiry or generic invalid token) must NOT be misclassified as OTP_EXPIRED
    const oauthCodeExpired = mapSupabaseAuthError(
      Object.assign(new Error('Authorization code has expired'), { status: 400 })
    );
    expect(oauthCodeExpired.code).not.toBe('OTP_EXPIRED');
    expect(oauthCodeExpired.code).toBe('AUTH_ERROR');

    const genericInvalidToken = mapSupabaseAuthError(
      Object.assign(new Error('Invalid token supplied to signout'), { status: 401 })
    );
    expect(genericInvalidToken.code).not.toBe('INVALID_VERIFICATION_TOKEN');
    expect(genericInvalidToken.statusCode).toBe(401);

    const jwtExpired = mapSupabaseAuthError(new Error('JWT expired'));
    expect(jwtExpired).toBeInstanceOf(UnauthorizedError);
    expect(jwtExpired.statusCode).toBe(401);
    expect(jwtExpired.code).toBe('AUTH_INVALID_CREDENTIALS');

    // End-to-end through AuthService.verifyEmail
    const verifyOtp = jest.fn().mockResolvedValueOnce({
      error: Object.assign(new Error('Email link is invalid or has expired'), { status: 403 }),
    });
    mockedCreateClient.mockReturnValueOnce({ auth: { verifyOtp } });
    await expect(authService.verifyEmail('expired-hash', 'email')).rejects.toMatchObject({
      statusCode: 400,
      code: 'OTP_EXPIRED',
    });
  });

  it('validates verifyEmailSchema with default type and allowed enum values', () => {
    const defaultRes = verifyEmailSchema.validate({ token: 'abc' });
    expect(defaultRes.error).toBeUndefined();
    expect(defaultRes.value).toEqual({ token: 'abc', type: 'email' });

    const emailChangeRes = verifyEmailSchema.validate({ token: 'abc', type: 'email_change' });
    expect(emailChangeRes.error).toBeUndefined();

    const invalidRes = verifyEmailSchema.validate({ token: 'abc', type: 'recovery' });
    expect(invalidRes.error).toBeDefined();
  });

  it('returns ConflictError instance on duplicate signup', async () => {
    mockedCreateClient.mockReturnValueOnce({
      auth: {
        signUp: jest.fn().mockResolvedValueOnce({
          data: { user: { id: 'x', email: 'a@b.com', identities: [] }, session: null },
          error: null,
        }),
      },
    });
    await expect(
      authService.signUp({ email: 'a@b.com', password: 'Password123!', fullName: 'A B' })
    ).rejects.toBeInstanceOf(ConflictError);
  });
});
