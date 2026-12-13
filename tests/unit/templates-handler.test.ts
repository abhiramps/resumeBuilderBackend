import request from 'supertest';
import { app } from '../../src/handlers/templates';
import { prisma } from '../../src/utils/prisma';

jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    resumeTemplate: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
    systemSetting: {
      findMany: jest.fn(),
    },
    subscriptionPlan: {
      findMany: jest.fn(),
    },
  },
}));

const mockedTemplateFindMany = prisma.resumeTemplate.findMany as jest.Mock;
const mockedTemplateFindFirst = prisma.resumeTemplate.findFirst as jest.Mock;
const mockedSettingFindMany = prisma.systemSetting.findMany as jest.Mock;
const mockedPlanFindMany = prisma.subscriptionPlan.findMany as jest.Mock;

describe('Public Templates & Config Handler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('GET /templates returns active templates with cache header', async () => {
    mockedTemplateFindMany.mockResolvedValueOnce([
      {
        id: 't1',
        slug: 'professional',
        name: 'Professional',
        engineType: 'builtin',
        isActive: true,
        sortOrder: 1,
      },
    ]);

    const res = await request(app).get('/templates');
    expect(res.status).toBe(200);
    expect(res.body.templates).toHaveLength(1);
    expect(res.body.templates[0].slug).toBe('professional');
    expect(res.headers['cache-control']).toContain('max-age=60');
  });

  it('GET /templates?category=modern filters by category', async () => {
    mockedTemplateFindMany.mockResolvedValueOnce([]);

    const res = await request(app).get('/templates?category=modern');
    expect(res.status).toBe(200);
    expect(mockedTemplateFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isActive: true, category: 'modern' },
      })
    );
  });

  it('GET /templates/:slug returns template when found', async () => {
    mockedTemplateFindFirst.mockResolvedValueOnce({
      id: 't2',
      slug: 'classic',
      name: 'Classic',
      engineType: 'builtin',
      isActive: true,
    });

    const res = await request(app).get('/templates/classic');
    expect(res.status).toBe(200);
    expect(res.body.template.slug).toBe('classic');
  });

  it('GET /templates/:slug returns 404 when not found', async () => {
    mockedTemplateFindFirst.mockResolvedValueOnce(null);

    const res = await request(app).get('/templates/nonexistent');
    expect(res.status).toBe(404);
  });

  it('GET /config/public returns public settings map and active plans', async () => {
    mockedSettingFindMany.mockResolvedValueOnce([
      { key: 'maintenance_mode', value: false },
      { key: 'billing_enabled', value: false },
    ]);
    mockedPlanFindMany.mockResolvedValueOnce([
      {
        id: 'p1',
        slug: 'free',
        name: 'Free',
        description: 'Free tier',
        priceMonthly: '0.00',
        priceYearly: '0.00',
        currency: 'USD',
        features: ['Up to 5 resumes'],
        limits: { maxResumes: 5 },
        sortOrder: 1,
      },
    ]);

    const res = await request(app).get('/config/public');
    expect(res.status).toBe(200);
    expect(res.body.settings).toEqual({
      maintenance_mode: false,
      billing_enabled: false,
    });
    expect(res.body.plans).toHaveLength(1);
    expect(res.body.plans[0].priceMonthly).toBe(0);
  });
});
