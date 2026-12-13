import 'dotenv/config';
import serverless from 'serverless-http';
import { Router } from 'express';
import { TemplateService } from '../services/template.service';
import { SettingsService } from '../services/settings.service';
import { createApp } from '../utils/create-app';
import { errorHandler } from '../middleware/error.middleware';

const app = createApp();
const templatesRouter = Router();
const configRouter = Router();

const templateService = new TemplateService();
const settingsService = new SettingsService();

// List active templates
templatesRouter.get('/', async (req, res, next) => {
  try {
    const category =
      typeof req.query.category === 'string' && req.query.category.trim()
        ? req.query.category.trim()
        : undefined;
    const templates = await templateService.listActiveTemplates(category);
    res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    res.json({ templates });
  } catch (error) {
    next(error);
  }
});

// Get single active template by slug
templatesRouter.get('/:slug', async (req, res, next) => {
  try {
    const template = await templateService.getActiveTemplateBySlug(req.params.slug);
    res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    res.json({ template });
  } catch (error) {
    next(error);
  }
});

// Public system config & active subscription plans
configRouter.get('/public', async (_req, res, next) => {
  try {
    const config = await settingsService.getPublicConfig();
    res.set('Cache-Control', 'public, max-age=30, stale-while-revalidate=120');
    res.json(config);
  } catch (error) {
    next(error);
  }
});

app.use('/templates', templatesRouter);
app.use('/config', configRouter);
app.use(errorHandler);

export { app };
export const handler = serverless(app);
