import 'dotenv/config';
import { Response, NextFunction } from 'express';
import serverless from 'serverless-http';
import { PdfService } from '../services/pdf.service';
import { authenticate, AuthRequest } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import { exportPdfSchema } from '../validators/export.validators';
import { errorHandler } from '../middleware/error.middleware';
import { createApp } from '../utils/create-app';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';

const app = createApp({ jsonLimit: '10mb' });

app.post(
  '/resumes/export',
  authenticate,
  validateRequest(exportPdfSchema),
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { html, css, title, resumeId } = req.body;

      const pdfBuffer = await PdfService.generatePdf(
        html,
        typeof css === 'string' ? css : '',
        typeof title === 'string' ? title : undefined
      );

      // Best-effort analytics counter increment (never fails PDF download)
      if (req.user?.id) {
        Promise.all([
          prisma.user.update({
            where: { id: req.user.id },
            data: { exportCount: { increment: 1 } },
          }),
          ...(resumeId
            ? [
                prisma.resume.updateMany({
                  where: { id: resumeId, userId: req.user.id, deletedAt: null },
                  data: { exportCount: { increment: 1 }, lastExportedAt: new Date() },
                }),
              ]
            : []),
        ]).catch((err) => logger.warn('Failed to increment exportCount', { err }));
      }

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
