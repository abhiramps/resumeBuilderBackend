import request from 'supertest';
import { app } from '../../src/handlers/admin';
import { prisma } from '../../src/utils/prisma';
import { supabase } from '../../src/utils/supabase';
import { evictRoleCache, evictToken } from '../../src/middleware/auth.middleware';

jest.mock('../../src/utils/supabase', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(),
    },
  },
  supabaseAdmin: {
    auth: {
      admin: {
        updateUserById: jest.fn().mockResolvedValue({ data: {}, error: null }),
      },
    },
  },
}));

jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
    },
    resume: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
    },
    resumeVersion: {
      findFirst: jest.fn(),
      create: jest.fn(),
    },
    adminAuditLog: {
      create: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    $transaction: jest.fn((cb: (tx: unknown) => Promise<unknown>) => cb(prisma)),
  },
}));

const mockedGetUser = supabase.auth.getUser as jest.Mock;
const mockedUserFindUnique = prisma.user.findUnique as jest.Mock;

function mockAuth(id: string, token: string, role: 'admin' | 'super_admin' = 'admin') {
  mockedGetUser.mockResolvedValueOnce({
    data: {
      user: {
        id,
        email: `${id}@example.com`,
        email_confirmed_at: '2026-01-01T00:00:00Z',
      },
    },
    error: null,
  });
  mockedUserFindUnique.mockResolvedValueOnce({ role, isActive: true });
  return `Bearer ${token}`;
}

describe('Admin Phase 3 Handler (Users, Resumes, Audit Logs)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    evictRoleCache();
    evictToken('admin-jwt');
    evictToken('super-jwt');
  });

  it('GET /admin/users returns paginated user list with serialized BigInt', async () => {
    const authHeader = mockAuth('admin-1', 'admin-jwt', 'admin');
    (prisma.user.findMany as jest.Mock).mockResolvedValueOnce([
      {
        id: 'u1',
        email: 'jane@example.com',
        fullName: 'Jane Doe',
        role: 'user',
        storageUsedBytes: BigInt(1024),
        _count: { resumes: 3 },
      },
    ]);
    (prisma.user.count as jest.Mock).mockResolvedValueOnce(1);

    const res = await request(app).get('/admin/users?search=jane').set('Authorization', authHeader);
    expect(res.status).toBe(200);
    expect(res.body.users).toHaveLength(1);
    expect(res.body.users[0].storageUsedBytes).toBe('1024');
    expect(res.body.pagination.total).toBe(1);
  });

  it('PATCH /admin/users/:id blocks regular admin from changing user role', async () => {
    const authHeader = mockAuth('admin-1', 'admin-jwt', 'admin');
    mockedUserFindUnique.mockResolvedValueOnce({
      id: 'u2',
      email: 'u2@example.com',
      role: 'user',
      isActive: true,
    });

    const res = await request(app)
      .patch('/admin/users/u2')
      .set('Authorization', authHeader)
      .send({ role: 'admin' });

    expect(res.status).toBe(403);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('PATCH /admin/users/:id allows super_admin to promote user role and logs audit entry', async () => {
    const authHeader = mockAuth('super-1', 'super-jwt', 'super_admin');
    mockedUserFindUnique.mockResolvedValueOnce({
      id: 'u2',
      email: 'u2@example.com',
      role: 'user',
      isActive: true,
      storageUsedBytes: BigInt(0),
    });
    (prisma.user.update as jest.Mock).mockResolvedValueOnce({
      id: 'u2',
      email: 'u2@example.com',
      role: 'admin',
      isActive: true,
      storageUsedBytes: BigInt(0),
    });

    const res = await request(app)
      .patch('/admin/users/u2')
      .set('Authorization', authHeader)
      .send({ role: 'admin' });

    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('admin');
    expect(prisma.adminAuditLog.create).toHaveBeenCalledTimes(1);
  });

  it('PUT /admin/resumes/:id creates automatic backup ResumeVersion before updating content', async () => {
    const authHeader = mockAuth('admin-1', 'admin-jwt', 'admin');
    (prisma.resume.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'res-1',
      userId: 'u1',
      title: 'Old Title',
      templateId: 'classic',
      status: 'draft',
      isPublic: false,
      content: { summary: 'Old summary' },
    });
    (prisma.resumeVersion.findFirst as jest.Mock).mockResolvedValueOnce({ versionNumber: 2 });
    (prisma.resumeVersion.create as jest.Mock).mockResolvedValueOnce({ id: 'ver-3' });
    (prisma.resume.update as jest.Mock).mockResolvedValueOnce({
      id: 'res-1',
      userId: 'u1',
      title: 'Updated Title',
      templateId: 'modern',
      status: 'published',
      isPublic: false,
      content: { summary: 'New summary' },
    });

    const res = await request(app)
      .put('/admin/resumes/res-1')
      .set('Authorization', authHeader)
      .send({
        title: 'Updated Title',
        templateId: 'modern',
        status: 'published',
        content: { summary: 'New summary' },
      });

    expect(res.status).toBe(200);
    expect(prisma.resumeVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          resumeId: 'res-1',
          versionNumber: 3,
          createdBy: 'admin-1',
        }),
      })
    );
    expect(prisma.adminAuditLog.create).toHaveBeenCalledTimes(1);
  });

  it('GET /admin/audit-logs returns paginated logs', async () => {
    const authHeader = mockAuth('admin-1', 'admin-jwt', 'admin');
    (prisma.adminAuditLog.findMany as jest.Mock).mockResolvedValueOnce([
      {
        id: 'log-1',
        action: 'user.update',
        entityType: 'user',
        entityId: 'u2',
        admin: { id: 'admin-1', email: 'admin@example.com', fullName: 'Admin', role: 'admin' },
      },
    ]);
    (prisma.adminAuditLog.count as jest.Mock).mockResolvedValueOnce(1);

    const res = await request(app)
      .get('/admin/audit-logs?entityType=user')
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.logs).toHaveLength(1);
    expect(res.body.pagination.total).toBe(1);
  });
});
