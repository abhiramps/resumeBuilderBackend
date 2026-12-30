jest.mock('unpdf', () => ({
  getDocumentProxy: jest.fn(),
  extractLinkItems: jest.fn(),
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

import { prisma } from '../../src/utils/prisma';
import {
  CloudflareAiResumeEnhancer,
  OpenAiCompatibleResumeEnhancer,
} from '../../src/services/parser/ai-enhancer.service';
import { extractJsonFromLlmText } from '../../src/services/parser/ai-normalizer';
import {
  AiImportQuotaService,
  currentImportPeriod,
} from '../../src/services/parser/ai-quota.service';
import { ResumeParserService } from '../../src/services/parser/resume-parser.service';
import { ParsedDocument } from '../../src/types/parser.types';

const SAMPLE_AI_JSON = {
  personalInfo: {
    fullName: 'Hormese Johnson',
    title: 'Senior React Developer',
    email: 'hormese@example.com',
    phone: '(+91) 8078041997',
    location: 'Kochi, India',
  },
  summary: 'Frontend engineer specializing in React, TypeScript, and Redux.',
  experience: [
    {
      jobTitle: 'Senior Software Engineer',
      company: 'Aspire Systems',
      location: 'Kochi',
      startDate: 'June 2021',
      endDate: 'Present',
      current: true,
      description: 'Built enterprise insurance dashboards.',
      achievements: ['Led React + Redux architecture', 'Wrote Jest unit tests'],
    },
  ],
  education: [
    {
      degree: 'B.Tech in Computer Science',
      institution: 'Kerala Technological University',
      startDate: '2016',
      endDate: 'Jan 2020',
    },
  ],
  skills: [
    { name: 'React', category: '' },
    { name: 'TypeScript', category: 'Languages', level: 'expert' },
    'PostgreSQL',
  ],
  projects: [
    {
      name: 'Client Manager',
      description: 'Insurance policy portal',
      techStack: ['React', 'Redux'],
      startDate: '2022-01',
      current: true,
      achievements: ['Improved load speed by 40%'],
    },
  ],
  certifications: [
    {
      name: 'MEARN Stack Development',
      issuer: 'Luminar Technolabs',
      issueDate: '2020',
    },
  ],
};

function makeMinimalDoc(rawText: string, hyperlinks: string[] = []): ParsedDocument {
  return {
    pageCount: 1,
    layoutType: 'single-column',
    isScannedPdf: false,
    rawText,
    hyperlinks,
    lines: rawText.split('\n').map((text, idx) => ({
      text,
      items: [],
      page: 1,
      x: 0,
      y: 700 - idx * 14,
      width: text.length * 6,
      height: 11,
      maxFontSize: idx === 0 ? 18 : 10.5,
      isBold: idx === 0,
      isItalic: false,
      isAllCaps: false,
      isBullet: false,
      indent: 0,
      gapAbove: 4,
      column: 0,
      links: [],
    })),
  };
}

describe('Phase 2: AI Resume Enhancer & Free-Tier Quota', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.subscriptionPlan.findUnique as jest.Mock).mockResolvedValue(null);
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  describe('extractJsonFromLlmText', () => {
    it('extracts JSON from markdown code fences and surrounding prose', () => {
      const fenced = 'Here is the extracted JSON:\n```json\n{"summary": "Hello"}\n```';
      expect(extractJsonFromLlmText(fenced)).toEqual({ summary: 'Hello' });

      const wrapped = 'Sure! {"personalInfo": {"fullName": "Jane Doe"}} Hope that helps.';
      expect(extractJsonFromLlmText(wrapped)).toEqual({ personalInfo: { fullName: 'Jane Doe' } });
    });

    it('throws on non-JSON output', () => {
      expect(() => extractJsonFromLlmText('Sorry, I cannot parse this.')).toThrow();
    });
  });

  describe('Cloudflare Workers AI adapter', () => {
    it('calls Cloudflare Workers AI, normalizes schema, preserves PDF links, and enforces default titles & order', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: { response: JSON.stringify(SAMPLE_AI_JSON) },
        }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        subscriptionTier: 'free',
        role: 'user',
        preferences: {},
      });
      (prisma.user.update as jest.Mock).mockResolvedValue({});

      const enhancer = new CloudflareAiResumeEnhancer({
        accountId: 'cf-acc-123',
        apiToken: 'cf-token-xyz',
        model: '@cf/meta/llama-3.1-8b-instruct-fast',
      });
      const service = new ResumeParserService(enhancer, new AiImportQuotaService());

      // Low-confidence unstructured doc with hidden PDF LinkedIn/GitHub link annotations
      const doc = makeMinimalDoc('Unstructured messy resume text with minimal signals', [
        'https://linkedin.com/in/hormese',
        'https://github.com/hormese',
      ]);

      const result = await service.parseExtractedDocument(doc, 'pdf', 'messy.pdf', {
        userId: 'user-free-1',
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe(
        'https://api.cloudflare.com/client/v4/accounts/cf-acc-123/ai/run/@cf/meta/llama-3.1-8b-instruct-fast'
      );
      expect(result.meta.aiEnhanced).toBe(true);
      expect(result.meta.aiAvailable).toBe(true);
      expect(result.meta.aiProvider).toBe('cloudflare:@cf/meta/llama-3.1-8b-instruct-fast');
      expect(result.meta.aiQuota).toEqual({ used: 1, limit: 3, remaining: 2 });

      // Preserved hidden PDF hyperlinks even though AI JSON didn't include them!
      expect(result.content.personalInfo.linkedin).toBe('https://linkedin.com/in/hormese');
      expect(result.content.personalInfo.github).toBe('https://github.com/hormese');

      // Dates normalized to YYYY-MM
      expect(result.content.experience[0].startDate).toBe('2021-06');
      expect(result.content.experience[0].current).toBe(true);
      expect(result.content.education[0].endDate).toBe('2020-01');

      // Skills auto-categorized
      const reactSkill = result.content.skills.find((s) => s.name === 'React');
      const pgSkill = result.content.skills.find((s) => s.name === 'PostgreSQL');
      expect(reactSkill?.category).toBe('Frontend');
      expect(pgSkill?.category).toBe('Databases');

      // Canonical default section titles & canonical default order
      expect(result.content.sectionOrder.map((s) => s.title)).toEqual([
        'Professional Summary',
        'Technical Skills',
        'Work Experience',
        'Projects',
        'Education',
        'Certifications',
      ]);
    });
  });

  describe('OpenAI-compatible adapter (Groq / Ollama / HF Space)', () => {
    it('calls /chat/completions and normalizes fenced JSON cleanly', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: '```json\n' + JSON.stringify(SAMPLE_AI_JSON) + '\n```',
              },
            },
          ],
        }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        subscriptionTier: 'free',
        role: 'user',
        preferences: { aiImportUsage: { period: currentImportPeriod(), count: 1 } },
      });
      (prisma.user.update as jest.Mock).mockResolvedValue({});

      const enhancer = new OpenAiCompatibleResumeEnhancer({
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: 'gsk_test',
        model: 'llama-3.1-8b-instant',
      });
      const service = new ResumeParserService(enhancer, new AiImportQuotaService());
      const doc = makeMinimalDoc('Messy resume');

      const result = await service.parseExtractedDocument(doc, 'txt', 'messy.txt', {
        userId: 'user-free-2',
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe('https://api.groq.com/openai/v1/chat/completions');
      expect(result.meta.aiEnhanced).toBe(true);
      expect(result.meta.aiQuota).toEqual({ used: 2, limit: 3, remaining: 1 });
    });
  });

  describe('Default AI enhancement, 3-use free quota, and graceful fallback', () => {
    const CLEAN_RESUME_TEXT = `
Jane Doe
Senior Software Engineer
jane@example.com | +1 415 555 0199 | San Francisco, CA

SUMMARY
Experienced full-stack engineer building cloud web applications.

EXPERIENCE
Senior Engineer | Acme Corp | Jan 2021 - Present
• Built scalable APIs in Node.js and PostgreSQL.

SKILLS
TypeScript, React, Node.js, PostgreSQL, AWS

EDUCATION
B.S. Computer Science | Stanford University | 2016 - 2020
    `.trim();

    it('runs AI by default even when deterministic confidence >= 75 and increments quota', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: { response: JSON.stringify(SAMPLE_AI_JSON) },
        }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        subscriptionTier: 'free',
        role: 'user',
        preferences: {},
      });
      (prisma.user.update as jest.Mock).mockResolvedValue({});

      const enhancer = new CloudflareAiResumeEnhancer({
        accountId: 'cf-acc',
        apiToken: 'cf-tok',
      });
      const service = new ResumeParserService(enhancer, new AiImportQuotaService());

      const result = await service.parse({ rawText: CLEAN_RESUME_TEXT }, 'user-free-3');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result.meta.aiAvailable).toBe(true);
      expect(result.meta.aiEnhanced).toBe(true);
      expect(result.meta.aiFallbackReason).toBeUndefined();
      expect(result.meta.aiQuota).toEqual({ used: 1, limit: 3, remaining: 2 });
      expect(prisma.user.update).toHaveBeenCalledTimes(1);
    });

    it('skips AI when skipAi is explicitly true (does not burn quota)', async () => {
      const fetchMock = jest.fn();
      global.fetch = fetchMock as unknown as typeof fetch;

      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        subscriptionTier: 'free',
        role: 'user',
        preferences: {},
      });

      const enhancer = new CloudflareAiResumeEnhancer({
        accountId: 'cf-acc',
        apiToken: 'cf-tok',
      });
      const service = new ResumeParserService(enhancer, new AiImportQuotaService());

      const result = await service.parse(
        { rawText: CLEAN_RESUME_TEXT, skipAi: true },
        'user-free-skip'
      );

      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.meta.aiAvailable).toBe(true);
      expect(result.meta.aiEnhanced).toBe(false);
      expect(result.meta.aiFallbackReason).toBeUndefined();
      expect(result.meta.aiQuota).toEqual({ used: 0, limit: 3, remaining: 3 });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('bypasses AI and does not burn quota for JSON imports', async () => {
      const fetchMock = jest.fn();
      global.fetch = fetchMock as unknown as typeof fetch;

      const enhancer = new CloudflareAiResumeEnhancer({
        accountId: 'cf-acc',
        apiToken: 'cf-tok',
      });
      const service = new ResumeParserService(enhancer, new AiImportQuotaService());

      const jsonResume = JSON.stringify({
        personalInfo: {
          fullName: 'Jane Doe',
          email: 'jane@example.com',
        },
        summary: 'Backend engineer',
      });

      const result = await service.parse(
        { rawText: jsonResume, fileName: 'resume.json' },
        'user-free-json'
      );

      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.meta.fileType).toBe('json');
      expect(result.meta.aiEnhanced).toBe(false);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('blocks AI on default parse after 3 free-tier uses and returns deterministic result with quota_exceeded reason', async () => {
      const fetchMock = jest.fn();
      global.fetch = fetchMock as unknown as typeof fetch;

      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        subscriptionTier: 'free',
        role: 'user',
        preferences: { aiImportUsage: { period: currentImportPeriod(), count: 3 } },
      });

      const enhancer = new CloudflareAiResumeEnhancer({
        accountId: 'cf-acc',
        apiToken: 'cf-tok',
      });
      const service = new ResumeParserService(enhancer, new AiImportQuotaService());
      const doc = makeMinimalDoc('Messy resume');

      const result = await service.parseExtractedDocument(doc, 'txt', 'messy.txt', {
        userId: 'user-free-capped',
      });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.meta.aiEnhanced).toBe(false);
      expect(result.meta.aiFallbackReason).toBe('quota_exceeded');
      expect(result.meta.aiQuota).toEqual({ used: 3, limit: 3, remaining: 0 });
      expect(result.meta.warnings).toEqual(
        expect.arrayContaining([expect.stringContaining('used all 3 free AI-enhanced parses')])
      );
    });

    it('falls back cleanly to deterministic result on HTTP 429 during default parse without burning quota', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: false,
        status: 429,
        text: async () => 'Daily neuron quota exceeded',
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        subscriptionTier: 'free',
        role: 'user',
        preferences: { aiImportUsage: { period: currentImportPeriod(), count: 1 } },
      });

      const enhancer = new CloudflareAiResumeEnhancer({
        accountId: 'cf-acc',
        apiToken: 'cf-tok',
      });
      const service = new ResumeParserService(enhancer, new AiImportQuotaService());
      const doc = makeMinimalDoc('Messy resume');

      const result = await service.parseExtractedDocument(doc, 'txt', 'messy.txt', {
        userId: 'user-free-429',
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result.meta.aiEnhanced).toBe(false);
      expect(result.meta.aiFallbackReason).toBe('ai_error');
      expect(result.meta.aiQuota).toEqual({ used: 1, limit: 3, remaining: 2 });
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(result.meta.warnings).toEqual(
        expect.arrayContaining([expect.stringContaining('temporarily unavailable')])
      );
    });
  });

  describe('AI normalizer post-processing safeguards', () => {
    it('strips programming languages from additionalInfo and drops duplicate CORE TECHNICAL SKILLS custom section', async () => {
      const aiWithDuplicates = {
        ...SAMPLE_AI_JSON,
        skills: [
          { name: 'React.js', category: 'Frontend' },
          { name: 'Next.js', category: 'Frontend' },
          { name: 'TypeScript', category: 'Languages' },
          { name: 'JavaScript (ES6+)', category: 'Languages' },
          { name: 'Node.js', category: 'Backend' },
        ],
        additionalInfo: [{ title: 'Languages', content: ['TypeScript', 'JavaScript (ES6+)'] }],
        customSections: [
          {
            title: 'CORE TECHNICAL SKILLS',
            content:
              'Frontend: React.js, Next.js\nBackend: Node.js\nLanguages: TypeScript, JavaScript (ES6+)',
          },
          {
            title: 'Security Clearance',
            content: 'Active Secret Clearance (2024)',
          },
        ],
      };

      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: { response: JSON.stringify(aiWithDuplicates) },
        }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        subscriptionTier: 'free',
        role: 'user',
        preferences: {},
      });
      (prisma.user.update as jest.Mock).mockResolvedValue({});

      const enhancer = new CloudflareAiResumeEnhancer({
        accountId: 'cf-acc',
        apiToken: 'cf-tok',
      });
      const service = new ResumeParserService(enhancer, new AiImportQuotaService());
      const result = await service.parseExtractedDocument(
        makeMinimalDoc('Messy resume'),
        'pdf',
        'hormese.pdf',
        { forceAi: true, userId: 'user-dedupe-1' }
      );

      // Programming languages must NOT appear in Additional Information
      expect(result.content.additionalInfo).toEqual([]);
      expect(result.content.sectionOrder.find((s) => s.type === 'additional-info')).toBeUndefined();

      // Duplicate CORE TECHNICAL SKILLS custom section must be dropped, while genuine custom section stays
      expect(result.content.customSections).toHaveLength(1);
      expect(result.content.customSections[0].title).toBe('Security Clearance');
    });

    it('preserves real spoken languages in additionalInfo while filtering out programming languages', async () => {
      const aiWithMixedLanguages = {
        ...SAMPLE_AI_JSON,
        additionalInfo: [
          { title: 'Languages', content: ['English (Fluent)', 'TypeScript', 'Malayalam (Native)'] },
        ],
      };

      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: { response: JSON.stringify(aiWithMixedLanguages) },
        }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        subscriptionTier: 'free',
        role: 'user',
        preferences: {},
      });
      (prisma.user.update as jest.Mock).mockResolvedValue({});

      const enhancer = new CloudflareAiResumeEnhancer({
        accountId: 'cf-acc',
        apiToken: 'cf-tok',
      });
      const service = new ResumeParserService(enhancer, new AiImportQuotaService());
      const result = await service.parseExtractedDocument(
        makeMinimalDoc('Messy resume'),
        'pdf',
        'hormese.pdf',
        { forceAi: true, userId: 'user-dedupe-2' }
      );

      expect(result.content.additionalInfo).toHaveLength(1);
      expect(result.content.additionalInfo[0].content).toEqual([
        'English (Fluent)',
        'Malayalam (Native)',
      ]);
    });

    it('splits merged mega-bullet strings in experience and project achievements so import validation passes', async () => {
      const mergedBullets = [
        'Developed and maintained responsive, cross-device web applications using React.js and Redux Toolkit, serving as the primary front-end engineer across production releases.',
        'Developed and maintained scalable backend APIs and server-side functionality using Node.js and Express.js, supporting seamless integration with React.js front-end applications.',
        'Built a library of 10+ reusable React components adopted across multiple projects, reducing duplicate code and cutting new-feature development time by an estimated 70-80%.',
        'Wrote unit and integration tests with Jest and React Testing Library, increasing component test coverage to 80% and reducing production defects.',
      ].join(' ');

      expect(mergedBullets.length).toBeGreaterThan(500);

      const aiWithMergedBullets = {
        ...SAMPLE_AI_JSON,
        experience: [
          {
            ...SAMPLE_AI_JSON.experience[0],
            description: '',
            achievements: [mergedBullets],
          },
        ],
        projects: [
          {
            ...SAMPLE_AI_JSON.projects[0],
            achievements: [mergedBullets],
          },
        ],
      };

      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: { response: JSON.stringify(aiWithMergedBullets) },
        }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        subscriptionTier: 'free',
        role: 'user',
        preferences: {},
      });
      (prisma.user.update as jest.Mock).mockResolvedValue({});

      const enhancer = new CloudflareAiResumeEnhancer({
        accountId: 'cf-acc',
        apiToken: 'cf-tok',
      });
      const service = new ResumeParserService(enhancer, new AiImportQuotaService());
      const result = await service.parseExtractedDocument(
        makeMinimalDoc('Messy resume'),
        'pdf',
        'hormese.pdf',
        { forceAi: true, userId: 'user-split-bullets' }
      );

      expect(result.content.experience[0].achievements).toHaveLength(4);
      expect(result.content.projects[0].achievements).toHaveLength(4);
      for (const b of result.content.experience[0].achievements) {
        expect(b.length).toBeLessThanOrEqual(500);
      }
    });

    it('moves misplaced action-verb bullets out of description and splits merged project bullets under 500 chars', async () => {
      const clientManagerMerged =
        'Implemented reusable, CSS-in-JS-styled components and unit-tested services to ensure UI consistency and reduce regression bugs. Associated with the client team for optimised solutions and design patterns throughout the project assignment. Used React latest updates and hooks for better performance and avoiding memory leaks across the application.';
      const dashboardMerged =
        'Partnered with cross-functional teams to uphold quality standards through the full development lifecycle. Managed application state using React hooks (useState, useEffect, useContext) and Redux in a Next.js application. Converted UI/UX designs from Figma into pixel-perfect, responsive web pages. Implemented form validation, error handling, and loading states to improve user experience. Collaborated with backend developers to integrate APIs and resolve data-related issues.';

      // Both merged strings are under 500 chars — must still split cleanly!
      expect(clientManagerMerged.length).toBeLessThan(500);
      expect(dashboardMerged.length).toBeLessThan(500);

      const aiWithMisplacedDescAndShortMerged = {
        ...SAMPLE_AI_JSON,
        experience: [
          {
            jobTitle: 'Senior React Developer',
            company: 'Aspire Systems',
            location: 'Bengaluru, India',
            startDate: '2021-06',
            current: true,
            description:
              'Developed and maintained responsive, cross-device web applications using React.js and Redux Toolkit. Developed and maintained scalable backend APIs and server-side functionality using Node.js and Express.js.',
            achievements: [
              'Built a library of 10+ reusable React components adopted across multiple projects.',
              'Wrote unit and integration tests with Jest and React Testing Library.',
            ],
          },
        ],
        projects: [
          {
            name: 'Client Manager - Insurance Client Portal',
            description:
              'Built a client-facing portal in React and Redux enabling insurance customers to search and view policy details.',
            techStack: ['React', 'Redux'],
            achievements: [clientManagerMerged],
          },
          {
            name: 'Activity Capture Dashboard',
            description: 'Policy Information Management',
            techStack: ['React.js', 'Next.js', 'Redux'],
            achievements: [dashboardMerged],
          },
          {
            name: 'Migration Initiative',
            description: 'Enterprise policy management platform.',
            techStack: ['Node.js'],
            achievements: ['Led migration to microservices. Resulted in 40% lower latency.'],
          },
        ],
      };

      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: { response: JSON.stringify(aiWithMisplacedDescAndShortMerged) },
        }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        subscriptionTier: 'free',
        role: 'user',
        preferences: {},
      });
      (prisma.user.update as jest.Mock).mockResolvedValue({});

      const enhancer = new CloudflareAiResumeEnhancer({
        accountId: 'cf-acc',
        apiToken: 'cf-tok',
      });
      const service = new ResumeParserService(enhancer, new AiImportQuotaService());
      const result = await service.parseExtractedDocument(
        makeMinimalDoc('Messy resume'),
        'pdf',
        'hormese.pdf',
        { forceAi: true, userId: 'user-bullets-desc' }
      );

      // Experience: 2 action-verb sentences moved out of description -> total 4 separate bullets, description empty
      expect(result.content.experience[0].description).toBe('');
      expect(result.content.experience[0].achievements).toHaveLength(4);
      expect(result.content.experience[0].achievements[0]).toMatch(
        /^Developed and maintained responsive/
      );
      expect(result.content.experience[0].achievements[1]).toMatch(
        /^Developed and maintained scalable/
      );

      // Project 1: 1 action-verb sentence moved out of description + 3 merged bullets split -> 4 bullets, description empty
      expect(result.content.projects[0].description).toBe('');
      expect(result.content.projects[0].achievements).toHaveLength(4);
      expect(result.content.projects[0].achievements[0]).toMatch(/^Built a client-facing portal/);
      expect(result.content.projects[0].achievements[1]).toMatch(/^Implemented reusable/);
      expect(result.content.projects[0].achievements[2]).toMatch(
        /^Associated with the client team/
      );
      expect(result.content.projects[0].achievements[3]).toMatch(/^Used React latest updates/);

      // Project 2: genuine non-verb subtitle stays in description + 5 merged bullets split cleanly
      expect(result.content.projects[1].description).toBe('Policy Information Management');
      expect(result.content.projects[1].achievements).toHaveLength(5);

      // Project 3: genuine noun-phrase description stays, and 2-sentence bullet with non-verb 2nd sentence is NOT falsely split
      expect(result.content.projects[2].description).toBe('Enterprise policy management platform.');
      expect(result.content.projects[2].achievements).toEqual([
        'Led migration to microservices. Resulted in 40% lower latency.',
      ]);
    });
  });
});
