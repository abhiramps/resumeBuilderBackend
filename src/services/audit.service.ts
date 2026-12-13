import { Prisma } from '@prisma/client';
import { Request } from 'express';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';

export interface AuditLogInput {
  adminId: string;
  action: string;
  entityType: 'template' | 'user' | 'resume' | 'setting' | 'plan';
  entityId?: string | null;
  beforeData?: unknown;
  afterData?: unknown;
  req?: Request;
}

export class AuditService {
  async record(input: AuditLogInput): Promise<void> {
    try {
      const ipAddress =
        input.req?.headers['x-forwarded-for']?.toString().split(',')[0]?.trim() ||
        input.req?.ip ||
        null;
      const userAgent = input.req?.headers['user-agent']?.toString().slice(0, 500) || null;

      await prisma.adminAuditLog.create({
        data: {
          adminId: input.adminId,
          action: input.action,
          entityType: input.entityType,
          entityId: input.entityId ?? null,
          beforeData:
            input.beforeData !== undefined
              ? (JSON.parse(JSON.stringify(input.beforeData)) as Prisma.InputJsonValue)
              : Prisma.JsonNull,
          afterData:
            input.afterData !== undefined
              ? (JSON.parse(JSON.stringify(input.afterData)) as Prisma.InputJsonValue)
              : Prisma.JsonNull,
          ipAddress,
          userAgent,
        },
      });
    } catch (error) {
      // Never break the primary admin operation if audit logging fails
      logger.error('Failed to write admin audit log', {
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        error,
      });
    }
  }
}

export const auditService = new AuditService();
