import 'dotenv/config';
import { Response, NextFunction, Request } from 'express';
import serverless from 'serverless-http';
import { authenticate, AuthRequest } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import { errorHandler } from '../middleware/error.middleware';
import { createApp } from '../utils/create-app';
import { atsAnalyzeSchema } from '../validators/resume.validators';
import { AtsAnalyzerService } from '../services/ats/ats-analyzer.service';
import { AiAtsQuotaService } from '../services/ats/ats-quota.service';
import { AppError } from '../utils/errors';

// Resume payloads are small structured JSON (validated to well under 1 MB).
const app = createApp({ jsonLimit: '1mb' });
const analyzer = new AtsAnalyzerService();
const quotaService = new AiAtsQuotaService();

const handleAnalyze = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await analyzer.analyze(req.body, req.user!.id);
    res.status(200).json({ data: result });
  } catch (error) {
    if (error instanceof AppError && error.code === 'AI_QUOTA_EXCEEDED') {
      const quota = await quotaService.getQuota(req.user?.id);
      res.status(429).json({
        success: false,
        error: { code: error.code, message: error.message, details: { quota } },
      });
      return;
    }
    next(error);
  }
};

// Mount on both full path and stripped path for API Gateway & local offline compatibility
app.post('/resumes/ats-analyze', authenticate, validateRequest(atsAnalyzeSchema), handleAnalyze);
app.post('/ats-analyze', authenticate, validateRequest(atsAnalyzeSchema), handleAnalyze);

// Privacy: the shared error handler logs request bodies; resume text must never be logged.
app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
  req.body = undefined;
  errorHandler(err, req, res, next);
});

export { app };
export const handler = serverless(app);
