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
import { AiImportQuotaService } from '../../src/services/parser/ai-quota.service';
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
        preferences: { aiImportUsage: { count: 1 } },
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

  describe('Hybrid triggering, 3-use free quota, and graceful fallback', () => {
    it('skips AI when deterministic confidence >= 75 and forceAi is false (does not burn quota)', async () => {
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

      const cleanResume = `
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

      const result = await service.parse({ rawText: cleanResume }, 'user-free-3');

      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.meta.aiAvailable).toBe(true);
      expect(result.meta.aiEnhanced).toBe(false);
      expect(result.meta.aiQuota).toEqual({ used: 0, limit: 3, remaining: 3 });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('blocks AI after 3 free-tier uses and returns deterministic result with warning', async () => {
      const fetchMock = jest.fn();
      global.fetch = fetchMock as unknown as typeof fetch;

      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        subscriptionTier: 'free',
        role: 'user',
        preferences: { aiImportUsage: { count: 3 } },
      });

      const enhancer = new CloudflareAiResumeEnhancer({
        accountId: 'cf-acc',
        apiToken: 'cf-tok',
      });
      const service = new ResumeParserService(enhancer, new AiImportQuotaService());
      const doc = makeMinimalDoc('Messy resume');

      const result = await service.parseExtractedDocument(doc, 'txt', 'messy.txt', {
        forceAi: true,
        userId: 'user-free-capped',
      });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.meta.aiEnhanced).toBe(false);
      expect(result.meta.aiQuota).toEqual({ used: 3, limit: 3, remaining: 0 });
      expect(result.meta.warnings).toEqual(
        expect.arrayContaining([expect.stringContaining('used all 3 free AI-enhanced parses')])
      );
    });

    it('falls back cleanly to deterministic result on HTTP 429 without burning quota', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: false,
        status: 429,
        text: async () => 'Daily neuron quota exceeded',
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        subscriptionTier: 'free',
        role: 'user',
        preferences: { aiImportUsage: { count: 1 } },
      });

      const enhancer = new CloudflareAiResumeEnhancer({
        accountId: 'cf-acc',
        apiToken: 'cf-tok',
      });
      const service = new ResumeParserService(enhancer, new AiImportQuotaService());
      const doc = makeMinimalDoc('Messy resume');

      const result = await service.parseExtractedDocument(doc, 'txt', 'messy.txt', {
        forceAi: true,
        userId: 'user-free-429',
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result.meta.aiEnhanced).toBe(false);
      expect(result.meta.aiQuota).toEqual({ used: 1, limit: 3, remaining: 2 });
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(result.meta.warnings).toEqual(
        expect.arrayContaining([expect.stringContaining('temporarily unavailable')])
      );
    });
  });
});
