import { AuthService } from '../../src/services/auth.service';
import { googleIdTokenSchema } from '../../src/validators/auth.validators';
import { createStatelessSupabaseClient } from '../../src/utils/supabase';
import { prisma } from '../../src/utils/prisma';
import { ForbiddenError, UnauthorizedError } from '../../src/utils/errors';
import { sanitizeForLog } from '../../src/middleware/error.middleware';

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
    user: {
      upsert: jest.fn(),
    },
    systemSetting: {
      findUnique: jest.fn(),
    },
  },
}));

const mockedCreateClient = createStatelessSupabaseClient as jest.Mock;
const mockedUserUpsert = prisma.user.upsert as jest.Mock;
const mockedSystemSettingFindUnique = prisma.systemSetting.findUnique as jest.Mock;

describe('Mobile Native Google ID Token Auth (POST /auth/oauth/id-token)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedSystemSettingFindUnique.mockResolvedValue(null);
  });

  it('validates idToken payload with googleIdTokenSchema', () => {
    const valid = googleIdTokenSchema.validate({
      idToken: 'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.valid-google-token',
      nonce: 'nonce-123',
    });
    expect(valid.error).toBeUndefined();

    const missing = googleIdTokenSchema.validate({});
    expect(missing.error).toBeDefined();

    const tooShort = googleIdTokenSchema.validate({ idToken: 'short' });
    expect(tooShort.error).toBeDefined();
  });

  it('exchanges Google ID token via Supabase, upserts Postgres user, and returns AuthResponse', async () => {
    const signInWithIdToken = jest.fn().mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-google-1',
          email: 'alex@example.com',
          email_confirmed_at: '2026-12-31T00:00:00Z',
          user_metadata: {
            full_name: 'Alex Rivera',
            avatar_url: 'https://example.com/avatar.png',
          },
        },
        session: {
          access_token: 'supa-access-1',
          refresh_token: 'supa-refresh-1',
          expires_in: 3600,
        },
      },
      error: null,
    });
    mockedCreateClient.mockReturnValueOnce({
      auth: { signInWithIdToken },
    });
    mockedUserUpsert.mockResolvedValueOnce({
      id: 'u-google-1',
      email: 'alex@example.com',
      role: 'user',
      fullName: 'Alex Rivera',
      avatarUrl: 'https://example.com/avatar.png',
      isActive: true,
    });

    const service = new AuthService();
    const result = await service.signInWithGoogleIdToken(
      'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.valid-google-token',
      'nonce-123'
    );

    expect(signInWithIdToken).toHaveBeenCalledWith({
      provider: 'google',
      token: 'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.valid-google-token',
      nonce: 'nonce-123',
    });
    expect(mockedUserUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'u-google-1' },
      })
    );
    expect(result.session?.access_token).toBe('supa-access-1');
    expect(result.user?.role).toBe('user');
    expect(result.user?.fullName).toBe('Alex Rivera');
    expect(result.user?.isEmailVerified).toBe(true);
  });

  it('rejects suspended user (isActive: false) with 403 ACCOUNT_SUSPENDED', async () => {
    const signInWithIdToken = jest.fn().mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-suspended',
          email: 'banned@example.com',
          email_confirmed_at: '2026-12-31T00:00:00Z',
          user_metadata: { full_name: 'Banned User' },
        },
        session: {
          access_token: 'supa-access-banned',
          refresh_token: 'supa-refresh-banned',
          expires_in: 3600,
        },
      },
      error: null,
    });
    mockedCreateClient.mockReturnValueOnce({
      auth: { signInWithIdToken },
    });
    mockedUserUpsert.mockResolvedValueOnce({
      id: 'u-suspended',
      email: 'banned@example.com',
      role: 'user',
      fullName: 'Banned User',
      avatarUrl: null,
      isActive: false,
    });

    const service = new AuthService();
    const rejection = service.signInWithGoogleIdToken(
      'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.valid-google-token'
    );
    await expect(rejection).rejects.toBeInstanceOf(ForbiddenError);
    await expect(rejection).rejects.toMatchObject({
      statusCode: 403,
      code: 'ACCOUNT_SUSPENDED',
    });
  });

  it('maps Supabase invalid token errors cleanly', async () => {
    const signInWithIdToken = jest.fn().mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { message: 'Invalid JWT', status: 401 },
    });
    mockedCreateClient.mockReturnValueOnce({
      auth: { signInWithIdToken },
    });

    const service = new AuthService();
    await expect(
      service.signInWithGoogleIdToken('eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.bad-token')
    ).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('rejects unconfirmed Google email with 401 EMAIL_NOT_CONFIRMED', async () => {
    const signInWithIdToken = jest.fn().mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-unconfirmed',
          email: 'unconfirmed@example.com',
          email_confirmed_at: null,
          user_metadata: { full_name: 'Unconfirmed' },
        },
        session: {
          access_token: 'supa-access-unconf',
          refresh_token: 'supa-refresh-unconf',
          expires_in: 3600,
        },
      },
      error: null,
    });
    mockedCreateClient.mockReturnValueOnce({
      auth: { signInWithIdToken },
    });

    const service = new AuthService();
    await expect(
      service.signInWithGoogleIdToken('eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.unconfirmed-token')
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'EMAIL_NOT_CONFIRMED',
    });
    expect(mockedUserUpsert).not.toHaveBeenCalled();
  });

  it('redacts idToken in error middleware log sanitizer', () => {
    const sanitized = sanitizeForLog({ idToken: 'secret-google-jwt', nonce: 'abc' });
    expect(sanitized).toEqual({ idToken: '[REDACTED]', nonce: 'abc' });
  });
});
