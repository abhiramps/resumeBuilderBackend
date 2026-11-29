
import 'dotenv/config';
import { Response, NextFunction } from 'express';
import serverless from 'serverless-http';
import express from 'express';
import helmet from 'helmet';
import { PdfService } from '../services/pdf.service';
import { authenticate, AuthRequest } from '../middleware/auth.middleware';
import { errorHandler } from '../middleware/error.middleware';
import { requestLogger } from '../middleware/request-logger.middleware';
import { BadRequestError } from '../utils/errors';

const app = express();

// Middleware
app.use(requestLogger);
app.use(helmet());
// CORS is handled by API Gateway - see serverless.yml
app.use(express.json({ limit: '10mb' })); // Increase limit for large HTML/CSS payloads

app.post(
  '/resumes/export',
  authenticate,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { html, css, title } = req.body;

      if (!html || typeof html !== 'string') {
        throw new BadRequestError('HTML content is required', 'VALIDATION_ERROR');
      }

      const pdfBuffer = await PdfService.generatePdf(
        html,
        typeof css === 'string' ? css : '',
        typeof title === 'string' ? title : undefined
      );

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="resume.pdf"');
      res.send(pdfBuffer);
    } catch (error) {
      next(error);
    }
  }
);

app.use(errorHandler);

// Wrap express app
export const handler = serverless(app, {
  binary: ['application/pdf'], // Important: tell serverless-http to treat this as binary
});
