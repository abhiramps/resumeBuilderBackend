import { nanoid } from 'nanoid';
import { DocumentLine, ParsedWorkExperience } from '../../../types/parser.types';
import {
  ACTION_VERBS,
  COMMON_COUNTRIES_AND_CITIES,
  COMPANY_INDICATORS,
  JOB_TITLE_KEYWORDS,
  US_CA_STATE_CODES,
} from '../dictionaries';
import { extractDateRange, ParsedDateRange, stripDateSpan } from '../utils/date.utils';
import { stripBullet } from '../utils/text-similarity.utils';

const SUBHEADING_BODY_REGEX =
  /^(?:project\s*(?:title|name)?|client|team|product|environment|tech(?:nologies|\s*stack)?|key\s*(?:responsibilities|achievements)|responsibilities|role\s+summary)\s*:/i;

function scoreAsJobTitle(text: string): number {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z-]+/)
    .filter(Boolean);
  let score = 0;
  for (const tok of tokens) {
    if (JOB_TITLE_KEYWORDS.has(tok)) score += 2;
    if (COMPANY_INDICATORS.has(tok)) score -= 2.5;
  }
  return score;
}

function scoreAsCompany(text: string): number {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z.-]+/)
    .filter(Boolean);
  let score = 0;
  for (const tok of tokens) {
    if (COMPANY_INDICATORS.has(tok) || COMPANY_INDICATORS.has(tok.replace(/\.$/, ''))) {
      score += 3;
    }
    if (JOB_TITLE_KEYWORDS.has(tok)) score -= 1.5;
  }
  // Short capitalized proper-noun phrase without job words leans company
  if (score === 0 && tokens.length >= 1 && tokens.length <= 4) {
    score += 0.5;
  }
  return score;
}

function extractLocationFromPart(part: string): { location: string; remainder: string } {
  const trimmed = part.trim();
  if (!trimmed) return { location: '', remainder: '' };

  // Check whole part: "San Francisco, CA" / "Remote" / "Bengaluru, India"
  const low = trimmed.toLowerCase();
  if (COMMON_COUNTRIES_AND_CITIES.has(low)) {
    return { location: trimmed, remainder: '' };
  }
  const cityState = trimmed.match(/^([A-Za-z][A-Za-z.\s'-]{1,28},\s*([A-Z]{2}))$/);
  if (cityState && US_CA_STATE_CODES.has(cityState[2])) {
    return { location: cityState[1], remainder: '' };
  }
  const commaParts = low.split(',').map((p) => p.trim());
  if (
    commaParts.length === 2 &&
    commaParts.some((p) => COMMON_COUNTRIES_AND_CITIES.has(p)) &&
    scoreAsJobTitle(trimmed) <= 0
  ) {
    return { location: trimmed, remainder: '' };
  }

  // Trailing location in parentheses: "Acme Corp (Remote)" or "Acme Corp (Austin, TX)"
  const parenMatch = trimmed.match(/\(([^)]+)\)\s*$/);
  if (parenMatch) {
    const inner = parenMatch[1].trim();
    const innerCheck = extractLocationFromPart(inner);
    if (innerCheck.location) {
      return {
        location: innerCheck.location,
        remainder: trimmed.slice(0, parenMatch.index).trim(),
      };
    }
  }

  // Trailing ", City, ST"
  const trailingCityState = trimmed.match(/,\s*([A-Za-z][A-Za-z.\s'-]{1,24},\s*([A-Z]{2}))\s*$/);
  if (trailingCityState && US_CA_STATE_CODES.has(trailingCityState[2])) {
    return {
      location: trailingCityState[1].trim(),
      remainder: trimmed.slice(0, trailingCityState.index).trim(),
    };
  }

  return { location: '', remainder: trimmed };
}

/**
 * Given 1–3 header lines of a single experience entry, split out jobTitle, company, location, and dates.
 */
function parseEntryHeader(
  headerLines: DocumentLine[],
  inheritedCompany?: string
): {
  jobTitle: string;
  company: string;
  location: string;
  dateRange: ParsedDateRange | null;
} {
  let dateRange: ParsedDateRange | null = null;
  let location = '';
  const cleanedSegments: Array<{ text: string; isBold: boolean; isItalic: boolean }> = [];

  for (const line of headerLines) {
    let text = line.text.trim();
    if (!dateRange) {
      const dr = extractDateRange(text);
      if (dr) {
        dateRange = dr;
        text = stripDateSpan(text, dr.matchedText);
      }
    }
    if (!text) continue;

    // Split on pipes, bullets, em-dashes, " at "
    const parts = text
      .split(/\s*[|•·—]\s*|\s+[-–]\s+|\s+@\s+/)
      .map((p) => p.trim())
      .filter(Boolean);

    for (const part of parts) {
      // Handle "Senior Software Engineer at Acme Corp"
      const atMatch = part.match(/^(.+?)\s+\bat\b\s+(.+)$/i);
      if (atMatch && scoreAsJobTitle(atMatch[1]) > 0) {
        cleanedSegments.push({ text: atMatch[1].trim(), isBold: line.isBold, isItalic: line.isItalic });
        const locCheck = extractLocationFromPart(atMatch[2].trim());
        if (locCheck.location && !location) location = locCheck.location;
        if (locCheck.remainder) {
          cleanedSegments.push({ text: locCheck.remainder, isBold: line.isBold, isItalic: line.isItalic });
        }
        continue;
      }

      const locCheck = extractLocationFromPart(part);
      if (locCheck.location && !location) {
        location = locCheck.location;
        if (locCheck.remainder) {
          cleanedSegments.push({ text: locCheck.remainder, isBold: line.isBold, isItalic: line.isItalic });
        }
      } else {
        cleanedSegments.push({ text: part, isBold: line.isBold, isItalic: line.isItalic });
      }
    }
  }

  let jobTitle = '';
  let company = '';

  if (cleanedSegments.length === 1) {
    const only = cleanedSegments[0].text;
    // Check comma split: "Senior Engineer, Acme Corp"
    const commaIdx = only.indexOf(',');
    if (commaIdx > 0) {
      const left = only.slice(0, commaIdx).trim();
      const right = only.slice(commaIdx + 1).trim();
      if (scoreAsJobTitle(left) >= scoreAsJobTitle(right)) {
        jobTitle = left;
        company = right;
      } else {
        company = left;
        jobTitle = right;
      }
    } else if (inheritedCompany && scoreAsJobTitle(only) >= 0) {
      jobTitle = only;
      company = inheritedCompany;
    } else if (scoreAsJobTitle(only) >= scoreAsCompany(only)) {
      jobTitle = only;
      company = inheritedCompany || '';
    } else {
      company = only;
    }
  } else if (cleanedSegments.length >= 2) {
    const first = cleanedSegments[0];
    const second = cleanedSegments[1];

    const firstTitleScore = scoreAsJobTitle(first.text) - scoreAsCompany(first.text);
    const secondTitleScore = scoreAsJobTitle(second.text) - scoreAsCompany(second.text);

    if (firstTitleScore > secondTitleScore) {
      jobTitle = first.text;
      company = second.text;
    } else if (secondTitleScore > firstTitleScore) {
      company = first.text;
      jobTitle = second.text;
    } else if (second.isItalic && !first.isItalic) {
      // Classic academic/corporate resume: Bold Company on line 1, Italic Title on line 2
      company = first.text;
      jobTitle = second.text;
    } else {
      // Default convention: Title first, Company second
      jobTitle = first.text;
      company = second.text;
    }

    // Any 3rd segment might be location if not already found
    if (!location && cleanedSegments[2]) {
      location = cleanedSegments[2].text;
    }
  }

  return { jobTitle, company, location, dateRange };
}

/**
 * Merge wrapped bullet continuation lines into clean bullet items and extract description prose.
 */
function parseEntryBody(bodyLines: DocumentLine[]): {
  description: string;
  achievements: string[];
} {
  const descriptionParts: string[] = [];
  const achievements: string[] = [];

  for (const line of bodyLines) {
    const text = line.text.trim();
    if (!text) continue;

    if (line.isBullet) {
      achievements.push(stripBullet(text));
    } else if (SUBHEADING_BODY_REGEX.test(text)) {
      // Keep sub-project headings ("Project Title: Client manager - Guardian online") as clean standalone items
      achievements.push(text.replace(/:\s*:/g, ': ').trim());
    } else if (achievements.length > 0) {
      // Continuation line of the previous wrapped bullet
      achievements[achievements.length - 1] =
        `${achievements[achievements.length - 1]} ${text}`.replace(/\s+/g, ' ').trim();
    } else {
      descriptionParts.push(text);
    }
  }

  // Handle vector-bulleted PDFs where bullet glyphs are drawn as graphics (isBullet === false for all lines):
  // If no bullets were detected, check whether descriptionParts is actually a list of action-verb bullet sentences.
  let description = descriptionParts.join(' ').replace(/\s+/g, ' ').trim();
  if (achievements.length === 0 && description) {
    const sentences = description
      .split(/(?<=[.!?])\s+(?=[A-Z])/)
      .map((s) => s.trim())
      .filter(Boolean);
    const isActionStart = (s: string) => {
      const first = (s.split(/[\s,;:]+/)[0] || '').toLowerCase().replace(/[^a-z-]/g, '');
      return ACTION_VERBS.has(first);
    };
    const actionCount = sentences.filter(isActionStart).length;
    if (sentences.length >= 2 && actionCount >= 2) {
      const firstActionIdx = sentences.findIndex(isActionStart);
      if (firstActionIdx > 0) {
        description = sentences.slice(0, firstActionIdx).join(' ');
        achievements.push(...sentences.slice(firstActionIdx));
      } else {
        description = '';
        achievements.push(...sentences);
      }
    }
  }
  return { description, achievements };
}

/**
 * Parse a Work Experience section block into structured ParsedWorkExperience entries.
 */
export function parseExperienceSection(lines: DocumentLine[]): {
  experiences: ParsedWorkExperience[];
  defaultedMonthCount: number;
} {
  if (lines.length === 0) return { experiences: [], defaultedMonthCount: 0 };

  // Segment lines into individual job entries
  const entryChunks: Array<{ headerLines: DocumentLine[]; bodyLines: DocumentLine[] }> = [];
  let current: { headerLines: DocumentLine[]; bodyLines: DocumentLine[] } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineHasDate = extractDateRange(line.text) !== null;
    const nextLineHasDate = i + 1 < lines.length && extractDateRange(lines[i + 1].text) !== null;
    const isSubheadingBody = SUBHEADING_BODY_REGEX.test(line.text.trim());

    // Detect start of a new entry:
    // 1. First line
    // 2. After we already saw body bullets/description, a non-bullet line with a date range, OR
    //    a bold/prominent header line followed by a date line or bullets (excluding "Project Title:" subheadings!)
    const isTransitionFromBody =
      current !== null &&
      current.bodyLines.length > 0 &&
      !line.isBullet &&
      !isSubheadingBody &&
      (lineHasDate ||
        nextLineHasDate ||
        (line.isBold && line.text.length <= 90) ||
        (line.gapAbove >= 8 && line.text.length <= 90 && !/^[a-z]/.test(line.text)));

    // Also handle back-to-back roles with no bullets between them (e.g., promotion block or compact entries)
    const isNewDatedEntryWithoutBody =
      current !== null &&
      current.bodyLines.length === 0 &&
      current.headerLines.some((h) => extractDateRange(h.text) !== null) &&
      !line.isBullet &&
      !isSubheadingBody &&
      lineHasDate;

    if (!current || isTransitionFromBody || isNewDatedEntryWithoutBody) {
      current = { headerLines: [line], bodyLines: [] };
      entryChunks.push(current);
      continue;
    }

    // Still inside header zone of current entry (max 3 header lines, before any bullet or "Project Title:" subheading)
    const currentHasDate = current.headerLines.some((h) => extractDateRange(h.text) !== null);
    const looksLikeSecondHeaderLine =
      current.bodyLines.length === 0 &&
      !line.isBullet &&
      !isSubheadingBody &&
      current.headerLines.length < 3 &&
      (lineHasDate ||
        (!currentHasDate && line.text.length <= 90) ||
        (current.headerLines.length === 1 &&
          line.text.length <= 75 &&
          (line.isBold || line.isItalic || scoreAsJobTitle(line.text) > 0 || scoreAsCompany(line.text) > 0)));

    if (looksLikeSecondHeaderLine) {
      current.headerLines.push(line);
    } else {
      current.bodyLines.push(line);
    }
  }

  // Handle multi-role company promotion pattern:
  // If chunk 0 has only a company name (no date, no body) and chunk 1 has a role + date,
  // carry the company name forward!
  const experiences: ParsedWorkExperience[] = [];
  let lastCompany = '';
  let defaultedMonthCount = 0;

  for (const chunk of entryChunks) {
    const parsedHeader = parseEntryHeader(chunk.headerLines, lastCompany);
    const parsedBody = parseEntryBody(chunk.bodyLines);

    // Company-only banner line (e.g., "Google Inc." followed by 2 dated roles)
    if (
      !parsedHeader.dateRange &&
      parsedBody.achievements.length === 0 &&
      !parsedBody.description &&
      parsedHeader.company &&
      !parsedHeader.jobTitle
    ) {
      lastCompany = parsedHeader.company;
      continue;
    }

    if (parsedHeader.company) {
      lastCompany = parsedHeader.company;
    }
    if (parsedHeader.dateRange?.defaultedMonth) {
      defaultedMonthCount++;
    }

    if (!parsedHeader.jobTitle && !parsedHeader.company && !parsedBody.description && parsedBody.achievements.length === 0) {
      continue;
    }

    experiences.push({
      id: `exp_${nanoid(8)}`,
      jobTitle: parsedHeader.jobTitle || 'Role',
      company: parsedHeader.company || '',
      location: parsedHeader.location || '',
      startDate: parsedHeader.dateRange?.startDate || '',
      endDate: parsedHeader.dateRange?.current ? undefined : parsedHeader.dateRange?.endDate,
      current: parsedHeader.dateRange?.current || false,
      description: parsedBody.description,
      achievements: parsedBody.achievements,
    });
  }

  return { experiences, defaultedMonthCount };
}
