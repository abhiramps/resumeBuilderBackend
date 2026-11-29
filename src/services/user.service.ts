import { prisma } from '../utils/prisma';
import { supabaseAdmin } from '../utils/supabase';
import { evictToken } from '../middleware/auth.middleware';
import { serializeBigInt } from '../utils/serialization';
import { NotFoundError } from '../utils/errors';

export interface SafeProfileUpdate {
    fullName?: string;
    avatarUrl?: string | null;
}

export class UserService {
    async getProfile(userId: string): Promise<any> {
        const user = await prisma.user.findUnique({
            where: { id: userId },
        });

        if (!user || !user.isActive) {
            throw new NotFoundError('User profile not found', 'USER_NOT_FOUND');
        }

        return serializeBigInt(user);
    }

    async updateProfile(userId: string, updates: SafeProfileUpdate): Promise<any> {
        // Explicit field allowlist prevents mass assignment of subscription/billing/active flags
        const data: { fullName?: string; avatarUrl?: string | null } = {};
        if (updates.fullName !== undefined) {
            data.fullName = updates.fullName;
        }
        if (updates.avatarUrl !== undefined) {
            data.avatarUrl = updates.avatarUrl;
        }

        const user = await prisma.user.update({
            where: { id: userId },
            data,
        });

        return serializeBigInt(user);
    }

    async deleteAccount(userId: string, accessToken?: string): Promise<void> {
        // Evict active token from local verification cache immediately
        evictToken(accessToken);

        // Soft-delete in Postgres
        await prisma.user.update({
            where: { id: userId },
            data: {
                isActive: false,
                deletedAt: new Date(),
            },
        });

        // Permanently delete the user in Supabase Auth so existing sessions are
        // invalidated and the account can no longer obtain new JWTs
        const { error } = await supabaseAdmin.auth.admin.deleteUser(userId);
        if (error) {
            throw error;
        }
    }

    async updatePreferences(userId: string, preferences: Record<string, unknown>): Promise<void> {
        await prisma.user.update({
            where: { id: userId },
            data: { preferences: preferences as any },
        });
    }
}
