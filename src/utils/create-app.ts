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
  // Respond 204 to all OPTIONS preflight requests before route matching or auth so
  // HTTP API Gateway ANY /{proxy+} routes never return 401/404 on CORS preflights.
  app.options('*', (_req, res) => {
    res.sendStatus(204);
  });
  app.use(express.json(jsonLimit ? { limit: jsonLimit } : undefined));

  return app;
}

export function mountRouter(app: Express, prefix: string, router: Router): void {
  // Dual mounting: handles both local/direct prefixed paths and API Gateway stripped paths
  app.use(prefix, router);
  app.use('/', router);
  // JSON 404 fallback so unknown routes never return Express HTML error pages
  app.use((_req, res) => {
    res.status(404).json({
      success: false,
      error: {
        code: 'ROUTE_NOT_FOUND',
        message: 'The requested endpoint does not exist.',
      },
    });
  });
  app.use(errorHandler);
}
