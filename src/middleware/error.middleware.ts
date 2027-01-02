import { Request, Response, NextFunction } from 'express';
import { Prisma } from '@prisma/client';
import { AppError } from '../utils/errors';
import logger from '../utils/logger';
import { config } from '../config';

const SENSITIVE_KEYS = new Set([
  'password',
  'newpassword',
  'confirmpassword',
  'currentpassword',
  'token',
  'idtoken',
  'id_token',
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

/**
 * Normalize common framework, body-parser, and ORM errors into structured AppErrors
 * so clients never receive unactionable 500 responses or raw database internals.
 */
function normalizeKnownError(err: unknown): AppError | null {
  if (err instanceof AppError) {
    return err;
  }

  if (err && typeof err === 'object') {
    const maybeBodyParser = err as { type?: string; status?: number; statusCode?: number };
    const status = maybeBodyParser.status ?? maybeBodyParser.statusCode;

    if (maybeBodyParser.type === 'entity.too.large' || status === 413) {
      return new AppError(
        413,
        'The uploaded file or request is too large. Please reduce the size and try again.',
        'PAYLOAD_TOO_LARGE'
      );
    }

    if (
      maybeBodyParser.type === 'entity.parse.failed' ||
      (err instanceof SyntaxError && status === 400)
    ) {
      return new AppError(400, 'Invalid JSON in request body.', 'INVALID_JSON');
    }
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    switch (err.code) {
      case 'P2002':
        return new AppError(
          409,
          'A record with these details already exists.',
          'RESOURCE_CONFLICT'
        );
      case 'P2025':
        return new AppError(404, 'The requested item could not be found.', 'RESOURCE_NOT_FOUND');
      case 'P2023':
        return new AppError(400, 'Invalid identifier format.', 'INVALID_ID');
      case 'P2003':
        return new AppError(
          400,
          'This operation references an item that does not exist.',
          'INVALID_REFERENCE'
        );
      default:
        return null;
    }
  }

  if (err instanceof Prisma.PrismaClientValidationError) {
    return new AppError(400, 'Invalid request parameters.', 'VALIDATION_ERROR');
  }

  return null;
}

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

  const normalized = normalizeKnownError(err);

  if (normalized) {
    // Log application errors at appropriate level
    if (normalized.statusCode >= 500) {
      logger.error('Application error', {
        error: normalized.message,
        code: normalized.code,
        ...errorContext,
      });
    } else {
      logger.warn('Client error', {
        error: normalized.message,
        code: normalized.code,
        ...errorContext,
      });
    }

    const payload: {
      code: string;
      message: string;
      details?: Record<string, unknown>;
    } = {
      code: normalized.code || 'ERROR',
      message: normalized.message,
    };

    if (normalized.details !== undefined) {
      payload.details = normalized.details;
    }

    return res.status(normalized.statusCode).json({
      success: false,
      error: payload,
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
      message: isProductionEnv()
        ? 'Something went wrong on our end. Please try again.'
        : fallbackMessage,
    },
  });
};
