import { createStatelessSupabaseClient, supabaseAdmin } from '../utils/supabase';
import { prisma } from '../utils/prisma';
import { SignUpData, SignInData, AuthResponse } from '../types/auth.types';
import { config } from '../config';
import { AuthError, User } from '@supabase/supabase-js';
import { serializeBigInt } from '../utils/serialization';
import { evictToken } from '../middleware/auth.middleware';
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  UnauthorizedError,
} from '../utils/errors';

export function mapSupabaseAuthError(
  error: AuthError | Error,
  context?: 'verifyOtp'
): AppError {
  if (error instanceof AppError) {
    return error;
  }

  const authError = error as AuthError & { code?: string };
  const status = authError.status;
  const errorCode = authError.code?.toLowerCase();
  const msg = error.message || 'Authentication failed';
  const lower = msg.toLowerCase();

  if (lower.includes('invalid login credentials')) {
    return new UnauthorizedError('Incorrect email or password.', 'AUTH_INVALID_CREDENTIALS');
  }

  if (
    lower.includes('invalid refresh token') ||
    lower.includes('refresh token not found') ||
    lower.includes('jwt expired') ||
    lower.includes('invalid jwt')
  ) {
    return new UnauthorizedError(
      'Your session has expired. Please sign in again.',
      'AUTH_INVALID_CREDENTIALS'
    );
  }

  if (lower.includes('already registered') || lower.includes('already exists')) {
    return new ConflictError(
      'An account with this email already exists. Try signing in instead.',
      'AUTH_USER_EXISTS'
    );
  }

  if (lower.includes('email not confirmed')) {
    return new UnauthorizedError(
      'Please verify your email address before signing in.',
      'EMAIL_NOT_CONFIRMED'
    );
  }

  if (
    errorCode === 'otp_expired' ||
    (context === 'verifyOtp' && (lower.includes('otp_expired') || lower.includes('expired')))
  ) {
    return new BadRequestError(
      'This verification link has expired or was already used. Please request a new one.',
      'OTP_EXPIRED'
    );
  }

  if (context === 'verifyOtp' && lower.includes('token') && lower.includes('invalid')) {
    return new BadRequestError(
      'This verification link is invalid. Please request a new one.',
      'INVALID_VERIFICATION_TOKEN'
    );
  }

  if (status === 429 || lower.includes('rate limit')) {
    return new AppError(429, 'Too many requests. Please try again later.', 'RATE_LIMITED');
  }

  if (status && status >= 400 && status < 500) {
    if (status === 401) return new UnauthorizedError(msg, 'UNAUTHORIZED');
    if (status === 409) return new ConflictError(msg, 'CONFLICT');
    return new BadRequestError(msg, 'AUTH_ERROR');
  }

  return new AppError(500, 'Authentication service error', 'AUTH_SERVICE_ERROR');
}

export class AuthService {
  async signUp(data: SignUpData): Promise<AuthResponse> {
    // Respect CMS allow_signups setting (fail-open if setting row not seeded)
    try {
      const signupSetting = await prisma.systemSetting.findUnique({
        where: { key: 'allow_signups' },
        select: { value: true },
      });
      if (signupSetting && signupSetting.value === false) {
        throw new ForbiddenError('New user registrations are currently paused', 'SIGNUPS_DISABLED');
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
    }

    const { email, password, fullName } = data;
    const client = createStatelessSupabaseClient();

    // Ensure frontend URL doesn't have trailing slash
    const frontendUrl = config.frontend.url.replace(/\/$/, '');
    const redirectUrl = `${frontendUrl}/auth/confirm`;

    // Sign up with Supabase Auth
    const { data: authData, error } = await client.auth.signUp({
      email,
      password,
      options: {
        data: {
          full_name: fullName,
        },
        emailRedirectTo: redirectUrl,
      },
    });

    if (error) throw mapSupabaseAuthError(error);

    // When Confirm Email is enabled, Supabase returns a synthetic user with an
    // empty identities array for duplicate signups (anti-enumeration). Reject
    // before touching Prisma to avoid a unique-email P2002 crash.
    if (
      authData.user &&
      Array.isArray(authData.user.identities) &&
      authData.user.identities.length === 0
    ) {
      throw new ConflictError(
        'An account with this email already exists. Try signing in instead.',
        'AUTH_USER_EXISTS'
      );
    }

    // Create or update user profile in database using Prisma
    if (authData.user) {
      await prisma.user.upsert({
        where: { id: authData.user.id },
        update: {
          fullName: fullName,
        },
        create: {
          id: authData.user.id,
          email: authData.user.email!,
          fullName: fullName,
        },
      });
    }

    // Check if email verification is required
    // Session will be null if email verification is required
    const requiresEmailVerification =
      !authData.session && !!authData.user && !authData.user.email_confirmed_at;

    return {
      user: authData.user,
      session: authData.session,
      requiresEmailVerification,
    };
  }

  async signIn(data: SignInData): Promise<AuthResponse> {
    const { email, password } = data;
    const client = createStatelessSupabaseClient();

    const { data: authData, error } = await client.auth.signInWithPassword({
      email,
      password,
    });

    if (error) throw mapSupabaseAuthError(error);

    if (!authData.user.email_confirmed_at) {
      throw new UnauthorizedError(
        'Please verify your email address before signing in.',
        'EMAIL_NOT_CONFIRMED'
      );
    }

    // Upsert last login time in database (handles OAuth-created users cleanly)
    const dbUser = await prisma.user.upsert({
      where: { id: authData.user.id },
      update: { lastLoginAt: new Date() },
      create: {
        id: authData.user.id,
        email: authData.user.email!,
        fullName: authData.user.user_metadata?.full_name || authData.user.email!,
        avatarUrl: authData.user.user_metadata?.avatar_url,
        lastLoginAt: new Date(),
      },
    });

    if (dbUser && dbUser.isActive === false) {
      throw new ForbiddenError('Account has been suspended', 'ACCOUNT_SUSPENDED');
    }

    return {
      user: {
        ...authData.user,
        role: dbUser.role,
        fullName: dbUser.fullName ?? undefined,
        avatarUrl: dbUser.avatarUrl ?? undefined,
        isEmailVerified: Boolean(authData.user.email_confirmed_at),
      },
      session: authData.session,
    };
  }

  async signOut(accessToken: string): Promise<void> {
    // Evict from local Lambda verification cache immediately
    evictToken(accessToken);

    // Revoke the caller's specific session in Supabase Auth without mutating
    // any shared client state
    const { error } = await supabaseAdmin.auth.admin.signOut(accessToken, 'local');
    if (error) throw mapSupabaseAuthError(error);
  }

  async resetPassword(email: string): Promise<void> {
    const client = createStatelessSupabaseClient();
    const frontendUrl = config.frontend.url.replace(/\/$/, '');
    const { error } = await client.auth.resetPasswordForEmail(email, {
      redirectTo: `${frontendUrl}/reset-password`,
    });

    if (error) throw mapSupabaseAuthError(error);
  }

  async verifyEmail(
    token: string,
    type: 'email' | 'signup' | 'email_change' = 'email'
  ): Promise<void> {
    const client = createStatelessSupabaseClient();
    const { error } = await client.auth.verifyOtp({
      token_hash: token,
      type,
    });

    if (error) throw mapSupabaseAuthError(error, 'verifyOtp');
  }

  async resendVerificationEmail(email: string): Promise<void> {
    const client = createStatelessSupabaseClient();
    const frontendUrl = config.frontend.url.replace(/\/$/, '');
    const { error } = await client.auth.resend({
      type: 'signup',
      email,
      options: {
        emailRedirectTo: `${frontendUrl}/auth/confirm`,
      },
    });

    if (error) throw mapSupabaseAuthError(error);
  }

  async signInWithOAuth(provider: 'google' | 'github'): Promise<{ url: string }> {
    const client = createStatelessSupabaseClient();
    const frontendUrl = config.frontend.url.replace(/\/$/, '');
    const { data, error } = await client.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${frontendUrl}/auth/callback`,
      },
    });

    if (error) throw mapSupabaseAuthError(error);

    return { url: data.url };
  }

  async signInWithGoogleIdToken(idToken: string, nonce?: string): Promise<AuthResponse> {
    const client = createStatelessSupabaseClient();
    const { data, error } = await client.auth.signInWithIdToken({
      provider: 'google',
      token: idToken,
      ...(nonce ? { nonce } : {}),
    });

    if (error) throw mapSupabaseAuthError(error);

    if (!data.user || !data.session) {
      throw new UnauthorizedError('Failed to verify Google sign-in token.', 'AUTH_INVALID_CREDENTIALS');
    }

    if (!data.user.email_confirmed_at) {
      throw new UnauthorizedError(
        'Please verify your email address before signing in.',
        'EMAIL_NOT_CONFIRMED'
      );
    }

    const dbUser = await prisma.user.upsert({
      where: { id: data.user.id },
      update: {
        lastLoginAt: new Date(),
        ...(data.user.user_metadata?.avatar_url
          ? { avatarUrl: data.user.user_metadata.avatar_url }
          : {}),
      },
      create: {
        id: data.user.id,
        email: data.user.email!,
        fullName: data.user.user_metadata?.full_name || data.user.email!,
        avatarUrl: data.user.user_metadata?.avatar_url,
        lastLoginAt: new Date(),
      },
    });

    if (dbUser && dbUser.isActive === false) {
      await Promise.resolve(supabaseAdmin.auth.admin.signOut(data.session.access_token, 'local')).catch(
        () => undefined
      );
      throw new ForbiddenError('Account has been suspended', 'ACCOUNT_SUSPENDED');
    }

    return {
      user: {
        ...data.user,
        role: dbUser.role,
        fullName: dbUser.fullName ?? undefined,
        avatarUrl: dbUser.avatarUrl ?? undefined,
        isEmailVerified: Boolean(data.user.email_confirmed_at),
      },
      session: data.session,
    };
  }

  async handleOAuthCallback(code: string): Promise<AuthResponse> {
    const client = createStatelessSupabaseClient();
    const { data, error } = await client.auth.exchangeCodeForSession(code);

    if (error) throw mapSupabaseAuthError(error);

    // Create or update user profile using Prisma
    // OAuth users might not have gone through our signup flow, so we use upsert
    let dbUser: {
      role: string;
      fullName: string | null;
      avatarUrl: string | null;
      isActive?: boolean;
    } | null = null;
    if (data.user) {
      dbUser = await prisma.user.upsert({
        where: { id: data.user.id },
        update: {
          lastLoginAt: new Date(),
          avatarUrl: data.user.user_metadata.avatar_url,
        },
        create: {
          id: data.user.id,
          email: data.user.email!,
          fullName: data.user.user_metadata.full_name || data.user.email!,
          avatarUrl: data.user.user_metadata.avatar_url,
          lastLoginAt: new Date(),
        },
      });

      if (dbUser && dbUser.isActive === false) {
        throw new ForbiddenError('Account has been suspended', 'ACCOUNT_SUSPENDED');
      }
    }

    return {
      user:
        data.user && dbUser
          ? {
              ...data.user,
              role: dbUser.role,
              fullName: dbUser.fullName ?? undefined,
              avatarUrl: dbUser.avatarUrl ?? undefined,
              isEmailVerified: Boolean(data.user.email_confirmed_at),
            }
          : data.user,
      session: data.session,
    };
  }

  async refreshSession(refreshToken: string): Promise<AuthResponse> {
    const client = createStatelessSupabaseClient();
    const { data, error } = await client.auth.refreshSession({
      refresh_token: refreshToken,
    });

    if (error) throw mapSupabaseAuthError(error);

    if (data.user && !data.user.email_confirmed_at) {
      throw new UnauthorizedError(
        'Please verify your email address before signing in.',
        'EMAIL_NOT_CONFIRMED'
      );
    }

    if (data.user?.id) {
      const dbUser = await prisma.user.findUnique({
        where: { id: data.user.id },
        select: { isActive: true },
      });
      if (dbUser && dbUser.isActive === false) {
        throw new ForbiddenError('Account has been suspended', 'ACCOUNT_SUSPENDED');
      }
    }

    return {
      user: data.user,
      session: data.session,
    };
  }

  async getSessions(_userId: string): Promise<never[]> {
    // Note: Session listing is not directly available in Supabase Auth API
    return [];
  }

  async revokeSession(_sessionId: string): Promise<void> {
    throw new AppError(
      501,
      'Individual session revocation is not supported; use sign out instead.',
      'NOT_IMPLEMENTED'
    );
  }

  async ensureUserExists(authUser: User) {
    // Upsert user in database using data from Supabase Auth
    const user = await prisma.user.upsert({
      where: { id: authUser.id },
      update: {
        lastLoginAt: new Date(),
        avatarUrl: authUser.user_metadata?.avatar_url,
      },
      create: {
        id: authUser.id,
        email: authUser.email!,
        fullName: authUser.user_metadata?.full_name || authUser.email!,
        avatarUrl: authUser.user_metadata?.avatar_url,
        lastLoginAt: new Date(),
      },
    });

    if (user && user.isActive === false) {
      throw new ForbiddenError('Account has been suspended', 'ACCOUNT_SUSPENDED');
    }

    // Convert BigInt fields to strings for JSON serialization and preserve
    // Supabase email confirmation status across page reloads.
    return {
      ...serializeBigInt(user),
      email_confirmed_at: authUser.email_confirmed_at ?? null,
      isEmailVerified: Boolean(authUser.email_confirmed_at),
    };
  }
}
