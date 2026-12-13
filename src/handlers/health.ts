import 'dotenv/config';
import serverless from 'serverless-http';
import { createApp } from '../utils/create-app';
import logger from '../utils/logger';

const app = createApp({ enableRequestLogger: false });

app.get('/health', (_req, res) => {
  logger.debug('Health check requested');
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

export { app };
export const handler = serverless(app);
