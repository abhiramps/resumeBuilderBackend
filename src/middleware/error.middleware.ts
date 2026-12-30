import { Request, Response, NextFunction } from 'express';
import { AppError } from '../utils/errors';
import logger from '../utils/logger';
import { config } from '../config';

const SENSITIVE_KEYS = new Set([
  'password',
  'newpassword',
  'confirmpassword',
  'currentpassword',
  'token',
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'authorization',
  'secret',
  'code',
]);

export function sanitizeForLog(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || depth > 5) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForLog(item, depth + 1));
  }
  if (typeof value === 'object') {
    const sanitized: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(key.toLowerCase())) {
        sanitized[key] = '[REDACTED]';
      } else {
        sanitized[key] = sanitizeForLog(val, depth + 1);
      }
    }
    return sanitized;
  }
  return value;
}

const isProductionEnv = () => config.env === 'production' || config.env === 'prod';

export const errorHandler = (err: Error, req: Request, res: Response, _next: NextFunction) => {
  // Log error with sanitized context (never log plaintext passwords or tokens)
  const errorContext = {
    method: req.method,
    path: req.path,
    query: sanitizeForLog(req.query),
    body: sanitizeForLog(req.body),
    ip: req.ip,
    userAgent: req.get('user-agent'),
  };

  if (err instanceof AppError) {
    // Log application errors at appropriate level
    if (err.statusCode >= 500) {
      logger.error('Application error', { error: err.message, code: err.code, ...errorContext });
    } else {
      logger.warn('Client error', { error: err.message, code: err.code, ...errorContext });
    }

    return res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code || 'ERROR',
        message: err.message,
      },
    });
  }

  // Log unexpected errors (supports non-Error objects thrown by third-party SDKs like Razorpay)
  const rawErr = err as unknown as {
    message?: string;
    stack?: string;
    error?: { description?: string; message?: string };
  };
  const fallbackMessage =
    rawErr?.message ||
    rawErr?.error?.description ||
    rawErr?.error?.message ||
    'An unexpected error occurred';

  logger.error('Unexpected error', {
    error: fallbackMessage,
    stack: rawErr?.stack,
    rawError: rawErr instanceof Error ? undefined : sanitizeForLog(rawErr),
    ...errorContext,
  });

  return res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: isProductionEnv() ? 'An unexpected error occurred' : fallbackMessage,
    },
  });
};
