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
}));

jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
      count: jest.fn(),
      groupBy: jest.fn(),
      findMany: jest.fn(),
    },
    resume: {
      count: jest.fn(),
      aggregate: jest.fn(),
      groupBy: jest.fn(),
      findMany: jest.fn(),
    },
    resumeTemplate: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
    },
    subscription: {
      count: jest.fn(),
    },
    payment: {
      groupBy: jest.fn(),
    },
    adminAuditLog: {
      create: jest.fn(),
    },
    $transaction: jest.fn((cb: (tx: unknown) => Promise<unknown>) => cb(prisma)),
  },
}));

const mockedGetUser = supabase.auth.getUser as jest.Mock;
const mockedUserFindUnique = prisma.user.findUnique as jest.Mock;

const VALID_BLUEPRINT = {
  layout: { type: 'single-column', maxWidth: 800, sectionSpacing: 16 },
  header: {
    style: 'classic',
    alignment: 'center',
    showBottomBorder: true,
    nameTransform: 'uppercase',
    contactSeparator: 'pipe',
  },
  typography: {
    fontFamily: 'Arial, Helvetica, sans-serif',
    nameSize: 22,
    titleSize: 12,
    sectionHeaderSize: 12,
    bodySize: 10,
    lineHeight: 1.35,
  },
  colors: {
    primary: '#2563eb',
    secondary: '#64748b',
    text: '#1e293b',
    muted: '#64748b',
    background: '#ffffff',
  },
  sections: {
    headerTransform: 'uppercase',
    headerDecoration: 'border-bottom',
    bulletStyle: 'disc',
    dateAlignment: 'right',
    skillsDisplay: 'categorized',
  },
};

function mockAdminAuth(token = 'admin-jwt', role: 'user' | 'admin' | 'super_admin' = 'admin') {
  mockedGetUser.mockResolvedValueOnce({
    data: {
      user: {
        id: 'admin-1',
        email: 'admin@example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
      },
    },
    error: null,
  });
  mockedUserFindUnique.mockResolvedValueOnce({ role, isActive: true });
  return `Bearer ${token}`;
}

describe('Admin Phase 2 Handler (Analytics & Templates CMS)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    evictRoleCache();
    evictToken('admin-jwt');
    evictToken('user-jwt');
  });

  it('allows CORS OPTIONS preflight without Authorization header (204)', async () => {
    const res = await request(app).options('/admin/analytics/overview');
    expect(res.status).toBe(204);
  });

  it('rejects non-admin users with 403', async () => {
    const authHeader = mockAdminAuth('user-jwt', 'user');
    const res = await request(app).get('/admin/templates').set('Authorization', authHeader);
    expect(res.status).toBe(403);
  });

  it('GET /admin/analytics/overview returns KPIs and recent activity', async () => {
    const authHeader = mockAdminAuth();
    (prisma.user.count as jest.Mock).mockResolvedValue(10);
    (prisma.resume.count as jest.Mock).mockResolvedValue(25);
    (prisma.resume.aggregate as jest.Mock).mockResolvedValue({
      _sum: { exportCount: 42, viewCount: 150 },
    });
    (prisma.user.groupBy as jest.Mock).mockResolvedValue([
      { subscriptionTier: 'free', _count: { id: 8 } },
      { subscriptionTier: 'pro', _count: { id: 2 } },
    ]);
    (prisma.user.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.resume.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.subscription.count as jest.Mock).mockResolvedValue(2);
    (prisma.payment.groupBy as jest.Mock).mockResolvedValue([
      { currency: 'USD', _sum: { amount: '18.00', refundedAmount: null } },
    ]);

    const res = await request(app)
      .get('/admin/analytics/overview')
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.kpis.totalUsers).toBe(10);
    expect(res.body.kpis.totalExports).toBe(42);
    expect(res.body.tierDistribution).toHaveLength(2);
  });

  it('GET /admin/analytics/timeseries returns continuous daily buckets', async () => {
    const authHeader = mockAdminAuth();
    const today = new Date();
    (prisma.user.findMany as jest.Mock).mockResolvedValue([{ createdAt: today }]);
    (prisma.resume.findMany as jest.Mock).mockResolvedValue([
      { createdAt: today },
      { createdAt: today },
    ]);

    const res = await request(app)
      .get('/admin/analytics/timeseries?range=7d')
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.range).toBe('7d');
    expect(res.body.points).toHaveLength(7);
    const last = res.body.points[res.body.points.length - 1];
    expect(last.users).toBe(1);
    expect(last.resumes).toBe(2);
  });

  it('POST /admin/templates validates slug and creates schema template with audit log', async () => {
    const authHeader = mockAdminAuth();
    (prisma.resumeTemplate.findUnique as jest.Mock).mockResolvedValueOnce(null);
    (prisma.resumeTemplate.create as jest.Mock).mockResolvedValueOnce({
      id: 'tpl-new',
      slug: 'executive-two-col',
      name: 'Executive Two Column',
      engineType: 'schema',
      config: VALID_BLUEPRINT,
    });

    const res = await request(app)
      .post('/admin/templates')
      .set('Authorization', authHeader)
      .send({
        slug: 'executive-two-col',
        name: 'Executive Two Column',
        description: 'Clean two-column executive template',
        config: VALID_BLUEPRINT,
      });

    expect(res.status).toBe(201);
    expect(res.body.template.slug).toBe('executive-two-col');
    expect(prisma.adminAuditLog.create).toHaveBeenCalledTimes(1);
  });

  it('POST /admin/templates rejects invalid slug format with 400', async () => {
    const authHeader = mockAdminAuth();
    const res = await request(app)
      .post('/admin/templates')
      .set('Authorization', authHeader)
      .send({
        slug: 'Invalid Slug!',
        name: 'Bad Template',
        description: 'Invalid slug test',
        config: VALID_BLUEPRINT,
      });

    expect(res.status).toBe(400);
  });

  it('DELETE /admin/templates/:id archives instead of deleting when resumes reference it', async () => {
    const authHeader = mockAdminAuth();
    (prisma.resumeTemplate.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'tpl-1',
      slug: 'classic',
      isActive: true,
    });
    (prisma.resume.count as jest.Mock).mockResolvedValueOnce(12);
    (prisma.resumeTemplate.update as jest.Mock).mockResolvedValueOnce({
      id: 'tpl-1',
      slug: 'classic',
      isActive: false,
    });

    const res = await request(app)
      .delete('/admin/templates/tpl-1')
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.archived).toBe(true);
    expect(res.body.deleted).toBe(false);
    expect(res.body.resumeCount).toBe(12);
    expect(prisma.resumeTemplate.delete).not.toHaveBeenCalled();
  });

  it('DELETE /admin/templates/:id hard-deletes when 0 resumes reference it', async () => {
    const authHeader = mockAdminAuth();
    (prisma.resumeTemplate.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'tpl-2',
      slug: 'unused-tpl',
      isActive: true,
    });
    (prisma.resume.count as jest.Mock).mockResolvedValueOnce(0);
    (prisma.resumeTemplate.delete as jest.Mock).mockResolvedValueOnce({});

    const res = await request(app)
      .delete('/admin/templates/tpl-2')
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(true);
    expect(res.body.archived).toBe(false);
    expect(prisma.resumeTemplate.delete).toHaveBeenCalledWith({ where: { id: 'tpl-2' } });
  });
});
