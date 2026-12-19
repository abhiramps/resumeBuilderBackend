import 'dotenv/config';
import { Response, NextFunction } from 'express';
import serverless from 'serverless-http';
import { authenticate, AuthRequest } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import { errorHandler } from '../middleware/error.middleware';
import { createApp } from '../utils/create-app';
import { parseResumeSchema } from '../validators/resume.validators';
import { ResumeParserService } from '../services/parser/resume-parser.service';

// 8mb JSON body allows base64-encoded files up to 5 MB with generous overhead
const app = createApp({ jsonLimit: '8mb' });
const parserService = new ResumeParserService();

const handleParse = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await parserService.parse(req.body, req.user?.id);
    res.status(200).json({ data: result });
  } catch (error) {
    next(error);
  }
};

// Mount on both full path and stripped path for API Gateway & local offline compatibility
app.post('/resumes/parse', authenticate, validateRequest(parseResumeSchema), handleParse);
app.post('/parse', authenticate, validateRequest(parseResumeSchema), handleParse);

app.use(errorHandler);

export { app };
export const handler = serverless(app);
