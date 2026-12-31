import { Prisma } from '@prisma/client';
import { Request } from 'express';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';

export interface AuditLogInput {
  adminId: string;
  action: string;
  entityType:
    | 'template'
    | 'user'
    | 'resume'
    | 'setting'
    | 'plan'
    | 'billing_gateway'
    | 'subscription'
    | 'payment'
    | 'webhook_event';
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

  async listLogs(params: {
    page?: number;
    limit?: number;
    entityType?: string;
    action?: string;
    adminId?: string;
  }) {
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(100, Math.max(1, params.limit || 25));
    const skip = (page - 1) * limit;

    const where: Prisma.AdminAuditLogWhereInput = {};
    if (params.entityType) where.entityType = params.entityType;
    if (params.action) where.action = { contains: params.action, mode: 'insensitive' };
    if (params.adminId) where.adminId = params.adminId;

    const [logs, total] = await Promise.all([
      prisma.adminAuditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        include: {
          admin: {
            select: { id: true, email: true, fullName: true, role: true },
          },
        },
      }),
      prisma.adminAuditLog.count({ where }),
    ]);

    return {
      logs,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }
}

export const auditService = new AuditService();
