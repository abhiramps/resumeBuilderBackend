import puppeteer, { Browser } from 'puppeteer-core';

import { logger } from '../utils/logger';
import {
  AppError,
  GatewayTimeoutError,
  InternalServerError,
  ServiceUnavailableError,
} from '../utils/errors';

// Module-scope cache: persists across warm Lambda invocations.
// Launching Chromium is ~1s; reusing it keeps subsequent exports fast.
let cachedBrowser: Browser | null = null;
let launchPromise: Promise<Browser> | null = null;

async function launchBrowser(): Promise<Browser> {
  const isOffline = process.env.IS_OFFLINE;
  const isLambda =
    !isOffline && (process.env.AWS_LAMBDA_FUNCTION_VERSION || process.env.AWS_EXECUTION_ENV);

  let executablePath: string;
  let args: string[] = [];

  if (isLambda) {
    const chromium = await import('@sparticuz/chromium');
    // PDF rendering does not need WebGL/SwiftShader; disabling it saves cold-start time and memory.
    chromium.default.setGraphicsMode = false;
    executablePath = await chromium.default.executablePath();

    if (!executablePath) {
      throw new ServiceUnavailableError(
        'PDF export service is temporarily unavailable. Please try again later.',
        'PDF_SERVICE_UNAVAILABLE'
      );
    }

    args = [...chromium.default.args, '--disable-dev-shm-usage'];
  } else {
    const platform = process.platform;
    if (platform === 'darwin') {
      executablePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    } else if (platform === 'win32') {
      executablePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    } else {
      executablePath = '/usr/bin/google-chrome';
    }

    // Chromium refuses to start as root without these flags. Local dev
    // (especially inside containers) often runs as root, so pass them
    // unconditionally for the local branch — they're a no-op for non-root.
    args = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'];
  }

  logger.info('Launching Chromium', { executablePath, isLambda: !!isLambda });

  return puppeteer.launch({
    args,
    defaultViewport: { width: 1920, height: 1080 },
    executablePath,
    headless: true,
  });
}

async function getBrowser(): Promise<Browser> {
  if (cachedBrowser && cachedBrowser.connected) {
    return cachedBrowser;
  }

  // Dedupe concurrent launch attempts (warm container, two requests racing).
  if (launchPromise) {
    return launchPromise;
  }

  launchPromise = launchBrowser()
    .then((browser) => {
      cachedBrowser = browser;
      browser.on('disconnected', () => {
        if (cachedBrowser === browser) {
          cachedBrowser = null;
        }
      });
      return browser;
    })
    .finally(() => {
      launchPromise = null;
    });

  return launchPromise;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class PdfService {
  static async generatePdf(html: string, css: string, title?: string): Promise<Buffer> {
    const browser = await getBrowser();
    const page = await browser.newPage();

    try {
      const safeTitle = escapeHtml((title || 'Resume').trim() || 'Resume');
      const fullHtml = `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="UTF-8">
            <title>${safeTitle}</title>
            <style>
              /* Tailwind-like base reset */
              *, ::before, ::after {
                box-sizing: border-box;
                border-width: 0;
                border-style: solid;
                border-color: #e5e7eb;
              }
              html, body {
                margin: 0;
                padding: 0;
                -webkit-print-color-adjust: exact;
                print-color-adjust: exact;
                -webkit-font-smoothing: antialiased;
                -moz-osx-font-smoothing: grayscale;
              }
              /* Inject received CSS */
              ${css}
            </style>
          </head>
          <body>
            ${html}
          </body>
        </html>
      `;

      // Stay well below the 29s Lambda timeout so slow renders return clean JSON 504 instead of API Gateway timeout
      await page.setContent(fullHtml, {
        waitUntil: 'networkidle0',
        timeout: 22000,
      });

      await page.evaluate('document.fonts.ready');

      const pdfBuffer = await page.pdf({
        format: 'Letter',
        printBackground: true,
        displayHeaderFooter: false,
        margin: { top: '0px', bottom: '0px', left: '0px', right: '0px' },
        preferCSSPageSize: true,
      });

      return Buffer.from(pdfBuffer);
    } catch (error) {
      logger.error('Error generating PDF', { error });
      if (error instanceof AppError) {
        throw error;
      }
      const errName = error instanceof Error ? error.name : '';
      const errMsg = error instanceof Error ? error.message : String(error);
      if (errName === 'TimeoutError' || /timeout|timed out/i.test(errMsg)) {
        throw new GatewayTimeoutError(
          'PDF generation timed out. Please try again or use Print / Save as PDF.',
          'PDF_GENERATION_TIMEOUT'
        );
      }
      if (/ENOENT|executable|chromium|chrome/i.test(errMsg)) {
        throw new ServiceUnavailableError(
          'PDF export service is temporarily unavailable. Please use Print / Save as PDF or try again later.',
          'PDF_SERVICE_UNAVAILABLE'
        );
      }
      throw new InternalServerError(
        'Failed to generate your PDF. Please try again or use Print / Save as PDF.',
        'PDF_GENERATION_FAILED'
      );
    } finally {
      // Close the page to free memory; keep the browser alive for the next invocation.
      await page.close().catch((err) => logger.warn('page.close failed', { err }));
    }
  }
}
