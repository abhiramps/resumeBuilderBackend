import 'dotenv/config';
import { Response, NextFunction } from 'express';
import serverless from 'serverless-http';
import { PdfService } from '../services/pdf.service';
import {
  BlueprintInput,
  ResumeHtmlRendererService,
} from '../services/resume-html-renderer.service';
import { authenticate, AuthRequest } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import { exportPdfSchema } from '../validators/export.validators';
import { errorHandler } from '../middleware/error.middleware';
import { createApp } from '../utils/create-app';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { NotFoundError } from '../utils/errors';

const app = createApp({ jsonLimit: '10mb' });

async function trackExportCount(userId?: string, resumeId?: string): Promise<void> {
  if (!userId) return;
  await Promise.all([
    prisma.user.update({
      where: { id: userId },
      data: { exportCount: { increment: 1 } },
    }),
    ...(resumeId
      ? [
          prisma.resume.updateMany({
            where: { id: resumeId, userId, deletedAt: null },
            data: { exportCount: { increment: 1 }, lastExportedAt: new Date() },
          }),
        ]
      : []),
  ]).catch((err) => logger.warn('Failed to increment exportCount', { err }));
}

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
      void trackExportCount(req.user?.id, resumeId);

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="resume.pdf"');
      res.send(pdfBuffer);
    } catch (error) {
      next(error);
    }
  }
);

// Server-side blueprint PDF export for mobile & API clients
app.post(
  '/resumes/:id/export-pdf',
  authenticate,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const resumeId = req.params.id;
      const resume = await prisma.resume.findFirst({
        where: { id: resumeId, userId: req.user!.id, deletedAt: null },
      });

      if (!resume) {
        throw new NotFoundError('Resume not found', 'RESUME_NOT_FOUND');
      }

      const template = await prisma.resumeTemplate.findFirst({
        where: { slug: resume.templateId },
        select: { config: true },
      });

      const { html, css } = ResumeHtmlRendererService.render(
        resume.content,
        (template?.config as BlueprintInput | undefined) ?? undefined,
        resume.title
      );

      const pdfBuffer = await PdfService.generatePdf(html, css, resume.title);
      void trackExportCount(req.user?.id, resume.id);

      const safeFileName = (resume.title || 'resume')
        .replace(/[^a-zA-Z0-9._-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 80) || 'resume';

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}.pdf"`);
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
