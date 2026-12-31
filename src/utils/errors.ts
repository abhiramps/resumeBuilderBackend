export interface QuotaErrorDetails {
  resource: 'resumes' | 'ai_imports' | 'ai_ats_checks' | 'premium_templates';
  used?: number;
  limit?: number;
  remaining?: number;
  plan: string;
  upgradeUrl: string;
  resetsAt?: string;
  [key: string]: unknown;
}

export class AppError extends Error {
  constructor(
    public statusCode: number,
    public message: string,
    public code?: string,
    public details?: Record<string, unknown>
  ) {
    super(message);
    this.name = this.constructor.name;
    Error.captureStackTrace(this, this.constructor);
  }
}

export class BadRequestError extends AppError {
  constructor(
    message: string = 'Bad Request',
    code?: string,
    details?: Record<string, unknown>
  ) {
    super(400, message, code, details);
  }
}

export class UnauthorizedError extends AppError {
  constructor(
    message: string = 'Unauthorized',
    code?: string,
    details?: Record<string, unknown>
  ) {
    super(401, message, code, details);
  }
}

export class ForbiddenError extends AppError {
  constructor(
    message: string = 'Forbidden',
    code?: string,
    details?: Record<string, unknown>
  ) {
    super(403, message, code, details);
  }
}

export class NotFoundError extends AppError {
  constructor(
    message: string = 'Not Found',
    code?: string,
    details?: Record<string, unknown>
  ) {
    super(404, message, code, details);
  }
}

export class ConflictError extends AppError {
  constructor(
    message: string = 'Conflict',
    code?: string,
    details?: Record<string, unknown>
  ) {
    super(409, message, code, details);
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(
    message: string = 'Payload too large',
    code: string = 'PAYLOAD_TOO_LARGE',
    details?: Record<string, unknown>
  ) {
    super(413, message, code, details);
  }
}

export class TooManyRequestsError extends AppError {
  constructor(
    message: string = 'Too many requests. Please try again later.',
    code: string = 'RATE_LIMITED',
    details?: Record<string, unknown>
  ) {
    super(429, message, code, details);
  }
}

export class InternalServerError extends AppError {
  constructor(
    message: string = 'Internal Server Error',
    code: string = 'INTERNAL_SERVER_ERROR',
    details?: Record<string, unknown>
  ) {
    super(500, message, code, details);
  }
}

export class BadGatewayError extends AppError {
  constructor(
    message: string = 'Upstream service error',
    code: string = 'UPSTREAM_ERROR',
    details?: Record<string, unknown>
  ) {
    super(502, message, code, details);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(
    message: string = 'Service temporarily unavailable',
    code: string = 'SERVICE_UNAVAILABLE',
    details?: Record<string, unknown>
  ) {
    super(503, message, code, details);
  }
}

export class GatewayTimeoutError extends AppError {
  constructor(
    message: string = 'Request timed out. Please try again.',
    code: string = 'REQUEST_TIMEOUT',
    details?: Record<string, unknown>
  ) {
    super(504, message, code, details);
  }
}

export class QuotaExceededError extends AppError {
  constructor(
    statusCode: 403 | 429,
    message: string,
    code: string,
    details: QuotaErrorDetails
  ) {
    super(statusCode, message, code, details);
  }
}
