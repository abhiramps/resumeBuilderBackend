import { nanoid } from 'nanoid';
import {
  CanonicalSectionType,
  DocumentLine,
  ParsedAdditionalInfoItem,
  ParsedCertification,
  ParsedCustomSection,
  ParsedDocument,
  ParsedEducation,
  ParsedPersonalInfo,
  ParsedProject,
  ParsedResumeContent,
  ParsedSectionMetadata,
  ParsedSkill,
  ParsedWorkExperience,
  ParseResumeResponse,
  SectionParseReport,
} from '../../types/parser.types';
import { ACTION_VERBS, SKILL_TO_CATEGORY_MAP } from './dictionaries';
import { matchHeadingToSectionType } from './section-classifier';
import { parseSingleDate } from './utils/date.utils';
import { stripBullet } from './utils/text-similarity.utils';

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

function asString(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean);
}

const MAX_ACHIEVEMENT_LEN = 500;
const ABBREV_DOT_REGEX = /\b(e\.g|i\.e|etc|vs|Mr|Mrs|Ms|Dr|Sr|Jr|Prof|Inc|Ltd)\./gi;

function splitSentencesSafely(text: string): string[] {
  const placeholder = '\u0000';
  const protectedText = text.replace(ABBREV_DOT_REGEX, (_match, abbr: string) => `${abbr}${placeholder}`);
  return protectedText
    .split(/(?<=[.!?])\s+(?=[A-Z])/)
    .map((s) => s.replace(new RegExp(placeholder, 'g'), '.').trim())
    .filter(Boolean);
}

function startsWithActionVerb(text: string): boolean {
  const firstWord = (text.trim().split(/[\s,;:]+/)[0] || '')
    .toLowerCase()
    .replace(/[^a-z-]/g, '');
  return ACTION_VERBS.has(firstWord);
}

/**
 * Clean achievement bullets and split any string where an LLM merged multiple bullets into one element
 * (even when the merged string is under 500 characters).
 */
function normalizeAchievements(val: unknown): string[] {
  const rawList = Array.isArray(val)
    ? asStringArray(val)
    : typeof val === 'string' && val.trim()
      ? [val.trim()]
      : [];

  const result: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (item: string) => {
    const cleaned = item.trim();
    if (!cleaned) return;
    const capped =
      cleaned.length > MAX_ACHIEVEMENT_LEN
        ? `${cleaned.slice(0, MAX_ACHIEVEMENT_LEN - 3)}...`
        : cleaned;
    const key = capped.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(capped);
  };

  for (const item of rawList) {
    // Split on newlines or embedded bullet glyphs first
    const lineParts = item
      .split(/\r?\n|\s*[•▪▸►●]\s*/)
      .map((s) => s.replace(/^[\-–—*•▪▸►●]\s*/, '').trim())
      .filter(Boolean);

    for (const part of lineParts) {
      const sentences = splitSentencesSafely(part);
      const actionVerbCount = sentences.filter(startsWithActionVerb).length;
      const shouldSplit =
        sentences.length > 1 &&
        (part.length > MAX_ACHIEVEMENT_LEN ||
          sentences.length >= 3 ||
          actionVerbCount >= 2);

      if (shouldSplit) {
        for (const s of sentences) {
          pushUnique(s);
        }
      } else {
        pushUnique(part);
      }
    }
  }
  return result;
}

/**
 * Detect when an LLM mistakenly put action-verb bullet points into "description"
 * (Role Summary / Project Description) instead of "achievements", and move them to the front of achievements.
 */
function extractMisplacedDescriptionBullets(
  description: string,
  achievements: string[],
  documentLines: DocumentLine[]
): { description: string; achievements: string[] } {
  const trimmed = description.trim();
  if (!trimmed) return { description: '', achievements };

  const normalizeSnippet = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();

  const descSnippet = normalizeSnippet(trimmed).slice(0, 40);
  const matchesDocumentBulletLine =
    descSnippet.length >= 12 &&
    documentLines.some((line) => {
      if (!line.isBullet) return false;
      const lineSnippet = normalizeSnippet(stripBullet(line.text));
      return (
        lineSnippet.length >= 12 &&
        (lineSnippet.startsWith(descSnippet.slice(0, 28)) ||
          descSnippet.startsWith(lineSnippet.slice(0, 28)))
      );
    });

  const descParts = trimmed
    .split(/\r?\n|\s*[•▪▸►●]\s*/)
    .flatMap((chunk) => splitSentencesSafely(chunk.replace(/^[\-–—*•▪▸►●]\s*/, '').trim()))
    .filter(Boolean);

  const verbStartCount = descParts.filter(startsWithActionVerb).length;
  const allActionVerbBullets =
    achievements.length > 0 && descParts.length > 0 && verbStartCount === descParts.length;
  const multiActionVerbDump =
    achievements.length === 0 && descParts.length >= 2 && verbStartCount >= 2;

  if (matchesDocumentBulletLine || allActionVerbBullets || multiActionVerbDump) {
    const promoted = normalizeAchievements(trimmed);
    const merged = normalizeAchievements([...promoted, ...achievements]);
    return { description: '', achievements: merged };
  }

  return { description: trimmed, achievements };
}

function normalizeUrl(val: unknown): string | undefined {
  const s = asString(val);
  if (!s) return undefined;
  const candidate = /^https?:\/\//i.test(s)
    ? s
    : /^[a-zA-Z0-9-]+\.[a-zA-Z]{2,}/.test(s)
      ? `https://${s}`
      : '';
  if (!candidate) return undefined;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? candidate : undefined;
  } catch {
    return undefined;
  }
}

function normalizeDate(val: unknown): string {
  const s = asString(val);
  if (!s) return '';
  if (/^(?:present|current|now|ongoing)$/i.test(s)) return '';
  if (/^\d{4}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 7);
  const parsed = parseSingleDate(s);
  return parsed ? parsed.value : '';
}

function normalizeSkillLevel(val: unknown): ParsedSkill['level'] {
  const s = asString(val).toLowerCase();
  if (s.includes('expert') || s.includes('master')) return 'expert';
  if (s.includes('adv') || s.includes('profic')) return 'advanced';
  if (s.includes('beg') || s.includes('basic')) return 'beginner';
  return 'intermediate';
}

function autoCategorizeSkill(name: string, providedCategory: string): string {
  if (providedCategory && providedCategory.toLowerCase() !== 'other' && providedCategory.toLowerCase() !== 'general') {
    return providedCategory;
  }
  const lower = name.toLowerCase();
  return SKILL_TO_CATEGORY_MAP.get(lower) || providedCategory || 'General';
}

function isProgrammingSkillToken(raw: string, extractedSkillNames: Set<string>): boolean {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return false;
  if (extractedSkillNames.has(cleaned) || SKILL_TO_CATEGORY_MAP.has(cleaned)) return true;
  // Strip parenthetical version/details like "JavaScript (ES6+)" -> "javascript"
  const base = cleaned.replace(/\s*\([^)]*\)\s*/g, '').trim();
  if (!base) return false;
  return extractedSkillNames.has(base) || SKILL_TO_CATEGORY_MAP.has(base);
}

function isDuplicateCustomSection(
  title: string,
  content: string,
  populated: Record<Exclude<CanonicalSectionType, 'custom'>, boolean>,
  skills: ParsedSkill[]
): boolean {
  // 1. Heading matches an already-populated canonical section (e.g., "CORE TECHNICAL SKILLS" -> skills)
  const headingMatch = matchHeadingToSectionType(title);
  if (headingMatch.type && headingMatch.type !== 'custom' && populated[headingMatch.type]) {
    return true;
  }

  // 2. Content heavily duplicates already-extracted skills (e.g., LLM dumped the Skills block verbatim into customSections)
  if (skills.length >= 3) {
    const contentLower = content.toLowerCase();
    const matchedSkills = skills.filter((s) => contentLower.includes(s.name.toLowerCase())).length;
    if (matchedSkills / skills.length >= 0.5) {
      return true;
    }
  }

  return false;
}

/**
 * Safely extract a JSON object from raw LLM text (handles markdown code fences or leading/trailing commentary).
 */
export function extractJsonFromLlmText(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Empty LLM response');
  }

  // Strip ```json ... ``` fences if present
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Try extracting outermost {...} block
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      const sliced = candidate.slice(firstBrace, lastBrace + 1);
      const parsed = JSON.parse(sliced);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    }
  }

  throw new Error('Could not parse valid JSON object from LLM response');
}

/**
 * Validate, normalize, and merge raw LLM JSON output with deterministic Stage 1 artifacts:
 * - Preserves PDF/DOCX link annotations (LinkedIn/GitHub/Portfolio)
 * - Normalizes dates to YYYY-MM
 * - Auto-categorizes & deduplicates skills and certifications
 * - Enforces canonical default section titles & default section order
 * - Rejects empty/hallucinated payloads so caller falls back to Phase 1
 */
export function normalizeAndMergeAiResult(
  aiRaw: Record<string, unknown>,
  document: ParsedDocument,
  deterministic: ParseResumeResponse,
  providerLabel: string
): ParseResumeResponse {
  const detPi = deterministic.content.personalInfo;
  const aiPi = (aiRaw.personalInfo && typeof aiRaw.personalInfo === 'object'
    ? aiRaw.personalInfo
    : {}) as Record<string, unknown>;

  const personalInfo: ParsedPersonalInfo = {
    fullName: asString(aiPi.fullName) || detPi.fullName,
    title: asString(aiPi.title) || detPi.title,
    email: asString(aiPi.email) || detPi.email,
    phone: asString(aiPi.phone) || detPi.phone,
    location: asString(aiPi.location) || detPi.location,
    // Always preserve PDF/DOCX hyperlink annotations discovered in Stage 1
    ...(normalizeUrl(aiPi.linkedin) || detPi.linkedin
      ? { linkedin: normalizeUrl(aiPi.linkedin) || detPi.linkedin }
      : {}),
    ...(normalizeUrl(aiPi.github) || detPi.github
      ? { github: normalizeUrl(aiPi.github) || detPi.github }
      : {}),
    ...(normalizeUrl(aiPi.portfolio) || detPi.portfolio
      ? { portfolio: normalizeUrl(aiPi.portfolio) || detPi.portfolio }
      : {}),
    ...(normalizeUrl(aiPi.website) || detPi.website
      ? { website: normalizeUrl(aiPi.website) || detPi.website }
      : {}),
  };

  const summary = asString(aiRaw.summary) || deterministic.content.summary;

  const experience: ParsedWorkExperience[] = (
    Array.isArray(aiRaw.experience) ? aiRaw.experience : []
  )
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => {
      const endRaw = asString(item.endDate);
      const isCurrent = Boolean(item.current) || /^(?:present|current|now|ongoing)$/i.test(endRaw);
      const normalizedAch = normalizeAchievements(item.achievements || item.highlights);
      const { description, achievements } = extractMisplacedDescriptionBullets(
        asString(item.description),
        normalizedAch,
        document.lines
      );
      return {
        id: `exp_${nanoid(8)}`,
        jobTitle: asString(item.jobTitle || item.position || item.role),
        company: asString(item.company),
        location: asString(item.location),
        startDate: normalizeDate(item.startDate),
        endDate: isCurrent ? undefined : normalizeDate(endRaw) || undefined,
        current: isCurrent,
        description,
        achievements,
      };
    })
    .filter((e) => Boolean(e.jobTitle || e.company || e.description || e.achievements.length));

  const education: ParsedEducation[] = (Array.isArray(aiRaw.education) ? aiRaw.education : [])
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      id: `edu_${nanoid(8)}`,
      degree: asString(item.degree),
      institution: asString(item.institution),
      location: asString(item.location),
      startDate: normalizeDate(item.startDate),
      endDate: normalizeDate(item.endDate) || undefined,
      ...(asString(item.gpa) ? { gpa: asString(item.gpa) } : {}),
      ...(asStringArray(item.coursework).length > 0
        ? { coursework: asStringArray(item.coursework) }
        : {}),
    }))
    .filter((e) => Boolean(e.degree || e.institution));

  const seenSkills = new Set<string>();
  const skills: ParsedSkill[] = [];
  if (Array.isArray(aiRaw.skills)) {
    for (const rawSkill of aiRaw.skills) {
      let name = '';
      let cat = '';
      let level: ParsedSkill['level'] = 'intermediate';
      if (typeof rawSkill === 'string') {
        name = rawSkill.trim();
      } else if (rawSkill && typeof rawSkill === 'object') {
        const obj = rawSkill as Record<string, unknown>;
        name = asString(obj.name);
        cat = asString(obj.category);
        level = normalizeSkillLevel(obj.level);
      }
      if (!name || name.length > 60) continue;
      const key = name.toLowerCase();
      if (seenSkills.has(key)) continue;
      seenSkills.add(key);
      skills.push({
        id: `sk_${nanoid(8)}`,
        name,
        category: autoCategorizeSkill(name, cat),
        level,
      });
    }
  }

  const projects: ParsedProject[] = (Array.isArray(aiRaw.projects) ? aiRaw.projects : [])
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => {
      const endRaw = asString(item.endDate);
      const isCurrent = Boolean(item.current) || /^(?:present|current|now|ongoing)$/i.test(endRaw);
      const url = normalizeUrl(item.url || item.liveUrl);
      const githubUrl = normalizeUrl(item.githubUrl || item.github);
      const normalizedAch = normalizeAchievements(item.achievements || item.highlights);
      const { description, achievements } = extractMisplacedDescriptionBullets(
        asString(item.description),
        normalizedAch,
        document.lines
      );
      return {
        id: `proj_${nanoid(8)}`,
        name: asString(item.name || item.title),
        description,
        techStack: asStringArray(item.techStack || item.technologies),
        startDate: normalizeDate(item.startDate),
        endDate: isCurrent ? undefined : normalizeDate(endRaw) || undefined,
        current: isCurrent,
        ...(url ? { url } : {}),
        ...(githubUrl ? { githubUrl } : {}),
        achievements,
      };
    })
    .filter((p) => Boolean(p.name || p.description || p.achievements.length));

  const seenCerts = new Set<string>();
  const certifications: ParsedCertification[] = [];
  if (Array.isArray(aiRaw.certifications)) {
    for (const rawCert of aiRaw.certifications) {
      if (!rawCert || typeof rawCert !== 'object') continue;
      const item = rawCert as Record<string, unknown>;
      const name = asString(item.name);
      const issuer = asString(item.issuer);
      if (!name) continue;
      const key = `${name.toLowerCase()}|${issuer.toLowerCase()}`;
      if (seenCerts.has(key)) continue;
      seenCerts.add(key);
      const certUrl = normalizeUrl(item.url);
      certifications.push({
        id: `cert_${nanoid(8)}`,
        name,
        issuer,
        issueDate: normalizeDate(item.issueDate || item.date),
        ...(normalizeDate(item.expiryDate) ? { expiryDate: normalizeDate(item.expiryDate) } : {}),
        ...(asString(item.credentialId) ? { credentialId: asString(item.credentialId) } : {}),
        ...(certUrl ? { url: certUrl } : {}),
      });
    }
  }

  const additionalInfo: ParsedAdditionalInfoItem[] = (
    Array.isArray(aiRaw.additionalInfo) ? aiRaw.additionalInfo : []
  )
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => {
      const title = asString(item.title) || 'Additional Information';
      let contentItems = asStringArray(item.content);
      // Guard against LLMs placing programming languages (e.g., TypeScript, JavaScript) into Additional Info -> Languages
      if (/^(?:(?:spoken|programming)\s+)?languages?$/i.test(title)) {
        contentItems = contentItems.filter((entry) => !isProgrammingSkillToken(entry, seenSkills));
      }
      return {
        id: `add_${nanoid(8)}`,
        title,
        content: contentItems,
      };
    })
    .filter((a) => a.content.length > 0);

  const populatedCanonical: Record<Exclude<CanonicalSectionType, 'custom'>, boolean> = {
    summary: Boolean(summary),
    skills: skills.length > 0,
    experience: experience.length > 0,
    projects: projects.length > 0,
    education: education.length > 0,
    certifications: certifications.length > 0,
    'additional-info': additionalInfo.length > 0,
  };

  const customSections: ParsedCustomSection[] = (
    Array.isArray(aiRaw.customSections) ? aiRaw.customSections : []
  )
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => ({
      id: `cust_${nanoid(8)}`,
      title: asString(item.title) || 'Custom Section',
      content: asString(item.content),
      order: DEFAULT_SECTION_ORDER_PRIORITY.custom + idx,
    }))
    .filter((c) => Boolean(c.content) && !isDuplicateCustomSection(c.title, c.content, populatedCanonical, skills));

  // Anti-hallucination sanity check: reject if AI returned nothing meaningful while Phase 1 had data
  const aiPopulatedSections =
    (summary ? 1 : 0) +
    (experience.length > 0 ? 1 : 0) +
    (education.length > 0 ? 1 : 0) +
    (skills.length > 0 ? 1 : 0) +
    (projects.length > 0 ? 1 : 0) +
    (certifications.length > 0 ? 1 : 0) +
    (additionalInfo.length > 0 ? 1 : 0) +
    (customSections.length > 0 ? 1 : 0);

  if (aiPopulatedSections === 0 && !personalInfo.fullName && deterministic.meta.sectionReports.length > 0) {
    throw new Error('AI returned empty resume content; falling back to deterministic parse');
  }

  // Build canonical default sectionOrder and sectionReports
  const sectionOrder: ParsedSectionMetadata[] = [];
  const sectionReports: SectionParseReport[] = [];

  const addCanonical = (
    type: CanonicalSectionType,
    itemCount: number,
    rawPreview: string
  ) => {
    if (itemCount <= 0) return;
    sectionOrder.push({
      id: type,
      type,
      title: DEFAULT_SECTION_TITLES[type],
      enabled: true,
      order: DEFAULT_SECTION_ORDER_PRIORITY[type],
    });
    sectionReports.push({
      sectionId: type,
      detectedHeading: DEFAULT_SECTION_TITLES[type],
      mappedType: type,
      confidence: 'high',
      matchReason: 'content-inferred',
      itemCount,
      rawText: rawPreview,
    });
  };

  addCanonical('summary', summary ? 1 : 0, summary);
  addCanonical('skills', skills.length, skills.map((s) => s.name).join(', '));
  addCanonical(
    'experience',
    experience.length,
    experience.map((e) => `${e.jobTitle}${e.company ? ` at ${e.company}` : ''}`).join('\n')
  );
  addCanonical('projects', projects.length, projects.map((p) => p.name).join('\n'));
  addCanonical(
    'education',
    education.length,
    education.map((e) => `${e.degree}${e.institution ? ` - ${e.institution}` : ''}`).join('\n')
  );
  addCanonical(
    'certifications',
    certifications.length,
    certifications.map((c) => c.name).join('\n')
  );
  addCanonical(
    'additional-info',
    additionalInfo.length,
    additionalInfo.map((a) => `${a.title}: ${a.content.join(', ')}`).join('\n')
  );

  customSections.forEach((cs, idx) => {
    sectionOrder.push({
      id: cs.id,
      type: 'custom',
      title: cs.title,
      enabled: true,
      order: DEFAULT_SECTION_ORDER_PRIORITY.custom + idx,
    });
    sectionReports.push({
      sectionId: cs.id,
      detectedHeading: cs.title,
      mappedType: 'custom',
      confidence: 'medium',
      matchReason: 'custom-fallback',
      itemCount: 1,
      rawText: cs.content,
    });
  });

  sectionOrder.sort((a, b) => a.order - b.order);
  sectionOrder.forEach((s, idx) => {
    s.order = idx;
    if (s.type === 'custom') {
      const cs = customSections.find((c) => c.id === s.id);
      if (cs) cs.order = idx;
    }
  });

  const warnings: string[] = [];
  if (!personalInfo.fullName) warnings.push('Could not detect your full name — please fill it in below.');
  if (!personalInfo.email) warnings.push('No email address was detected.');
  if (document.layoutType === 'two-column') {
    warnings.push('Two-column layout detected — please verify entries below.');
  }

  let confidence = 0;
  if (personalInfo.fullName) confidence += 20;
  if (personalInfo.email) confidence += 12;
  if (personalInfo.phone || personalInfo.location) confidence += 8;
  if (personalInfo.title || personalInfo.linkedin || personalInfo.github) confidence += 8;
  if (sectionReports.length > 0) {
    confidence += Math.min(52, 26 + sectionReports.length * 7);
  }
  const overallConfidence = Math.max(deterministic.meta.overallConfidence, Math.min(98, confidence));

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

  return {
    suggestedTitle: personalInfo.fullName
      ? `${personalInfo.fullName}'s Resume`
      : deterministic.suggestedTitle,
    suggestedTemplateId: deterministic.suggestedTemplateId,
    content,
    meta: {
      ...deterministic.meta,
      overallConfidence,
      sectionReports,
      warnings,
      unmappedLines: [],
      aiEnhanced: true,
      aiAvailable: true,
      aiProvider: providerLabel,
    },
  };
}
