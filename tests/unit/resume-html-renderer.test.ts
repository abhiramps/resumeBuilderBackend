import request from 'supertest';
import { ResumeHtmlRendererService } from '../../src/services/resume-html-renderer.service';

jest.mock('../../src/services/pdf.service', () => ({
  PdfService: {
    generatePdf: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.4 mock-pdf')),
  },
}));

jest.mock('../../src/utils/supabase', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(),
    },
  },
  supabaseAdmin: {
    auth: {
      admin: {
        signOut: jest.fn(),
      },
    },
  },
  createStatelessSupabaseClient: jest.fn(),
}));

jest.mock('../../src/utils/prisma', () => ({
  prisma: {
    resume: {
      findFirst: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    resumeTemplate: {
      findFirst: jest.fn(),
    },
    user: {
      update: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn().mockResolvedValue({ role: 'user', isActive: true }),
    },
  },
}));

import { app as exportApp } from '../../src/handlers/export';
import { PdfService } from '../../src/services/pdf.service';
import { prisma } from '../../src/utils/prisma';
import { supabase } from '../../src/utils/supabase';
import { evictToken } from '../../src/middleware/auth.middleware';

describe('ResumeHtmlRendererService (Server-side Blueprint Renderer)', () => {
  it('renders single-column blueprint with personal info, summary, experience, skills, education, and sectionOrder', () => {
    const { html, css } = ResumeHtmlRendererService.render(
      {
        personalInfo: {
          fullName: 'Alex Rivera',
          title: 'Staff Android Engineer',
          email: 'alex@example.com',
          phone: '+1 555-0100',
          location: 'Bengaluru, IN',
          linkedin: 'https://linkedin.com/in/alexrivera',
        },
        summary: 'Builds 120Hz mobile apps.',
        experience: [
          {
            id: 'exp-1',
            jobTitle: 'Staff Engineer',
            company: 'Acme Corp',
            location: 'Remote',
            startDate: '2023-01',
            current: true,
            description: 'Led Kotlin Multiplatform architecture.',
            achievements: ['Reduced cold start by 42%'],
          },
        ],
        skills: [
          { id: 'sk-1', name: 'Kotlin', category: 'Languages' },
          { id: 'sk-2', name: 'Jetpack Compose', category: 'Mobile' },
        ],
        education: [
          {
            id: 'ed-1',
            degree: 'B.Tech Computer Science',
            institution: 'IIT Madras',
            location: 'Chennai',
            startDate: '2016',
            endDate: '2020',
            gpa: '9.1',
          },
        ],
        sectionOrder: [
          { id: 'sec-sum', type: 'summary', title: 'Summary', enabled: true, order: 0 },
          { id: 'sec-sk', type: 'skills', title: 'Core Skills', enabled: true, order: 1 },
          { id: 'sec-exp', type: 'experience', title: 'Experience', enabled: true, order: 2 },
          { id: 'sec-ed', type: 'education', title: 'Education', enabled: false, order: 3 },
        ],
      },
      {
        layout: { type: 'single-column', maxWidth: 816, sectionSpacing: 14 },
        header: {
          style: 'classic',
          alignment: 'left',
          showBottomBorder: true,
          nameTransform: 'uppercase',
          contactSeparator: 'pipe',
        },
        typography: {
          fontFamily: 'Inter, Arimo, sans-serif',
          nameSize: 22,
          titleSize: 12,
          sectionHeaderSize: 11,
          bodySize: 10,
          lineHeight: 1.4,
        },
        colors: {
          primary: '#5742CE',
          secondary: '#58657D',
          text: '#182139',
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
      }
    );

    expect(html).toContain('Alex Rivera');
    expect(html).toContain('Staff Android Engineer');
    expect(html).toContain('Reduced cold start by 42%');
    expect(html).toContain('Core Skills');
    // Respects sectionOrder: Core Skills rendered before Experience
    expect(html.indexOf('Core Skills')).toBeLessThan(html.indexOf('Experience'));
    // Respects enabled: false -> Education omitted
    expect(html).not.toContain('IIT Madras');
    expect(css).toContain('#5742CE');
    expect(css).toContain('@page');
  });

  it('renders two-column-left layout with sidebar sections separated from main column', () => {
    const { html, css } = ResumeHtmlRendererService.render(
      {
        personalInfo: { fullName: 'Sam Patel', email: 'sam@example.com' },
        summary: 'Backend systems engineer.',
        skills: [{ id: 's1', name: 'TypeScript', category: 'Core' }],
        experience: [
          {
            id: 'e1',
            position: 'Senior SWE',
            company: 'CloudCo',
            startDate: '2022',
            current: true,
            description: 'Scaled serverless APIs.',
          },
        ],
      },
      {
        layout: {
          type: 'two-column-left',
          sidebarWidth: '30%',
          sidebarSections: ['skills'],
          maxWidth: 816,
          sectionSpacing: 16,
        },
      }
    );

    expect(html).toContain('rb-two-col');
    expect(html).toContain('rb-sidebar');
    expect(html).toContain('TypeScript');
    expect(css).toContain('30%');
  });

  it('strictly escapes HTML and script tags across all fields to prevent XSS in Chromium', () => {
    const { html } = ResumeHtmlRendererService.render(
      {
        personalInfo: {
          fullName: '<script>alert("xss")</script>',
          title: 'Lead & Architect',
          email: 'test@example.com',
        },
        summary: '<img src=x onerror=alert(1)>',
        experience: [
          {
            id: 'e1',
            jobTitle: '<b>Hacker</b>',
            company: 'Evil & Co',
            startDate: '2024',
            current: true,
            description: 'Normal desc',
            achievements: ['<svg onload=alert(2)>'],
          },
        ],
      },
      undefined
    );

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img ');
    expect(html).not.toContain('<svg ');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).toContain('Lead &amp; Architect');
    expect(html).toContain('&lt;svg onload=alert(2)&gt;');
  });

  it('falls back cleanly when content or blueprint is empty', () => {
    const { html, css } = ResumeHtmlRendererService.render({}, undefined, 'Empty Resume');
    expect(html).toContain('rb-page');
    expect(css).toContain('@page');
  });
});

describe('POST /resumes/:id/export-pdf route', () => {
  const token = 'export-pdf-valid-token';

  beforeEach(() => {
    jest.clearAllMocks();
    evictToken(token);
    (supabase.auth.getUser as jest.Mock).mockResolvedValue({
      data: {
        user: {
          id: 'user-pdf-1',
          email: 'pdf@example.com',
          email_confirmed_at: '2026-12-31T00:00:00Z',
        },
      },
      error: null,
    });
  });

  it('returns 404 when resume does not exist or belongs to another user', async () => {
    (prisma.resume.findFirst as jest.Mock).mockResolvedValueOnce(null);

    const res = await request(exportApp)
      .post('/resumes/missing-id/export-pdf')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(PdfService.generatePdf).not.toHaveBeenCalled();
  });

  it('renders resume using TemplateBlueprint and returns application/pdf binary', async () => {
    (prisma.resume.findFirst as jest.Mock).mockResolvedValueOnce({
      id: 'res-pdf-1',
      userId: 'user-pdf-1',
      title: 'Staff Android Resume',
      templateId: 'modern',
      content: {
        personalInfo: { fullName: 'Alex Rivera', email: 'alex@example.com' },
        summary: 'Native Kotlin engineer.',
      },
    });
    (prisma.resumeTemplate.findFirst as jest.Mock).mockResolvedValueOnce({
      config: { colors: { primary: '#5742CE' } },
    });

    const res = await request(exportApp)
      .post('/resumes/res-pdf-1/export-pdf')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['content-disposition']).toContain('Staff_Android_Resume.pdf');
    expect(PdfService.generatePdf).toHaveBeenCalledWith(
      expect.stringContaining('Alex Rivera'),
      expect.stringContaining('#5742CE'),
      'Staff Android Resume'
    );
  });
});
