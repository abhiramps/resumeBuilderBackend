import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import serverless from 'serverless-http';
import { requestLogger } from '../middleware/request-logger.middleware';
import { errorHandler } from '../middleware/error.middleware';
import { billingService } from '../services/billing/billing.service';

const app = express();

app.use(requestLogger);
app.use(helmet());

// Preserve raw bytes for cryptographic webhook signature verification
const rawBodyParser = express.raw({ type: '*/*', limit: '2mb' });

function extractRawBody(req: Request): Buffer | string {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return req.body;
  if (req.body && typeof req.body === 'object') {
    return JSON.stringify(req.body);
  }
  return '';
}

const handleStripe = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sig = req.headers['stripe-signature'];
    const signatureHeader = Array.isArray(sig) ? sig[0] : sig;
    const result = await billingService.handleStripeWebhook(extractRawBody(req), signatureHeader);
    res.json(result);
  } catch (error) {
    next(error);
  }
};

const handleRazorpay = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sig = req.headers['x-razorpay-signature'];
    const signatureHeader = Array.isArray(sig) ? sig[0] : sig;
    const evtId = req.headers['x-razorpay-event-id'];
    const eventIdHeader = Array.isArray(evtId) ? evtId[0] : evtId;
    const result = await billingService.handleRazorpayWebhook(
      extractRawBody(req),
      signatureHeader,
      eventIdHeader
    );
    res.json(result);
  } catch (error) {
    next(error);
  }
};

// Support both prefixed and stripped API Gateway paths
app.post('/webhooks/stripe', rawBodyParser, handleStripe);
app.post('/stripe', rawBodyParser, handleStripe);

app.post('/webhooks/razorpay', rawBodyParser, handleRazorpay);
app.post('/razorpay', rawBodyParser, handleRazorpay);

app.use(errorHandler);

export { app };
export const handler = serverless(app);
