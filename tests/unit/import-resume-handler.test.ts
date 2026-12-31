jest.mock('unpdf', () => ({
  getDocumentProxy: jest.fn(),
  extractLinkItems: jest.fn(),
}));

const mockEnhancer = {
  provider: 'none' as 'none' | 'cloudflare',
  isEnabled: jest.fn(() => false),
  enhance: jest.fn(),
};

jest.mock('../../src/services/parser/ai-enhancer.service', () => ({
  createAiResumeEnhancer: jest.fn(() => mockEnhancer),
}));

jest.mock('../../src/utils/supabase', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(),
    },
  },
  supabaseAdmin: {},
}));

jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    subscriptionPlan: {
      findUnique: jest.fn(),
    },
  },
}));

import request from 'supertest';
import { app } from '../../src/handlers/import-resume';
import { supabase } from '../../src/utils/supabase';
import { prisma } from '../../src/utils/prisma';

const SAMPLE_RESUME_TEXT = [
  'Priya Nair',
  'Backend Software Engineer',
  'priya.nair@example.com | +1 (408) 555-0142 | San Jose, CA',
  '',
  'WORK EXPERIENCE',
  'Backend Engineer | FinScale Inc | Jan 2021 - Present',
  '• Built Go and PostgreSQL payment pipelines processing $50M/month.',
  '',
  'SKILLS',
  'Go, TypeScript, PostgreSQL, Docker, AWS',
].join('\n');

describe('import-resume Lambda handler (POST /resumes/parse)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockEnhancer.provider = 'none';
    mockEnhancer.isEnabled.mockReturnValue(false);
    mockEnhancer.enhance.mockReset();
    (prisma.subscriptionPlan.findUnique as jest.Mock).mockResolvedValue(null);
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app)
      .post('/resumes/parse')
      .send({ rawText: 'John Doe\njohn@example.com' });

    expect(res.status).toBe(401);
  });

  it('returns 400 validation error when neither contentBase64 nor rawText is provided', async () => {
    (supabase.auth.getUser as jest.Mock).mockResolvedValue({
      data: {
        user: {
          id: 'user-1',
          email: 'test@example.com',
          email_confirmed_at: '2026-01-01T00:00:00Z',
        },
      },
      error: null,
    });
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: 'user-1',
      email: 'test@example.com',
      role: 'user',
      isSuspended: false,
    });

    const res = await request(app)
      .post('/resumes/parse')
      .set('Authorization', 'Bearer valid-token')
      .send({});

    expect(res.status).toBe(400);
  });

  it('parses pasted resume text deterministically when AI provider is disabled', async () => {
    (supabase.auth.getUser as jest.Mock).mockResolvedValue({
      data: {
        user: {
          id: 'user-1',
          email: 'test@example.com',
          email_confirmed_at: '2026-01-01T00:00:00Z',
        },
      },
      error: null,
    });
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: 'user-1',
      email: 'test@example.com',
      role: 'user',
      isSuspended: false,
    });

    const res = await request(app)
      .post('/resumes/parse')
      .set('Authorization', 'Bearer valid-token')
      .send({ rawText: SAMPLE_RESUME_TEXT });

    expect(res.status).toBe(200);
    expect(res.body.data.content.personalInfo.fullName).toBe('Priya Nair');
    expect(res.body.data.content.personalInfo.email).toBe('priya.nair@example.com');
    expect(res.body.data.content.experience).toHaveLength(1);
    expect(res.body.data.content.skills.length).toBeGreaterThanOrEqual(4);
    expect(res.body.data.meta.overallConfidence).toBeGreaterThanOrEqual(75);
    expect(res.body.data.meta.aiEnhanced).toBe(false);
    expect(mockEnhancer.enhance).not.toHaveBeenCalled();
  });

  it('runs AI enhancement by default on POST /resumes/parse when AI provider is enabled', async () => {
    mockEnhancer.provider = 'cloudflare';
    mockEnhancer.isEnabled.mockReturnValue(true);
    mockEnhancer.enhance.mockImplementation(async (_doc, deterministic) => ({
      ...deterministic,
      meta: {
        ...deterministic.meta,
        aiEnhanced: true,
        aiAvailable: true,
        aiProvider: 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fast',
      },
    }));

    (supabase.auth.getUser as jest.Mock).mockResolvedValue({
      data: {
        user: {
          id: 'user-1',
          email: 'test@example.com',
          email_confirmed_at: '2026-01-01T00:00:00Z',
        },
      },
      error: null,
    });
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: 'user-1',
      email: 'test@example.com',
      role: 'user',
      isSuspended: false,
      subscriptionTier: 'free',
      preferences: {},
    });
    (prisma.user.update as jest.Mock).mockResolvedValue({});

    const res = await request(app)
      .post('/resumes/parse')
      .set('Authorization', 'Bearer valid-token')
      .send({ rawText: SAMPLE_RESUME_TEXT });

    expect(res.status).toBe(200);
    expect(mockEnhancer.enhance).toHaveBeenCalledTimes(1);
    expect(res.body.data.meta.aiEnhanced).toBe(true);
    expect(res.body.data.meta.aiQuota).toEqual({ used: 1, limit: 3, remaining: 2 });
  });
});
