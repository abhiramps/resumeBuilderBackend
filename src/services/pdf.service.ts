import puppeteer, { Browser } from 'puppeteer-core';

import { logger } from '../utils/logger';



// Module-scope cache: persists across warm Lambda invocations.
// Launching Chromium is ~1s; reusing it keeps subsequent exports fast.
let cachedBrowser: Browser | null = null;
let launchPromise: Promise<Browser> | null = null;

async function launchBrowser(): Promise<Browser> {
  const isOffline = process.env.IS_OFFLINE;
  const isLambda = !isOffline && (process.env.AWS_LAMBDA_FUNCTION_VERSION || process.env.AWS_EXECUTION_ENV);


  let executablePath: string;
  let args: string[] = [];

  if (isLambda) {
    const chromium = await import('@sparticuz/chromium');
    // PDF rendering does not need WebGL/SwiftShader; disabling it saves cold-start time and memory.
    chromium.default.setGraphicsMode = false;
    executablePath = await chromium.default.executablePath();

    if (!executablePath) {
      throw new Error('Chromium executable path is undefined');
    }

    args = [
      ...chromium.default.args,
      '--disable-dev-shm-usage',
    ];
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

export class PdfService {
  static async generatePdf(html: string, css: string): Promise<Buffer> {
    const browser = await getBrowser();
    const page = await browser.newPage();

    try {
      const fullHtml = `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="UTF-8">
            <style>
              @font-face {
                font-family: 'Inter';
                font-style: normal;
                font-weight: 300 700;
                font-display: swap;
                src: url(data:font/woff2;base64,${INTER_FONT_BASE64}) format('woff2');
              }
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
                font-family: 'Inter', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
              }
              * { font-family: inherit; }
              ${css}
            </style>
          </head>
          <body>
            ${html}
          </body>
        </html>
      `;

      await page.setContent(fullHtml, {
        waitUntil: 'networkidle0',
        timeout: 30000,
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
      throw error;
    } finally {
      // Close the page to free memory; keep the browser alive for the next invocation.
      await page.close().catch((err) => logger.warn('page.close failed', { err }));
    }
  }
}