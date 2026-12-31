import { Request, Response, NextFunction } from 'express';
import { UserRole } from '@prisma/client';
import { supabase } from '../utils/supabase';
import { prisma } from '../utils/prisma';
import { ForbiddenError, UnauthorizedError } from '../utils/errors';
import { User } from '@supabase/supabase-js';

export interface AuthRequest extends Request {
  user?: {
    id: string;
    email: string;
    role?: UserRole;
  };
  supabaseUser?: User;
  accessToken?: string;
}

// Token verification cache. Each Supabase getUser call is a network round-trip
// (~50-200ms); caching results keyed by token avoids re-validating the same JWT
// on every request to a warm Lambda container. Keep TTL short (60s) and evict
// explicitly on sign-out / account deletion to limit revocation lag.
const TOKEN_CACHE_MAX = 500;
const TOKEN_CACHE_TTL_MS = 60 * 1000;
const tokenCache = new Map<string, { user: User; expiresAt: number }>();

const ROLE_CACHE_MAX = 500;
const ROLE_CACHE_TTL_MS = 30 * 1000;
const roleCache = new Map<string, { role: UserRole; isActive: boolean; expiresAt: number }>();

export function evictToken(token?: string | null): void {
  if (token) {
    tokenCache.delete(token);
  }
}

export function evictRoleCache(userId?: string | null): void {
  if (userId) {
    roleCache.delete(userId);
  } else {
    roleCache.clear();
  }
}

export function extractBearerToken(authHeader?: string): string | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

function decodeJwtExpMs(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

async function verifyToken(token: string): Promise<User | null> {
  const now = Date.now();
  const cached = tokenCache.get(token);
  if (cached && cached.expiresAt > now) {
    return cached.user;
  }
  if (cached) {
    tokenCache.delete(token);
  }

  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) {
    return null;
  }

  const jwtExp = decodeJwtExpMs(token);
  const expiresAt = jwtExp ? Math.min(now + TOKEN_CACHE_TTL_MS, jwtExp) : now + TOKEN_CACHE_TTL_MS;

  if (tokenCache.size >= TOKEN_CACHE_MAX) {
    // Simple FIFO eviction; insertion order is preserved by Map.
    const firstKey = tokenCache.keys().next().value;
    if (firstKey) tokenCache.delete(firstKey);
  }
  tokenCache.set(token, { user: data.user, expiresAt });
  return data.user;
}

export const authenticateAllowUnverified = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction
) => {
  try {
    const token = extractBearerToken(req.headers.authorization);

    if (!token) {
      throw new UnauthorizedError('Authentication is required to continue.', 'AUTH_REQUIRED');
    }

    const user = await verifyToken(token);

    if (!user) {
      throw new UnauthorizedError(
        'Your session has expired. Please sign in again.',
        'TOKEN_EXPIRED'
      );
    }

    req.user = {
      id: user.id,
      email: user.email!,
    };
    req.supabaseUser = user;
    req.accessToken = token;

    next();
  } catch (error) {
    next(error);
  }
};

export const authenticate = async (req: AuthRequest, _res: Response, next: NextFunction) => {
  try {
    const token = extractBearerToken(req.headers.authorization);

    if (!token) {
      throw new UnauthorizedError('Authentication is required to continue.', 'AUTH_REQUIRED');
    }

    const user = await verifyToken(token);

    if (!user) {
      throw new UnauthorizedError(
        'Your session has expired. Please sign in again.',
        'TOKEN_EXPIRED'
      );
    }

    if (!user.email_confirmed_at) {
      throw new ForbiddenError(
        'Please verify your email address before using the app.',
        'EMAIL_NOT_CONFIRMED'
      );
    }

    req.user = {
      id: user.id,
      email: user.email!,
    };
    req.supabaseUser = user;
    req.accessToken = token;

    next();
  } catch (error) {
    next(error);
  }
};

export const optionalAuth = async (req: AuthRequest, _res: Response, next: NextFunction) => {
  try {
    const token = extractBearerToken(req.headers.authorization);

    if (token) {
      const user = await verifyToken(token);

      if (user && user.email_confirmed_at) {
        req.user = {
          id: user.id,
          email: user.email!,
        };
        req.supabaseUser = user;
        req.accessToken = token;
      }
    }

    next();
  } catch {
    next();
  }
};

async function getUserRoleAndStatus(
  userId: string
): Promise<{ role: UserRole; isActive: boolean } | null> {
  const now = Date.now();
  const cached = roleCache.get(userId);
  if (cached && cached.expiresAt > now) {
    return { role: cached.role, isActive: cached.isActive };
  }
  if (cached) {
    roleCache.delete(userId);
  }

  const dbUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, isActive: true },
  });

  if (!dbUser) {
    return null;
  }

  if (roleCache.size >= ROLE_CACHE_MAX) {
    const firstKey = roleCache.keys().next().value;
    if (firstKey) roleCache.delete(firstKey);
  }
  roleCache.set(userId, {
    role: dbUser.role,
    isActive: dbUser.isActive,
    expiresAt: now + ROLE_CACHE_TTL_MS,
  });

  return dbUser;
}

export const requireAdmin = async (req: AuthRequest, _res: Response, next: NextFunction) => {
  try {
    if (!req.user?.id) {
      throw new UnauthorizedError('Authentication required', 'AUTH_REQUIRED');
    }

    const record = await getUserRoleAndStatus(req.user.id);
    if (!record || !record.isActive) {
      throw new ForbiddenError('Account is inactive or suspended', 'ACCOUNT_SUSPENDED');
    }

    if (record.role !== 'admin' && record.role !== 'super_admin') {
      throw new ForbiddenError('Admin privileges required', 'ADMIN_REQUIRED');
    }

    req.user.role = record.role;
    next();
  } catch (error) {
    next(error);
  }
};

export const requireSuperAdmin = async (req: AuthRequest, _res: Response, next: NextFunction) => {
  try {
    if (!req.user?.id) {
      throw new UnauthorizedError('Authentication required', 'AUTH_REQUIRED');
    }

    const record = await getUserRoleAndStatus(req.user.id);
    if (!record || !record.isActive) {
      throw new ForbiddenError('Account is inactive or suspended', 'ACCOUNT_SUSPENDED');
    }

    if (record.role !== 'super_admin') {
      throw new ForbiddenError('Super admin privileges required', 'SUPER_ADMIN_REQUIRED');
    }

    req.user.role = record.role;
    next();
  } catch (error) {
    next(error);
  }
};
