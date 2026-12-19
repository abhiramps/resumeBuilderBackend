jest.mock('unpdf', () => ({
  getDocumentProxy: jest.fn(),
  extractLinkItems: jest.fn(),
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
    },
  },
}));

import request from 'supertest';
import { app } from '../../src/handlers/import-resume';
import { supabase } from '../../src/utils/supabase';
import { prisma } from '../../src/utils/prisma';

describe('import-resume Lambda handler (POST /resumes/parse)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app)
      .post('/resumes/parse')
      .send({ rawText: 'John Doe\njohn@example.com' });

    expect(res.status).toBe(401);
  });

  it('returns 400 validation error when neither contentBase64 nor rawText is provided', async () => {
    (supabase.auth.getUser as jest.Mock).mockResolvedValue({
      data: { user: { id: 'user-1', email: 'test@example.com' } },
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

  it('parses pasted resume text and returns structured ResumeContent with confidence report', async () => {
    (supabase.auth.getUser as jest.Mock).mockResolvedValue({
      data: { user: { id: 'user-1', email: 'test@example.com' } },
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
      .send({
        rawText: [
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
        ].join('\n'),
      });

    expect(res.status).toBe(200);
    expect(res.body.data.content.personalInfo.fullName).toBe('Priya Nair');
    expect(res.body.data.content.personalInfo.email).toBe('priya.nair@example.com');
    expect(res.body.data.content.experience).toHaveLength(1);
    expect(res.body.data.content.skills.length).toBeGreaterThanOrEqual(4);
    expect(res.body.data.meta.overallConfidence).toBeGreaterThanOrEqual(75);
    expect(res.body.data.meta.aiEnhanced).toBe(false);
  });
});
