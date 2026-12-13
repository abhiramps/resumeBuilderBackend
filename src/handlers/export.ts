import 'dotenv/config';
import { Response, NextFunction } from 'express';
import serverless from 'serverless-http';
import { PdfService } from '../services/pdf.service';
import { authenticate, AuthRequest } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import { exportPdfSchema } from '../validators/export.validators';
import { errorHandler } from '../middleware/error.middleware';
import { createApp } from '../utils/create-app';

const app = createApp({ jsonLimit: '10mb' });

app.post(
  '/resumes/export',
  authenticate,
  validateRequest(exportPdfSchema),
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { html, css, title } = req.body;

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

export { app };
export const handler = serverless(app, {
  binary: ['application/pdf'], // Tell serverless-http to treat PDF response as binary
});
