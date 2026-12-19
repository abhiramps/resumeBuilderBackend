import { nanoid } from 'nanoid';
import {
  CanonicalSectionType,
  ClassifiedSectionBlock,
  ConfidenceLevel,
  DocumentLine,
  SectionMatchReason,
} from '../../types/parser.types';
import {
  ACTION_VERBS,
  ADDITIONAL_INFO_SUBSECTIONS,
  CERTIFICATION_ISSUERS,
  DEGREE_PATTERNS,
  INSTITUTION_KEYWORDS,
  JOB_TITLE_KEYWORDS,
  SECTION_HEADING_ALIASES,
  SKILL_TO_CATEGORY_MAP,
} from './dictionaries';
import { extractDateRange, hasDateRange } from './utils/date.utils';
import {
  headingSimilarity,
  normalizeHeading,
  stripBullet,
} from './utils/text-similarity.utils';

export interface SectionClassificationResult {
  headerLines: DocumentLine[];
  sections: ClassifiedSectionBlock[];
  unmappedLines: string[];
}

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const URL_REGEX = /(?:https?:\/\/|www\.|linkedin\.com|github\.com)/i;
const PHONE_REGEX = /(?:\+?\d[\d\s().-]{8,}\d)/;

/** Pre-flattened alias table for fast lookup */
const FLAT_ALIASES: Array<{ type: CanonicalSectionType; alias: string; normalized: string }> =
  (() => {
    const entries: Array<{ type: CanonicalSectionType; alias: string; normalized: string }> = [];
    for (const [type, aliases] of Object.entries(SECTION_HEADING_ALIASES) as Array<
      [CanonicalSectionType, string[]]
    >) {
      for (const alias of aliases) {
        entries.push({ type, alias, normalized: normalizeHeading(alias) });
      }
    }
    return entries;
  })();

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Match a heading string against our 250+ alias table using exact then fuzzy similarity.
 */
export function matchHeadingToSectionType(rawHeading: string): {
  type: CanonicalSectionType | null;
  score: number;
  matchReason: SectionMatchReason | null;
} {
  const normalized = normalizeHeading(rawHeading);
  if (!normalized || normalized.length > 52) {
    return { type: null, score: 0, matchReason: null };
  }

  // Tier 1: Exact normalized match
  for (const entry of FLAT_ALIASES) {
    if (entry.normalized === normalized) {
      return { type: entry.type, score: 1, matchReason: 'exact-heading' };
    }
  }

  // Tier 2: Fuzzy similarity (Levenshtein + Dice bigrams + stemmed token overlap)
  let bestType: CanonicalSectionType | null = null;
  let bestScore = 0;

  for (const entry of FLAT_ALIASES) {
    const sim = headingSimilarity(normalized, entry.normalized);
    if (sim > bestScore) {
      bestScore = sim;
      bestType = entry.type;
    }
  }

  if (bestType && bestScore >= 0.78) {
    return { type: bestType, score: bestScore, matchReason: 'fuzzy-heading' };
  }

  return { type: null, score: bestScore, matchReason: null };
}

/**
 * Score how likely a DocumentLine is to be a visual/structural section header.
 */
function scoreVisualHeader(
  line: DocumentLine,
  lineIdx: number,
  medianFontSize: number,
  medianGap: number
): number {
  const text = line.text.trim();
  if (!text) return 0;

  // Hard disqualifiers
  if (line.isBullet) return 0;
  if (EMAIL_REGEX.test(text) || URL_REGEX.test(text) || PHONE_REGEX.test(text)) return 0;
  if (hasDateRange(text)) return 0;
  // Never treat an institution name (e.g. "KERALA TECHNOLOGICAL UNIVERSITY, TRIVANDRUM")
  // or degree line as a novel section header
  if (INSTITUTION_KEYWORDS.test(text) || DEGREE_PATTERNS.some((rx) => rx.test(text))) return 0;

  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 6 || text.length > 52) return 0;
  // Sentences ending in a period are almost never section headings
  if (/[.!?]$/.test(text) && !/\b(?:etc|inc|jr|sr)\.$/i.test(text)) return 0;
  // Key-value skill lines like "Languages: Python, Java, Go" are body content, not headers
  if (text.includes(':') && text.split(':')[1].trim().length > 0) return 0;
  // Pipe-separated metadata lines ("Senior Engineer | Acme Corp") are entries, not headers
  if (text.includes('|') || text.includes('•')) return 0;
  // Comma-separated lists or "ENTITY, LOCATION" lines are body content, not headers
  if (text.includes(',')) return 0;

  let score = 0;

  // Font size larger than body median
  if (line.maxFontSize >= medianFontSize + 1.2) score += 0.35;
  else if (line.maxFontSize >= medianFontSize + 0.5) score += 0.18;

  // Bold / ALL CAPS styling
  if (line.isAllCaps) score += 0.3;
  if (line.isBold) score += 0.25;

  // Preceded by noticeable vertical gap
  if (lineIdx > 0 && line.gapAbove >= Math.max(medianGap * 1.4, 8)) {
    score += 0.2;
  }

  // Concise 1-4 word heading
  if (words.length <= 4) score += 0.15;

  // Trailing colon with nothing after it (e.g., "Skills:")
  if (/:\s*$/.test(text)) score += 0.15;

  // Slight penalty for line 0 (typically the candidate's full name!)
  if (lineIdx === 0) score -= 0.6;

  return Math.max(0, Math.min(1, score));
}

/**
 * Tier 3: Content-driven structural classifier for unknown/creative headings.
 * Inspects the body lines underneath a heading to infer its true section type.
 */
export function inferSectionTypeFromContent(
  heading: string,
  bodyLines: DocumentLine[]
): { type: CanonicalSectionType; confidence: ConfidenceLevel; matchReason: SectionMatchReason } {
  if (bodyLines.length === 0) {
    return { type: 'custom', confidence: 'low', matchReason: 'custom-fallback' };
  }

  const normalizedHeading = normalizeHeading(heading);
  if (ADDITIONAL_INFO_SUBSECTIONS.has(normalizedHeading)) {
    return { type: 'additional-info', confidence: 'high', matchReason: 'exact-heading' };
  }

  const texts = bodyLines.map((l) => l.text.trim()).filter(Boolean);
  const fullText = texts.join('\n');
  const fullLower = fullText.toLowerCase();

  // 1. Skills score
  let skillTokenHits = 0;
  let totalShortTokens = 0;
  let categorizedSkillLines = 0;
  for (const t of texts) {
    const stripped = stripBullet(t);
    const colonParts = stripped.split(':');
    const bodyPart =
      colonParts.length === 2 && colonParts[0].length <= 30 && colonParts[1].trim().length > 0
        ? (categorizedSkillLines++, colonParts[1])
        : stripped;
    const tokens = bodyPart
      .split(/[,|•·;/]+/)
      .map((tok) => tok.replace(/\(.*?\)/g, '').trim().toLowerCase())
      .filter((tok) => tok.length > 0 && tok.split(/\s+/).length <= 4);
    totalShortTokens += tokens.length;
    for (const tok of tokens) {
      if (SKILL_TO_CATEGORY_MAP.has(tok)) skillTokenHits++;
    }
  }
  // 4. Projects score (compute before finalizing skillsScore so "Tech Stack:" + GitHub URLs boost projects, not skills)
  const hasGithubOrDemo =
    /github\.com|gitlab\.com|vercel\.app|netlify\.app|herokuapp|live demo|source code/i.test(
      fullText
    ) ||
    bodyLines.some((l) => l.links.some((u) => /github\.com|gitlab\.com/i.test(u)));
  const hasTechStackLabel = /\b(?:tech\s*stack|technologies|built\s+with|tools\s+used|stack)\s*:/i.test(
    fullText
  );
  const bulletLines = bodyLines.filter((l) => l.isBullet).length;
  const dateRangeLines = texts.filter((t) => extractDateRange(t) !== null).length;
  const hasLongBulletSentences = bodyLines.some(
    (l) => l.isBullet && stripBullet(l.text).split(/\s+/).length >= 6
  );

  const skillDensity = totalShortTokens > 0 ? skillTokenHits / totalShortTokens : 0;
  const skillsScore =
    (skillTokenHits >= 4 && skillDensity >= 0.3 ? 0.65 : 0) +
    (categorizedSkillLines >= 2 ? 0.25 : 0) +
    (skillDensity >= 0.5 ? 0.2 : 0) -
    (hasGithubOrDemo ? 0.5 : 0) -
    (hasTechStackLabel ? 0.4 : 0) -
    (hasLongBulletSentences ? 0.35 : 0);

  // 2. Education score
  const hasDegree = DEGREE_PATTERNS.some((rx) => rx.test(fullText));
  const hasInstitution = INSTITUTION_KEYWORDS.test(fullText);
  const hasGpa = /\b(?:gpa|cgpa|grade|cum laude|dean'?s list|coursework)\b/i.test(fullText);
  const educationScore =
    (hasDegree ? 0.5 : 0) + (hasInstitution ? 0.35 : 0) + (hasGpa ? 0.2 : 0);

  // 3. Experience score
  const words = fullLower.split(/[^a-z-]+/).filter(Boolean);
  const jobTitleHits = words.filter((w) => JOB_TITLE_KEYWORDS.has(w)).length;
  const actionVerbStarts = texts.filter((t) => {
    const firstWord = stripBullet(t).split(/\s+/)[0]?.toLowerCase() || '';
    return ACTION_VERBS.has(firstWord);
  }).length;
  const experienceScore =
    (dateRangeLines >= 1 ? 0.35 : 0) +
    (dateRangeLines >= 2 ? 0.2 : 0) +
    (jobTitleHits >= 2 ? 0.25 : 0) +
    (bulletLines >= 2 || actionVerbStarts >= 2 ? 0.2 : 0) -
    (hasDegree && hasInstitution ? 0.45 : 0);

  const projectsScore =
    (hasGithubOrDemo ? 0.5 : 0) +
    (hasTechStackLabel ? 0.45 : 0) +
    (bulletLines >= 1 && dateRangeLines === 0 && !hasInstitution ? 0.2 : 0);

  // 5. Certifications score
  const issuerHits = CERTIFICATION_ISSUERS.filter((iss) => fullLower.includes(iss)).length;
  const hasCertWord = /\b(?:certified|certificate|certification|credential|license|badge)\b/i.test(
    fullText
  );
  const certificationsScore =
    (hasCertWord ? 0.45 : 0) +
    (issuerHits >= 1 ? 0.3 : 0) +
    (issuerHits >= 2 ? 0.2 : 0) -
    (bulletLines >= 4 ? 0.3 : 0);

  // 6. Summary score (compact prose without bullets or date ranges)
  const totalWords = fullText.split(/\s+/).length;
  const summaryScore =
    bulletLines === 0 &&
    dateRangeLines === 0 &&
    texts.length <= 6 &&
    totalWords >= 15 &&
    totalWords <= 140 &&
    !hasDegree &&
    skillDensity < 0.35
      ? 0.65
      : 0;

  const candidates: Array<{ type: CanonicalSectionType; score: number }> = [
    { type: 'skills', score: skillsScore },
    { type: 'education', score: educationScore },
    { type: 'experience', score: experienceScore },
    { type: 'projects', score: projectsScore },
    { type: 'certifications', score: certificationsScore },
    { type: 'summary', score: summaryScore },
  ];

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];

  if (best && best.score >= 0.55) {
    return {
      type: best.type,
      confidence: best.score >= 0.8 ? 'high' : 'medium',
      matchReason: 'content-inferred',
    };
  }

  // Compact list of short items -> additional-info; otherwise preserve as custom section
  const avgLineLen = texts.reduce((s, t) => s + t.length, 0) / Math.max(texts.length, 1);
  if (texts.length <= 8 && avgLineLen <= 85 && (bulletLines > 0 || texts.every((t) => t.length <= 90))) {
    return { type: 'additional-info', confidence: 'low', matchReason: 'custom-fallback' };
  }

  return { type: 'custom', confidence: 'low', matchReason: 'custom-fallback' };
}

/**
 * Segment a ParsedDocument's lines into Header Lines + Classified Section Blocks.
 */
export function classifyDocumentSections(lines: DocumentLine[]): SectionClassificationResult {
  if (lines.length === 0) {
    return { headerLines: [], sections: [], unmappedLines: [] };
  }

  const medianFontSize = median(lines.map((l) => l.maxFontSize));
  const nonZeroGaps = lines.map((l) => l.gapAbove).filter((g) => g > 0);
  const medianGap = median(nonZeroGaps) || 4;

  // Step 1: Identify all section header line indices
  interface HeaderMarker {
    lineIdx: number;
    headingText: string;
    matchedType: CanonicalSectionType | null;
    matchScore: number;
    matchReason: SectionMatchReason | null;
    visualScore: number;
  }

  const markers: HeaderMarker[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const visualScore = scoreVisualHeader(line, i, medianFontSize, medianGap);
    const headingMatch = matchHeadingToSectionType(line.text);

    // Accept as a section boundary if:
    // (a) Exact heading match and not an obvious body sentence/bullet/date line (visualScore >= 0.15 or exact standalone heading)
    // (b) Strong fuzzy heading match (>= 0.80) + reasonable visual header cue (>= 0.25)
    // (c) Very strong visual header cue (>= 0.65) even if heading text is completely novel/creative!
    const isExactStandalone =
      headingMatch.matchReason === 'exact-heading' &&
      !line.isBullet &&
      !hasDateRange(line.text) &&
      !EMAIL_REGEX.test(line.text) &&
      line.text.trim().split(/\s+/).length <= 5 &&
      i > 0;

    const isFuzzyHeader =
      headingMatch.matchReason === 'fuzzy-heading' &&
      headingMatch.score >= 0.8 &&
      visualScore >= 0.25 &&
      i > 0;

    const isNovelVisualHeader =
      visualScore >= 0.65 &&
      i >= 2 &&
      // Avoid mistaking a company/job title line directly followed by dates as a section header
      !(i + 1 < lines.length && hasDateRange(lines[i + 1].text) && !line.isAllCaps && line.maxFontSize <= medianFontSize + 1.0);

    if (isExactStandalone || isFuzzyHeader || isNovelVisualHeader) {
      // Avoid creating a header for a line right after another header (e.g., subtitle)
      const prevMarker = markers[markers.length - 1];
      if (prevMarker && prevMarker.lineIdx === i - 1 && !isExactStandalone) {
        continue;
      }

      markers.push({
        lineIdx: i,
        headingText: line.text.replace(/:\s*$/, '').trim(),
        matchedType: headingMatch.type,
        matchScore: headingMatch.score,
        matchReason: headingMatch.matchReason,
        visualScore,
      });
    }
  }

  // Step 2: Slice lines into header zone + raw section slices
  const firstSectionIdx = markers.length > 0 ? markers[0].lineIdx : lines.length;
  const rawHeaderLines = lines.slice(0, firstSectionIdx);

  // Detect unlabeled summary paragraph sitting at the bottom of the header zone
  const headerLines: DocumentLine[] = [];
  const unlabeledSummaryLines: DocumentLine[] = [];
  let inUnlabeledSummary = false;

  for (let i = 0; i < rawHeaderLines.length; i++) {
    const line = rawHeaderLines[i];
    const t = line.text.trim();
    const isContactOrTitle =
      EMAIL_REGEX.test(t) ||
      URL_REGEX.test(t) ||
      PHONE_REGEX.test(t) ||
      i < 2 ||
      t.split(/\s+/).length <= 8;

    if (!inUnlabeledSummary && i >= 2 && !isContactOrTitle && t.length >= 60 && !line.isBullet) {
      inUnlabeledSummary = true;
    }

    if (inUnlabeledSummary) {
      unlabeledSummaryLines.push(line);
    } else {
      headerLines.push(line);
    }
  }

  const sections: ClassifiedSectionBlock[] = [];
  let orderCounter = 0;

  if (unlabeledSummaryLines.length > 0) {
    sections.push({
      sectionId: `sec_${nanoid(6)}`,
      detectedHeading: 'Professional Summary',
      mappedType: 'summary',
      confidence: 'medium',
      matchReason: 'positional',
      lines: unlabeledSummaryLines,
      rawText: unlabeledSummaryLines.map((l) => l.text).join('\n'),
      order: orderCounter++,
    });
  }

  // Step 3: Finalize each marked section (running Tier 3 content classifier when needed)
  for (let m = 0; m < markers.length; m++) {
    const marker = markers[m];
    const start = marker.lineIdx + 1;
    const end = m + 1 < markers.length ? markers[m + 1].lineIdx : lines.length;
    const bodyLines = lines.slice(start, end);
    if (bodyLines.length === 0) continue;

    let mappedType: CanonicalSectionType;
    let confidence: ConfidenceLevel;
    let matchReason: SectionMatchReason;

    if (marker.matchedType && marker.matchReason === 'exact-heading') {
      mappedType = marker.matchedType;
      confidence = 'high';
      matchReason = 'exact-heading';
    } else if (marker.matchedType && marker.matchReason === 'fuzzy-heading') {
      mappedType = marker.matchedType;
      confidence = marker.matchScore >= 0.88 ? 'high' : 'medium';
      matchReason = 'fuzzy-heading';
    } else {
      const inferred = inferSectionTypeFromContent(marker.headingText, bodyLines);
      mappedType = inferred.type;
      confidence = inferred.confidence;
      matchReason = inferred.matchReason;
    }

    sections.push({
      sectionId: `sec_${nanoid(6)}`,
      detectedHeading: marker.headingText,
      mappedType,
      confidence,
      matchReason,
      lines: bodyLines,
      rawText: bodyLines.map((l) => l.text).join('\n'),
      order: orderCounter++,
    });
  }

  // Fallback if NO section headers were detected at all (e.g. raw unstructured resume text)
  const unmappedLines: string[] = [];
  if (markers.length === 0 && lines.length > 5) {
    const remaining = lines.slice(Math.min(5, lines.length));
    if (remaining.length > 0) {
      const inferred = inferSectionTypeFromContent('Resume Content', remaining);
      sections.push({
        sectionId: `sec_${nanoid(6)}`,
        detectedHeading: 'Imported Content',
        mappedType: inferred.type === 'summary' ? 'summary' : 'custom',
        confidence: 'low',
        matchReason: 'custom-fallback',
        lines: remaining,
        rawText: remaining.map((l) => l.text).join('\n'),
        order: orderCounter++,
      });
    }
  }

  return { headerLines, sections, unmappedLines };
}
