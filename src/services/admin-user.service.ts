import { Prisma, UserRole } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { supabaseAdmin } from '../utils/supabase';
import { evictRoleCache } from '../middleware/auth.middleware';
import { serializeBigInt } from '../utils/serialization';
import { BadRequestError, ForbiddenError, NotFoundError } from '../utils/errors';
import { logger } from '../utils/logger';

export interface AdminUserListParams {
  page?: number;
  limit?: number;
  search?: string;
  role?: UserRole;
  tier?: string;
  isActive?: boolean;
}

export interface AdminUserUpdateInput {
  fullName?: string | null;
  avatarUrl?: string | null;
  role?: UserRole;
  subscriptionTier?: string;
  subscriptionStatus?: string;
  subscriptionExpiresAt?: Date | string | null;
  isActive?: boolean;
}

export class AdminUserService {
  async listUsers(params: AdminUserListParams) {
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(100, Math.max(1, params.limit || 20));
    const skip = (page - 1) * limit;

    const where: Prisma.UserWhereInput = { deletedAt: null };
    if (params.search?.trim()) {
      const q = params.search.trim();
      where.OR = [
        { email: { contains: q, mode: 'insensitive' } },
        { fullName: { contains: q, mode: 'insensitive' } },
      ];
    }
    if (params.role) where.role = params.role;
    if (params.tier) where.subscriptionTier = params.tier;
    if (params.isActive !== undefined) where.isActive = params.isActive;

    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        include: {
          _count: {
            select: {
              resumes: { where: { deletedAt: null } },
            },
          },
        },
      }),
      prisma.user.count({ where }),
    ]);

    return {
      users: users.map((u) => serializeBigInt(u)),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async getUserById(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        resumes: {
          where: { deletedAt: null },
          orderBy: { updatedAt: 'desc' },
          select: {
            id: true,
            title: true,
            templateId: true,
            status: true,
            isPublic: true,
            publicSlug: true,
            viewCount: true,
            exportCount: true,
            version: true,
            updatedAt: true,
            createdAt: true,
          },
        },
        subscriptions: {
          orderBy: { createdAt: 'desc' },
          take: 10,
        },
        payments: {
          orderBy: { createdAt: 'desc' },
          take: 20,
        },
      },
    });

    if (!user) {
      throw new NotFoundError('User not found', 'USER_NOT_FOUND');
    }

    return serializeBigInt({
      ...user,
      payments: user.payments.map((p) => ({
        ...p,
        amount: Number(p.amount),
      })),
    });
  }

  async updateUser(
    targetUserId: string,
    updates: AdminUserUpdateInput,
    caller: { id: string; role: UserRole }
  ) {
    const existing = await prisma.user.findUnique({ where: { id: targetUserId } });
    if (!existing) {
      throw new NotFoundError('User not found', 'USER_NOT_FOUND');
    }

    if (updates.role !== undefined && updates.role !== existing.role) {
      if (caller.role !== 'super_admin') {
        throw new ForbiddenError(
          'Only super_admin users can change account roles',
          'SUPER_ADMIN_REQUIRED'
        );
      }
      if (targetUserId === caller.id && updates.role !== 'super_admin') {
        throw new BadRequestError(
          'You cannot demote your own super_admin account',
          'SELF_DEMOTION_FORBIDDEN'
        );
      }
    }

    if (updates.isActive === false && targetUserId === caller.id) {
      throw new BadRequestError('You cannot suspend your own account', 'SELF_SUSPENSION_FORBIDDEN');
    }

    const data: Prisma.UserUpdateInput = {};
    if (updates.fullName !== undefined) data.fullName = updates.fullName;
    if (updates.avatarUrl !== undefined) data.avatarUrl = updates.avatarUrl || null;
    if (updates.role !== undefined) data.role = updates.role;
    if (updates.subscriptionTier !== undefined) data.subscriptionTier = updates.subscriptionTier;
    if (updates.subscriptionStatus !== undefined) {
      data.subscriptionStatus = updates.subscriptionStatus;
    }
    if (updates.subscriptionExpiresAt !== undefined) {
      data.subscriptionExpiresAt = updates.subscriptionExpiresAt
        ? new Date(updates.subscriptionExpiresAt)
        : null;
    }
    if (updates.isActive !== undefined) data.isActive = updates.isActive;

    const updated = await prisma.user.update({
      where: { id: targetUserId },
      data,
    });

    // Evict cached role/status immediately when role or active state changes
    if (updates.role !== undefined || updates.isActive !== undefined) {
      evictRoleCache(targetUserId);
    }

    // Mirror role change to Supabase app_metadata (best-effort)
    if (updates.role !== undefined && updates.role !== existing.role) {
      try {
        await supabaseAdmin.auth.admin.updateUserById(targetUserId, {
          app_metadata: { role: updates.role },
        });
      } catch (err) {
        logger.warn('Failed to mirror role update to Supabase app_metadata', {
          targetUserId,
          err,
        });
      }
    }

    return {
      before: serializeBigInt(existing),
      after: serializeBigInt(updated),
    };
  }

  async setUserActiveStatus(
    targetUserId: string,
    isActive: boolean,
    caller: { id: string; role: UserRole }
  ) {
    return this.updateUser(targetUserId, { isActive }, caller);
  }
}
