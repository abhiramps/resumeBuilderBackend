// Mock unpdf (ESM-only) for Jest CJS unit tests; we also test real PDF extraction via esbuild check
jest.mock('unpdf', () => ({
  getDocumentProxy: jest.fn(),
  extractLinkItems: jest.fn(),
}));

import { getDocumentProxy, extractLinkItems } from 'unpdf';
import { extractDateRange, extractSingleDate } from '../../src/services/parser/utils/date.utils';
import {
  matchHeadingToSectionType,
  inferSectionTypeFromContent,
} from '../../src/services/parser/section-classifier';
import { extractTextDocument } from '../../src/services/parser/extractors/txt.extractor';
import { ResumeParserService } from '../../src/services/parser/resume-parser.service';
import { DocumentLine, ParsedDocument } from '../../src/types/parser.types';

function makeLine(text: string, overrides: Partial<DocumentLine> = {}): DocumentLine {
  return {
    text,
    items: [],
    page: 1,
    x: 0,
    y: 700,
    width: text.length * 6,
    height: 11,
    maxFontSize: 10.5,
    isBold: false,
    isItalic: false,
    isAllCaps: text === text.toUpperCase() && /[A-Z]/.test(text),
    isBullet: /^[•\-*]/.test(text.trim()),
    indent: 0,
    gapAbove: 4,
    column: 0,
    links: [],
    ...overrides,
  };
}

describe('Deterministic Resume Parser Engine', () => {
  const noopEnhancer = {
    provider: 'none' as const,
    isEnabled: () => false,
    enhance: async (_doc: ParsedDocument, det: Awaited<ReturnType<ResumeParserService['parse']>>) =>
      det,
  };
  const parserService = new ResumeParserService(noopEnhancer);

  describe('Date normalization utilities', () => {
    it('normalizes Month Year - Present ranges to YYYY-MM and current=true', () => {
      const range = extractDateRange('Senior Engineer | Jan 2022 - Present');
      expect(range).not.toBeNull();
      expect(range?.startDate).toBe('2022-01');
      expect(range?.endDate).toBeUndefined();
      expect(range?.current).toBe(true);
      expect(range?.defaultedMonth).toBe(false);
    });

    it('handles numeric slash dates, short apostrophe years, and year-only ranges', () => {
      expect(extractDateRange('03/2020 – 11/2022')).toMatchObject({
        startDate: '2020-03',
        endDate: '2022-11',
        current: false,
      });

      expect(extractDateRange("Sep '21 - Mar '23")).toMatchObject({
        startDate: '2021-09',
        endDate: '2023-03',
        current: false,
      });

      expect(extractDateRange('2018 - 2022')).toMatchObject({
        startDate: '2018-01',
        endDate: '2022-01',
        current: false,
        defaultedMonth: true,
      });

      expect(extractSingleDate('Expected May 2026')).toMatchObject({
        date: '2026-05',
        defaultedMonth: false,
      });
    });
  });

  describe('Multi-signal section heading & content classification', () => {
    it('matches standard and creative non-exact heading aliases', () => {
      expect(matchHeadingToSectionType("Where I've Worked").type).toBe('experience');
      expect(matchHeadingToSectionType('Career Trajectory').type).toBe('experience');
      expect(matchHeadingToSectionType('My Toolbox').type).toBe('skills');
      expect(matchHeadingToSectionType('Technical Arsenal').type).toBe('skills');
      expect(matchHeadingToSectionType('Academic Credentials').type).toBe('education');
      expect(matchHeadingToSectionType('Selected Works').type).toBe('projects');
      expect(matchHeadingToSectionType('About Me').type).toBe('summary');
      expect(matchHeadingToSectionType('Licenses & Certifications').type).toBe('certifications');
    });

    it('matches misspelled headings via fuzzy Levenshtein/trigram similarity', () => {
      expect(matchHeadingToSectionType('Experiance').type).toBe('experience');
      expect(matchHeadingToSectionType('Educaton').type).toBe('education');
      expect(matchHeadingToSectionType('Skils').type).toBe('skills');
      expect(matchHeadingToSectionType('Certificats').type).toBe('certifications');
    });

    it('infers section type from body content when heading is completely novel', () => {
      const skillBody = [
        makeLine('Languages: TypeScript, Python, Go, SQL'),
        makeLine('Cloud & Tools: AWS, Docker, Kubernetes, PostgreSQL, Redis, React'),
      ];
      const skillResult = inferSectionTypeFromContent('RANDOM STUFF', skillBody);
      expect(skillResult.type).toBe('skills');
      expect(skillResult.matchReason).toBe('content-inferred');

      const eduBody = [
        makeLine('Bachelor of Science in Computer Science | 2016 - 2020'),
        makeLine('Massachusetts Institute of Technology, Cambridge, MA'),
        makeLine('GPA: 3.9/4.0'),
      ];
      const eduResult = inferSectionTypeFromContent('LEARNING PATH', eduBody);
      expect(eduResult.type).toBe('education');
      expect(eduResult.matchReason).toBe('content-inferred');

      const projBody = [
        makeLine('ResumeBuilder App | https://github.com/jane/resumebuilder'),
        makeLine('Tech Stack: React, TypeScript, Node.js, PostgreSQL'),
        makeLine('• Built an ATS-friendly resume platform serving 5,000+ users'),
      ];
      const projResult = inferSectionTypeFromContent('SIDE HUSTLES', projBody);
      expect(projResult.type).toBe('projects');
      expect(projResult.matchReason).toBe('content-inferred');
    });
  });

  describe('Full resume parsing with creative headings, wrapped bullets, and promotions', () => {
    it('accurately parses all sections from a realistic non-standard-heading resume', async () => {
      const sampleResume = `
AARAV SHARMA
Senior Full-Stack Software Engineer
aarav.sharma@example.com | +91 98765 43210 | Bengaluru, India | linkedin.com/in/aaravsharma | github.com/aaravdev

ABOUT ME
Full-stack engineer with 6+ years building high-throughput web platforms and serverless APIs on AWS and React.

CAREER JOURNEY
Senior Software Engineer | Acme Technologies Pvt Ltd | Bengaluru, India | Jan 2022 - Present
• Architected event-driven serverless APIs handling 1.2M daily requests
  with 99.95% uptime across AWS Lambda and PostgreSQL.
• Mentored 5 engineers and reduced CI build times by 45%.

Software Engineer | BrightApps Inc. | Remote | Jun 2019 - Dec 2021
• Built React + TypeScript dashboards for enterprise analytics customers.
• Implemented Redis caching layer cutting p95 latency from 420ms to 85ms.

MY TOOLBOX
Languages: TypeScript, JavaScript, Python (Expert), SQL
Cloud & Infra: AWS (EC2, S3, Lambda), Docker, Kubernetes, Terraform
React, Node.js, PostgreSQL, Redis, Git

SELECTED WORKS
CloudNote | React, Node.js, PostgreSQL | 2023 - 2024 | https://github.com/aaravdev/cloudnote
• Real-time collaborative markdown workspace with offline sync.
• Deployed on Cloudflare Workers and AWS Lambda.

ACADEMIC CREDENTIALS
B.Tech in Computer Science and Engineering | 2015 - 2019
National Institute of Technology, Karnataka
GPA: 8.9/10
Relevant Coursework: Data Structures, Operating Systems, Distributed Systems

CREDENTIALS
AWS Certified Solutions Architect – Associate | Amazon Web Services | Jun 2023 | Credential ID: AWS-SAA-99881
Certified Kubernetes Administrator | CNCF | Mar 2022

LANGUAGES
English (Fluent), Hindi (Native)

COMMUNITY SPEAKING
Spoke at JSConf India 2024 on serverless performance optimization and zero-downtime Postgres migrations.
      `.trim();

      const result = await parserService.parse({ rawText: sampleResume });

      // Personal Info
      expect(result.content.personalInfo.fullName).toBe('Aarav Sharma');
      expect(result.content.personalInfo.title).toBe('Senior Full-Stack Software Engineer');
      expect(result.content.personalInfo.email).toBe('aarav.sharma@example.com');
      expect(result.content.personalInfo.phone).toBe('+91 98765 43210');
      expect(result.content.personalInfo.location).toBe('Bengaluru, India');
      expect(result.content.personalInfo.linkedin).toBe('https://linkedin.com/in/aaravsharma');
      expect(result.content.personalInfo.github).toBe('https://github.com/aaravdev');

      // Summary
      expect(result.content.summary).toContain('6+ years building high-throughput web platforms');

      // Experience (with wrapped bullet merged!)
      expect(result.content.experience).toHaveLength(2);
      expect(result.content.experience[0]).toMatchObject({
        jobTitle: 'Senior Software Engineer',
        company: 'Acme Technologies Pvt Ltd',
        location: 'Bengaluru, India',
        startDate: '2022-01',
        current: true,
      });
      expect(result.content.experience[0].achievements).toHaveLength(2);
      expect(result.content.experience[0].achievements[0]).toContain(
        'handling 1.2M daily requests with 99.95% uptime'
      );
      expect(result.content.experience[1]).toMatchObject({
        jobTitle: 'Software Engineer',
        company: 'BrightApps Inc.',
        location: 'Remote',
        startDate: '2019-06',
        endDate: '2021-12',
        current: false,
      });

      // Skills (categorized + parenthetical preserved + proficiency extracted + auto-categorized)
      const skillNames = result.content.skills.map((s) => s.name);
      expect(skillNames).toContain('TypeScript');
      expect(skillNames).toContain('Python');
      expect(skillNames).toContain('AWS (EC2, S3, Lambda)');
      expect(skillNames).toContain('PostgreSQL');
      const pySkill = result.content.skills.find((s) => s.name === 'Python');
      expect(pySkill?.level).toBe('expert');
      expect(pySkill?.category).toBe('Languages');

      // Projects
      expect(result.content.projects).toHaveLength(1);
      expect(result.content.projects[0]).toMatchObject({
        name: 'CloudNote',
        githubUrl: 'https://github.com/aaravdev/cloudnote',
      });
      expect(result.content.projects[0].techStack).toEqual(
        expect.arrayContaining(['React', 'Node.js', 'PostgreSQL'])
      );
      expect(result.content.projects[0].achievements).toHaveLength(2);

      // Education
      expect(result.content.education).toHaveLength(1);
      expect(result.content.education[0].degree).toContain('B.Tech');
      expect(result.content.education[0].institution).toContain('National Institute of Technology');
      expect(result.content.education[0].gpa).toBe('8.9/10');
      expect(result.content.education[0].coursework).toEqual(
        expect.arrayContaining(['Data Structures', 'Operating Systems', 'Distributed Systems'])
      );

      // Certifications
      expect(result.content.certifications).toHaveLength(2);
      expect(result.content.certifications[0]).toMatchObject({
        name: 'AWS Certified Solutions Architect – Associate',
        issuer: 'Amazon Web Services',
        issueDate: '2023-06',
        credentialId: 'AWS-SAA-99881',
      });

      // Additional info (Languages)
      expect(result.content.additionalInfo.length).toBeGreaterThanOrEqual(1);
      const langs = result.content.additionalInfo.find((a) =>
        a.title.toLowerCase().includes('language')
      );
      expect(langs?.content).toEqual(
        expect.arrayContaining(['English (Fluent)', 'Hindi (Native)'])
      );

      // Zero data loss: unrecognized section preserved as custom/additional
      const allPreservedText =
        result.content.customSections.map((c) => c.content).join('\n') +
        result.content.additionalInfo.map((a) => a.content.join(' ')).join('\n');
      expect(allPreservedText).toContain('JSConf India 2024');

      // High confidence
      expect(result.meta.overallConfidence).toBeGreaterThanOrEqual(80);
      expect(result.content.sectionOrder.length).toBeGreaterThanOrEqual(6);

      // Canonical default section titles & canonical default order
      const canonicalTypes = result.content.sectionOrder
        .filter((s) => s.type !== 'custom')
        .map((s) => ({ type: s.type, title: s.title }));
      expect(canonicalTypes).toEqual([
        { type: 'summary', title: 'Professional Summary' },
        { type: 'skills', title: 'Technical Skills' },
        { type: 'experience', title: 'Work Experience' },
        { type: 'projects', title: 'Projects' },
        { type: 'education', title: 'Education' },
        { type: 'certifications', title: 'Certifications' },
        { type: 'additional-info', title: 'Additional Information' },
      ]);
    });

    it('handles non-ATS graphic banner (Name + Email on same row), 3-column skill grid, ALL CAPS university, and Project Title subheadings', async () => {
      const doc: ParsedDocument = {
        pageCount: 2,
        layoutType: 'single-column',
        isScannedPdf: false,
        rawText: 'Hormese Johnson hormese1236johnson@gmail.com (+91) 8078041997',
        hyperlinks: [],
        lines: [
          makeLine('Hormese Johnson hormese1236johnson@gmail.com (+91) 8078041997', {
            maxFontSize: 26.7,
            items: [
              {
                text: 'Hormese Johnson',
                x: 36,
                y: 724,
                width: 190,
                height: 26.7,
                fontSize: 26.7,
                fontName: 'Regular',
                isBold: false,
                isItalic: false,
                isAllCaps: false,
                page: 1,
              },
              {
                text: 'hormese1236johnson@gmail.com (+91) 8078041997',
                x: 300,
                y: 724,
                width: 240,
                height: 10,
                fontSize: 10,
                fontName: 'Regular',
                isBold: false,
                isItalic: false,
                isAllCaps: false,
                page: 1,
              },
            ],
          }),
          makeLine('React Developer', { maxFontSize: 14 }),
          makeLine('Career Experience', { maxFontSize: 24.6, gapAbove: 20 }),
          makeLine('Senior Software Engineer at Aspire Systems June 2021 — Present'),
          makeLine('Project Title: Client manager - Guardian online'),
          makeLine('• Built responsive React UI components.'),
          makeLine('Project Title: Activity capture - Guardian online'),
          makeLine('• Added unit tests with Jest.'),
          makeLine('Education', { maxFontSize: 24.6, gapAbove: 20 }),
          makeLine('B.Tech/B.E., January 2020'),
          makeLine('KERALA TECHNOLOGICAL UNIVERSITY, TRIVANDRUM', { isAllCaps: true }),
          makeLine('Areas of Expertise', { maxFontSize: 24.6, gapAbove: 20 }),
          makeLine('• React.Js JavaScript Agile Methodology', {
            isBullet: true,
            items: [
              {
                text: '•',
                x: 38,
                y: 600,
                width: 5,
                height: 10,
                fontSize: 10,
                fontName: '',
                isBold: false,
                isItalic: false,
                isAllCaps: false,
                page: 2,
              },
              {
                text: 'React.Js',
                x: 51,
                y: 600,
                width: 40,
                height: 10,
                fontSize: 10,
                fontName: '',
                isBold: false,
                isItalic: false,
                isAllCaps: false,
                page: 2,
              },
              {
                text: 'JavaScript',
                x: 200,
                y: 600,
                width: 50,
                height: 10,
                fontSize: 10,
                fontName: '',
                isBold: false,
                isItalic: false,
                isAllCaps: false,
                page: 2,
              },
              {
                text: 'Agile Methodology',
                x: 380,
                y: 600,
                width: 85,
                height: 10,
                fontSize: 10,
                fontName: '',
                isBold: false,
                isItalic: false,
                isAllCaps: false,
                page: 2,
              },
            ],
          }),
        ],
      };

      const result = await parserService.parseExtractedDocument(
        doc,
        'pdf',
        'HormeseAspire_frontend.pdf'
      );

      expect(result.content.personalInfo.fullName).toBe('Hormese Johnson');
      expect(result.content.personalInfo.phone).toBe('(+91) 8078041997');
      expect(result.content.experience).toHaveLength(1);
      expect(result.content.experience[0]).toMatchObject({
        jobTitle: 'Senior Software Engineer',
        company: 'Aspire Systems',
        location: '',
        startDate: '2021-06',
        current: true,
      });
      expect(result.content.education[0].institution).toBe(
        'KERALA TECHNOLOGICAL UNIVERSITY, TRIVANDRUM'
      );
      expect(result.content.skills.map((s) => s.name)).toEqual([
        'React.Js',
        'JavaScript',
        'Agile Methodology',
      ]);
      // Default titles & default order (Skills before Work Experience before Education)
      expect(result.content.sectionOrder.map((s) => s.title)).toEqual([
        'Technical Skills',
        'Work Experience',
        'Education',
      ]);
    });

    it('detects unlabeled summary paragraphs directly beneath the contact header', async () => {
      const text = `
Jane Doe
Product Manager
jane@example.com | San Francisco, CA

Strategic product manager with 8 years of experience launching B2B SaaS workflows and scaling self-serve growth from $2M to $25M ARR across global markets.

EXPERIENCE
Lead Product Manager | CloudCo | Jan 2021 - Present
• Launched enterprise analytics suite adopted by 400+ accounts.
      `.trim();

      const result = await parserService.parse({ rawText: text });
      expect(result.content.summary).toContain('Strategic product manager with 8 years');
      const summaryReport = result.meta.sectionReports.find((r) => r.mappedType === 'summary');
      expect(summaryReport?.matchReason).toBe('positional');
    });

    it('recovers hidden hyperlink-only LinkedIn/GitHub URLs from PDF link annotations', async () => {
      const doc: ParsedDocument = {
        pageCount: 1,
        layoutType: 'two-column',
        isScannedPdf: false,
        rawText: 'Elena Rostova\nStaff Data Scientist\nelena@rostova.ai | LinkedIn | GitHub',
        hyperlinks: ['https://www.linkedin.com/in/elena-rostova', 'https://github.com/erostova'],
        lines: [
          makeLine('Elena Rostova', { maxFontSize: 22, isBold: true }),
          makeLine('Staff Data Scientist', { maxFontSize: 13 }),
          makeLine('elena@rostova.ai | LinkedIn | GitHub', {
            links: ['https://www.linkedin.com/in/elena-rostova', 'https://github.com/erostova'],
          }),
          makeLine('SKILLS', { maxFontSize: 13, isBold: true, isAllCaps: true, gapAbove: 14 }),
          makeLine('Python, PyTorch, SQL, Snowflake, Airflow'),
        ],
      };

      const result = await parserService.parseExtractedDocument(doc, 'pdf', 'elena.pdf');
      expect(result.content.personalInfo.fullName).toBe('Elena Rostova');
      expect(result.content.personalInfo.linkedin).toBe(
        'https://www.linkedin.com/in/elena-rostova'
      );
      expect(result.content.personalInfo.github).toBe('https://github.com/erostova');
      expect(result.meta.warnings).toEqual(
        expect.arrayContaining([expect.stringContaining('Two-column layout detected')])
      );
    });
  });

  describe('Lossless JSON Resume import', () => {
    it('imports standard JSON Resume (jsonresume.org) format cleanly', async () => {
      const jsonResume = {
        basics: {
          name: 'Maya Lin',
          label: 'Principal Frontend Engineer',
          email: 'maya@lin.dev',
          phone: '(415) 555-0199',
          url: 'https://mayalin.dev',
          summary: 'Building accessible design systems and fast web apps.',
          location: { city: 'San Francisco', region: 'CA' },
          profiles: [
            { network: 'GitHub', url: 'https://github.com/mayalin' },
            { network: 'LinkedIn', url: 'https://linkedin.com/in/mayalin' },
          ],
        },
        work: [
          {
            name: 'DesignSys Inc',
            position: 'Principal Engineer',
            startDate: '2021-04-01',
            summary: 'Led component architecture.',
            highlights: ['Reduced bundle size by 35%'],
          },
        ],
        skills: [{ name: 'Frontend', level: 'Expert', keywords: ['React', 'TypeScript'] }],
        education: [
          {
            institution: 'UC Berkeley',
            studyType: 'B.S.',
            area: 'EECS',
            startDate: '2014-08',
            endDate: '2018-05',
            score: '3.9',
          },
        ],
      };

      const base64 = Buffer.from(JSON.stringify(jsonResume), 'utf8').toString('base64');
      const result = await parserService.parse({
        fileName: 'maya-resume.json',
        mimeType: 'application/json',
        contentBase64: base64,
      });

      expect(result.meta.fileType).toBe('json');
      expect(result.meta.overallConfidence).toBe(100);
      expect(result.content.personalInfo).toMatchObject({
        fullName: 'Maya Lin',
        title: 'Principal Frontend Engineer',
        email: 'maya@lin.dev',
        location: 'San Francisco, CA',
        github: 'https://github.com/mayalin',
        linkedin: 'https://linkedin.com/in/mayalin',
        portfolio: 'https://mayalin.dev',
      });
      expect(result.content.experience[0]).toMatchObject({
        jobTitle: 'Principal Engineer',
        company: 'DesignSys Inc',
        startDate: '2021-04',
        current: true,
      });
      expect(result.content.skills).toHaveLength(2);
      expect(result.content.education[0].degree).toBe('B.S. in EECS');
    });
  });

  describe('File validation & scanned PDF detection', () => {
    it('rejects spoofed PDF files whose magic bytes are not %PDF', async () => {
      const fakePdf = Buffer.from('not really a pdf file', 'utf8').toString('base64');
      await expect(
        parserService.parse({
          fileName: 'resume.pdf',
          mimeType: 'application/pdf',
          contentBase64: fakePdf,
        })
      ).rejects.toThrow(/valid PDF/i);
    });

    it('rejects legacy .doc files with a clear upgrade hint', async () => {
      const fakeDoc = Buffer.from('legacy word binary', 'utf8').toString('base64');
      await expect(
        parserService.parse({
          fileName: 'old-resume.doc',
          mimeType: 'application/msword',
          contentBase64: fakeDoc,
        })
      ).rejects.toThrow(/Legacy \.doc format/i);
    });

    it('detects image-only scanned PDFs and returns SCANNED_PDF_DETECTED code', async () => {
      (getDocumentProxy as jest.Mock).mockResolvedValue({
        numPages: 1,
        getPage: jest.fn().mockResolvedValue({
          getViewport: () => ({ width: 612, height: 792 }),
          getTextContent: async () => ({ items: [], styles: {} }),
        }),
        destroy: jest.fn().mockResolvedValue(undefined),
      });
      (extractLinkItems as jest.Mock).mockResolvedValue({ totalPages: 1, links: [[]] });

      const scannedPdfBuffer = Buffer.from('%PDF-1.7\n%scanned-image-only', 'ascii').toString(
        'base64'
      );

      await expect(
        parserService.parse({
          fileName: 'scanned.pdf',
          mimeType: 'application/pdf',
          contentBase64: scannedPdfBuffer,
        })
      ).rejects.toMatchObject({
        code: 'SCANNED_PDF_DETECTED',
      });
    });

    it('extracts clean text lines from plain text documents with dividers', () => {
      const doc = extractTextDocument('JANE DOE\n========\nEXPERIENCE\n----------\n• Shipped v2');
      expect(doc.lines[0].isBold).toBe(true);
      expect(doc.lines[1].text).toBe('EXPERIENCE');
      expect(doc.lines[2].isBullet).toBe(true);
    });
  });
});
