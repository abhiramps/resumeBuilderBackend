import express, { Express, Router } from 'express';
import helmet from 'helmet';
import { requestLogger } from '../middleware/request-logger.middleware';
import { errorHandler } from '../middleware/error.middleware';

export interface CreateAppOptions {
  jsonLimit?: string;
  enableRequestLogger?: boolean;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const { jsonLimit, enableRequestLogger = true } = options;
  const app = express();

  if (enableRequestLogger) {
    app.use(requestLogger);
  }
  app.use(helmet());
  // CORS is handled by API Gateway - see serverless.yml
  app.use(express.json(jsonLimit ? { limit: jsonLimit } : undefined));

  return app;
}

export function mountRouter(app: Express, prefix: string, router: Router): void {
  // Dual mounting: handles both local/direct prefixed paths and API Gateway stripped paths
  app.use(prefix, router);
  app.use('/', router);
  app.use(errorHandler);
}
