import 'dotenv/config';
import { prisma } from '../utils/prisma';
import logger from '../utils/logger';

export interface KeepAliveResult {
  status: 'ok';
  timestamp: string;
  durationMs: number;
}

export const handler = async (): Promise<KeepAliveResult> => {
  const start = Date.now();
  try {
    // Lightweight read-only query on an existing table so Supabase
    // registers genuine Postgres database activity without writes.
    await prisma.user.findFirst({ select: { id: true } });

    const durationMs = Date.now() - start;
    const result: KeepAliveResult = {
      status: 'ok',
      timestamp: new Date().toISOString(),
      durationMs,
    };

    logger.info('Supabase keep-alive query succeeded', result);
    return result;
  } catch (error) {
    const durationMs = Date.now() - start;
    logger.error('Supabase keep-alive query failed', {
      durationMs,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
};
