import {
  CanonicalSectionType,
  ParsedAdditionalInfoItem,
  ParsedCertification,
  ParsedCustomSection,
  ParsedDocument,
  ParsedEducation,
  ParsedProject,
  ParsedResumeContent,
  ParsedSectionMetadata,
  ParsedSkill,
  ParsedWorkExperience,
  ParseResumeInput,
  ParseResumeResponse,
  SectionParseReport,
  SupportedImportFileType,
} from '../../types/parser.types';
import { BadRequestError, PayloadTooLargeError } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { createAiResumeEnhancer, AiResumeEnhancer } from './ai-enhancer.service';
import { AiImportQuotaService } from './ai-quota.service';
import { extractDocxDocument } from './extractors/docx.extractor';
import { extractJsonResume } from './extractors/json.extractor';
import { extractPdfDocument } from './extractors/pdf.extractor';
import { extractTextDocument } from './extractors/txt.extractor';
import { parseAdditionalInfoSection, parseCustomSection } from './parsers/additional-info.parser';
import { parseCertificationsSection } from './parsers/certifications.parser';
import { parseEducationSection } from './parsers/education.parser';
import { parseExperienceSection } from './parsers/experience.parser';
import { parsePersonalInfo } from './parsers/personal-info.parser';
import { parseProjectsSection } from './parsers/projects.parser';
import { parseSkillsSection } from './parsers/skills.parser';
import { classifyDocumentSections } from './section-classifier';
import { stripBullet } from './utils/text-similarity.utils';

export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

const DEFAULT_SECTION_TITLES: Record<CanonicalSectionType, string> = {
  summary: 'Professional Summary',
  skills: 'Technical Skills',
  experience: 'Work Experience',
  projects: 'Projects',
  education: 'Education',
  certifications: 'Certifications',
  'additional-info': 'Additional Information',
  custom: 'Custom Section',
};

/**
 * Canonical default section order matching `resumeBuilderFrontend/src/constants/defaultResume.ts`.
 */
const DEFAULT_SECTION_ORDER_PRIORITY: Record<CanonicalSectionType, number> = {
  summary: 0,
  skills: 1,
  experience: 2,
  projects: 3,
  education: 4,
  certifications: 5,
  'additional-info': 6,
  custom: 7,
};

function detectFileType(
  buffer: Buffer,
  fileName?: string,
  mimeType?: string
): SupportedImportFileType {
  // 1. Magic-byte inspection (prevents spoofed extensions)
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === '%PDF') {
    return 'pdf';
  }
  // DOCX is a ZIP container starting with PK\x03\x04
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  ) {
    return 'docx';
  }

  const ext = (fileName || '').toLowerCase().split('.').pop() || '';
  const mime = (mimeType || '').toLowerCase();

  if (ext === 'pdf' || mime === 'application/pdf') {
    throw new BadRequestError(
      'The uploaded file does not appear to be a valid PDF document.',
      'INVALID_PDF_FILE'
    );
  }
  if (
    ext === 'docx' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    throw new BadRequestError(
      'The uploaded file does not appear to be a valid DOCX document.',
      'INVALID_DOCX_FILE'
    );
  }
  if (ext === 'doc' || mime === 'application/msword') {
    throw new BadRequestError(
      'Legacy .doc format is not supported. Please save your resume as .docx or .pdf and upload again.',
      'LEGACY_DOC_UNSUPPORTED'
    );
  }
  if (ext === 'json' || mime === 'application/json') {
    return 'json';
  }

  // Check if valid UTF-8 text or JSON
  const sample = buffer.toString('utf8').trim();
  if (sample.startsWith('{') && sample.endsWith('}')) {
    try {
      JSON.parse(sample);
      return 'json';
    } catch {
      // fall through to txt
    }
  }
  if (ext === 'txt' || ext === 'md' || mime.startsWith('text/') || sample.length > 0) {
    return 'txt';
  }

  throw new BadRequestError(
    'Unsupported file format. Please upload a PDF, DOCX, TXT, or JSON file.',
    'UNSUPPORTED_FILE_FORMAT'
  );
}

function buildSuggestedTitle(fullName: string, fileName?: string): string {
  if (fullName && fullName.trim().length >= 2) {
    return `${fullName.trim()}'s Resume`;
  }
  if (fileName) {
    const base = fileName
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ')
      .trim();
    if (base.length >= 2) {
      return `${base} (Imported)`;
    }
  }
  return 'Imported Resume';
}

export class ResumeParserService {
  private readonly aiEnhancer: AiResumeEnhancer;
  private readonly quotaService: AiImportQuotaService;

  constructor(aiEnhancer?: AiResumeEnhancer, quotaService?: AiImportQuotaService) {
    this.aiEnhancer = aiEnhancer || createAiResumeEnhancer();
    this.quotaService = quotaService || new AiImportQuotaService();
  }

  /**
   * Parse an uploaded file (base64) or raw pasted text into a structured ParseResumeResponse.
   */
  async parse(input: ParseResumeInput, userId?: string): Promise<ParseResumeResponse> {
    if (input.rawText && input.rawText.trim().length > 0) {
      const trimmed = input.rawText.trim();
      if (Buffer.byteLength(trimmed, 'utf8') > MAX_IMPORT_FILE_BYTES) {
        throw new PayloadTooLargeError(
          'Pasted resume text exceeds the 5 MB limit.',
          'TEXT_TOO_LARGE'
        );
      }
      // Allow pasting raw JSON too
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        try {
          return extractJsonResume(trimmed, input.fileName || 'pasted-resume.json');
        } catch {
          // Treat as plain text if not a valid resume JSON
        }
      }
      const doc = extractTextDocument(trimmed);
      return this.parseExtractedDocument(doc, 'txt', input.fileName || 'pasted-resume.txt', {
        forceAi: input.forceAi,
        skipAi: input.skipAi,
        userId,
      });
    }

    if (!input.contentBase64) {
      throw new BadRequestError(
        'Either a resume file or raw resume text is required.',
        'EMPTY_IMPORT_INPUT'
      );
    }

    const cleanBase64 = input.contentBase64.replace(/^data:[^;]+;base64,/, '').trim();
    const buffer = Buffer.from(cleanBase64, 'base64');

    if (buffer.length === 0) {
      throw new BadRequestError('Uploaded file is empty.', 'EMPTY_FILE');
    }
    if (buffer.length > MAX_IMPORT_FILE_BYTES) {
      throw new PayloadTooLargeError(
        'File size exceeds the 5 MB maximum limit.',
        'FILE_TOO_LARGE'
      );
    }

    const fileName = input.fileName || 'resume';
    const fileType = detectFileType(buffer, fileName, input.mimeType);

    if (fileType === 'json') {
      try {
        return extractJsonResume(buffer.toString('utf8'), fileName);
      } catch (err) {
        throw new BadRequestError(
          err instanceof Error ? err.message : 'Failed to parse JSON resume file.',
          'INVALID_JSON_RESUME'
        );
      }
    }

    let document: ParsedDocument;
    if (fileType === 'pdf') {
      try {
        document = await extractPdfDocument(buffer);
      } catch (err) {
        logger.warn('PDF extraction failed', {
          fileName,
          error: err instanceof Error ? err.message : String(err),
          cause:
            err instanceof Error && 'cause' in err
              ? String((err as { cause?: unknown }).cause)
              : undefined,
        });
        throw new BadRequestError(
          'Could not read this PDF file. It may be password-protected or corrupted.',
          'PDF_EXTRACTION_FAILED'
        );
      }
      if (document.isScannedPdf) {
        throw new BadRequestError(
          'This PDF appears to be a scanned image without selectable text. Please upload a text-based PDF/DOCX, or switch to the "Paste Text" tab.',
          'SCANNED_PDF_DETECTED'
        );
      }
    } else if (fileType === 'docx') {
      try {
        document = await extractDocxDocument(buffer);
      } catch (err) {
        logger.warn('DOCX extraction failed', {
          fileName,
          error: err instanceof Error ? err.message : String(err),
        });
        throw new BadRequestError(
          'Could not read this DOCX file. Please ensure it is a valid Microsoft Word (.docx) document.',
          'DOCX_EXTRACTION_FAILED'
        );
      }
    } else {
      document = extractTextDocument(buffer.toString('utf8'));
    }

    if (document.lines.length === 0) {
      throw new BadRequestError(
        'No readable text was found in this file. Please try another file or use "Paste Text".',
        'NO_READABLE_TEXT'
      );
    }

    return this.parseExtractedDocument(document, fileType, fileName, {
      forceAi: input.forceAi,
      skipAi: input.skipAi,
      userId,
    });
  }

  /**
   * Run Stages 2–5 on a layout-aware ParsedDocument.
   * Exposed as a public method so unit tests can test layout fixtures directly.
   */
  async parseExtractedDocument(
    document: ParsedDocument,
    fileType: SupportedImportFileType,
    fileName: string,
    options: { forceAi?: boolean; skipAi?: boolean; userId?: string } = {}
  ): Promise<ParseResumeResponse> {
    const { headerLines, sections, unmappedLines } = classifyDocumentSections(document.lines);
    const personalInfo = parsePersonalInfo(headerLines, document.lines, document.hyperlinks);

    let summary = '';
    const experience: ParsedWorkExperience[] = [];
    const education: ParsedEducation[] = [];
    const skills: ParsedSkill[] = [];
    const projects: ParsedProject[] = [];
    const certifications: ParsedCertification[] = [];
    const additionalInfo: ParsedAdditionalInfoItem[] = [];
    const customSections: ParsedCustomSection[] = [];
    const sectionOrder: ParsedSectionMetadata[] = [];
    const sectionReports: SectionParseReport[] = [];

    const addedCanonicalIds = new Set<string>();
    let orderIdx = 0;
    let totalDefaultedMonths = 0;

    const ensureCanonicalMeta = (type: CanonicalSectionType) => {
      if (type === 'custom') return;
      if (addedCanonicalIds.has(type)) return;
      addedCanonicalIds.add(type);
      sectionOrder.push({
        id: type,
        type,
        title: DEFAULT_SECTION_TITLES[type],
        enabled: true,
        order: DEFAULT_SECTION_ORDER_PRIORITY[type],
      });
    };

    for (const block of sections) {
      let itemCount = 0;

      switch (block.mappedType) {
        case 'summary': {
          const text = block.lines
            .map((l) => stripBullet(l.text))
            .filter(Boolean)
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
          if (text) {
            summary = summary ? `${summary}\n\n${text}` : text;
            itemCount = 1;
            ensureCanonicalMeta('summary');
          }
          break;
        }
        case 'experience': {
          const res = parseExperienceSection(block.lines);
          experience.push(...res.experiences);
          totalDefaultedMonths += res.defaultedMonthCount;
          itemCount = res.experiences.length;
          if (itemCount > 0) {
            ensureCanonicalMeta('experience');
          }
          break;
        }
        case 'education': {
          const res = parseEducationSection(block.lines);
          education.push(...res.education);
          totalDefaultedMonths += res.defaultedMonthCount;
          itemCount = res.education.length;
          if (itemCount > 0) {
            ensureCanonicalMeta('education');
          }
          break;
        }
        case 'skills': {
          const parsedSkills = parseSkillsSection(block.lines);
          // Deduplicate across multiple skill blocks (e.g., 2-col resumes)
          const existingNames = new Set(skills.map((s) => s.name.toLowerCase()));
          const uniqueNew = parsedSkills.filter((s) => !existingNames.has(s.name.toLowerCase()));
          skills.push(...uniqueNew);
          itemCount = uniqueNew.length;
          if (itemCount > 0) {
            ensureCanonicalMeta('skills');
          }
          break;
        }
        case 'projects': {
          const res = parseProjectsSection(block.lines);
          projects.push(...res.projects);
          totalDefaultedMonths += res.defaultedMonthCount;
          itemCount = res.projects.length;
          if (itemCount > 0) {
            ensureCanonicalMeta('projects');
          }
          break;
        }
        case 'certifications': {
          const res = parseCertificationsSection(block.lines);
          const existingCerts = new Set(
            certifications.map((c) => `${c.name.toLowerCase()}|${c.issuer.toLowerCase()}`)
          );
          const uniqueNew = res.certifications.filter((c) => {
            const key = `${c.name.toLowerCase()}|${c.issuer.toLowerCase()}`;
            if (existingCerts.has(key)) return false;
            existingCerts.add(key);
            return true;
          });
          certifications.push(...uniqueNew);
          totalDefaultedMonths += res.defaultedMonthCount;
          itemCount = uniqueNew.length;
          if (itemCount > 0) {
            ensureCanonicalMeta('certifications');
          }
          break;
        }
        case 'additional-info': {
          const items = parseAdditionalInfoSection(block.detectedHeading, block.lines);
          additionalInfo.push(...items);
          itemCount = items.length;
          if (itemCount > 0) {
            ensureCanonicalMeta('additional-info');
          }
          break;
        }
        case 'custom': {
          const cs = parseCustomSection(block.detectedHeading, block.lines, orderIdx);
          if (cs.content) {
            customSections.push(cs);
            sectionOrder.push({
              id: cs.id,
              type: 'custom',
              title: cs.title,
              enabled: true,
              order: DEFAULT_SECTION_ORDER_PRIORITY.custom + orderIdx++,
            });
            itemCount = 1;
          }
          break;
        }
      }

      if (itemCount > 0) {
        sectionReports.push({
          sectionId:
            block.mappedType === 'custom'
              ? customSections[customSections.length - 1]?.id || block.sectionId
              : block.sectionId,
          detectedHeading: block.detectedHeading,
          mappedType: block.mappedType,
          confidence: block.confidence,
          matchReason: block.matchReason,
          itemCount,
          rawText: block.rawText,
        });
      }
    }

    // Sort both sectionOrder and sectionReports into our app's canonical default section order
    sectionOrder.sort((a, b) => a.order - b.order);
    sectionOrder.forEach((sec, idx) => {
      sec.order = idx;
      if (sec.type === 'custom') {
        const cs = customSections.find((c) => c.id === sec.id);
        if (cs) cs.order = idx;
      }
    });
    sectionReports.sort(
      (a, b) =>
        DEFAULT_SECTION_ORDER_PRIORITY[a.mappedType] - DEFAULT_SECTION_ORDER_PRIORITY[b.mappedType]
    );

    // Build actionable warnings & overall confidence score (0..100)
    const warnings: string[] = [];
    if (!personalInfo.fullName)
      warnings.push('Could not reliably detect your full name — please fill it in below.');
    if (!personalInfo.email) warnings.push('No email address was detected.');
    if (!personalInfo.phone) warnings.push('No phone number was detected.');
    if (document.layoutType === 'two-column') {
      warnings.push(
        'Two-column layout detected — please verify section ordering and entries below.'
      );
    }
    if (totalDefaultedMonths > 0) {
      warnings.push(
        'Some year-only dates were defaulted to January (YYYY-01) for editor compatibility.'
      );
    }
    if (sectionReports.some((r) => r.matchReason === 'content-inferred')) {
      warnings.push(
        'One or more non-standard headings were mapped automatically by analyzing their content — please confirm.'
      );
    }
    if (sectionReports.some((r) => r.mappedType === 'custom')) {
      warnings.push(
        'Unrecognized section(s) were preserved as Custom Sections so no content was lost. You can reassign them below.'
      );
    }

    // Weighted confidence calculation
    let score = 0;
    if (personalInfo.fullName) score += 18;
    if (personalInfo.email) score += 12;
    if (personalInfo.phone || personalInfo.location) score += 8;
    if (personalInfo.title || personalInfo.linkedin || personalInfo.github) score += 7;

    if (sectionReports.length > 0) {
      const sectionWeights = sectionReports.map((r) =>
        r.confidence === 'high' ? 1 : r.confidence === 'medium' ? 0.72 : 0.45
      );
      const avgSec = sectionWeights.reduce((a, b) => a + b, 0) / sectionWeights.length;
      const coverageBonus = Math.min(sectionReports.length / 3, 1); // 3+ mapped sections = full coverage
      score += Math.round(avgSec * 40 + coverageBonus * 15);
    }

    const overallConfidence = Math.max(0, Math.min(100, score));

    const content: ParsedResumeContent = {
      personalInfo,
      summary,
      experience,
      education,
      skills,
      projects,
      certifications,
      additionalInfo,
      customSections,
      sectionOrder,
    };

    const aiAvailable = this.aiEnhancer.isEnabled();
    const result: ParseResumeResponse = {
      suggestedTitle: buildSuggestedTitle(personalInfo.fullName, fileName),
      suggestedTemplateId: 'professional',
      content,
      meta: {
        fileName,
        fileType,
        pageCount: document.pageCount,
        layoutType: document.layoutType,
        overallConfidence,
        sectionReports,
        warnings,
        unmappedLines,
        aiEnhanced: false,
        aiAvailable,
      },
    };

    // Phase 2 AI Enhancer: runs by default whenever an AI provider is enabled (unless skipAi is true)
    if (aiAvailable) {
      const quota = await this.quotaService.getQuota(options.userId);
      result.meta.aiQuota = quota;

      const shouldEnhance = options.skipAi !== true;

      if (shouldEnhance) {
        const hasRemainingQuota = quota.limit === -1 || quota.remaining > 0;
        if (!hasRemainingQuota) {
          result.meta.aiFallbackReason = 'quota_exceeded';
          result.meta.warnings.push(
            `You have used all ${quota.limit} AI-enhanced imports included in your plan this month. You can still review and edit the parsed fields below, or upgrade your plan for more.`
          );
          return result;
        }

        const startedAt = Date.now();
        try {
          const enhanced = await this.aiEnhancer.enhance(document, result);
          const updatedQuota = await this.quotaService.recordUsage(options.userId);
          enhanced.meta.aiQuota = updatedQuota;
          return enhanced;
        } catch (err) {
          logger.warn('AI resume enhancement failed; falling back to deterministic result', {
            provider: this.aiEnhancer.provider,
            fileName,
            elapsedMs: Date.now() - startedAt,
            error: err instanceof Error ? err.message : String(err),
          });
          result.meta.aiFallbackReason = 'ai_error';
          result.meta.warnings.push(
            'AI enhancement was temporarily unavailable — showing deterministic parse instead.'
          );
          return result;
        }
      }
    }

    return result;
  }
}
