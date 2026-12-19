import { DocumentLine, ParsedPersonalInfo } from '../../../types/parser.types';
import {
  COMMON_COUNTRIES_AND_CITIES,
  JOB_TITLE_KEYWORDS,
  US_CA_STATE_CODES,
} from '../dictionaries';
import { hasDateRange } from '../utils/date.utils';

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const PHONE_CANDIDATE_REGEX =
  /(?:(?:\(\s*(?:\+|00)\d{1,3}\s*\)|(?:\+|00)\d{1,3})[\s.-]?)?(?:\(\d{2,5}\)[\s.-]?|\d{2,5}[\s.-]?)\d{3,5}[\s.-]?\d{3,5}(?:[\s.-]?\d{1,4})?/g;
const LINKEDIN_REGEX = /(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[a-zA-Z0-9_-]+\/?/i;
const GITHUB_REGEX = /(?:https?:\/\/)?(?:www\.)?github\.com\/[a-zA-Z0-9_-]+(?:\/)?(?=\s|$|[|•·,)])/i;
const GENERIC_URL_REGEX =
  /(?:https?:\/\/)?(?:www\.)?[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.(?:dev|io|me|com|org|net|co|app|design|tech|ai|xyz|site|in|uk|ca|de)(?:\/[^\s|•·,)]*)?/gi;

function normalizeUrl(raw: string): string {
  const cleaned = raw.trim().replace(/[.,;)]+$/, '');
  if (!cleaned) return '';
  if (/^https?:\/\//i.test(cleaned)) return cleaned;
  return `https://${cleaned}`;
}

function extractPhone(text: string): string {
  const matches = text.match(PHONE_CANDIDATE_REGEX);
  if (!matches) return '';

  for (const candidate of matches) {
    const trimmed = candidate.trim();
    // Reject date ranges like "2020 - 2024" or "01/2020 - 12/2024"
    if (hasDateRange(trimmed)) continue;
    if (/^(?:19|20)\d{2}\s*[-–—]\s*(?:19|20)\d{2}$/.test(trimmed)) continue;

    const digits = trimmed.replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 15) {
      return trimmed;
    }
  }
  return '';
}

function isLikelyLocationSegment(seg: string): boolean {
  const cleaned = seg
    .replace(/^(?:location|address|based\s+in)\s*:\s*/i, '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .trim();
  if (!cleaned || cleaned.length > 55 || cleaned.length < 3) return false;
  if (EMAIL_REGEX.test(cleaned) || /https?:\/\/|linkedin\.com|github\.com/i.test(cleaned)) {
    return false;
  }
  if (extractPhone(cleaned)) return false;

  // "San Francisco, CA" or "Toronto, ON" or "Austin, TX 78701"
  const cityStateMatch = cleaned.match(/^[A-Za-z][A-Za-z.\s'-]{1,28},\s*([A-Z]{2})(?:\s+\d{5})?$/);
  if (cityStateMatch && US_CA_STATE_CODES.has(cityStateMatch[1])) {
    return true;
  }

  // "Bengaluru, India" / "London, UK" / "Remote" / "San Francisco, California"
  const low = cleaned.toLowerCase();
  if (COMMON_COUNTRIES_AND_CITIES.has(low)) return true;

  const commaParts = low.split(',').map((p) => p.trim());
  if (commaParts.length >= 2 && commaParts.length <= 3) {
    if (commaParts.some((p) => COMMON_COUNTRIES_AND_CITIES.has(p))) {
      return true;
    }
    if (
      commaParts.length === 2 &&
      commaParts[0].split(/\s+/).length <= 3 &&
      commaParts[1].split(/\s+/).length <= 2 &&
      !/\d{4}/.test(cleaned)
    ) {
      // Check that neither part is a job title word
      const tokens = low.split(/[^a-z]+/);
      const titleHits = tokens.filter((t) => JOB_TITLE_KEYWORDS.has(t)).length;
      if (titleHits === 0) return true;
    }
  }

  return false;
}

function extractLocation(lines: DocumentLine[]): string {
  for (const line of lines) {
    // Explicit "Location: ..." label
    const explicit = line.text.match(/(?:location|address)\s*:\s*([^|•·\n]+)/i);
    if (explicit && explicit[1].trim()) {
      return explicit[1].trim();
    }

    // Split contact line on common separators (|, •, ·, —, double spaces)
    const segments = line.text
      .split(/\s*[|•·▪◦]\s*|\s{3,}/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const seg of segments) {
      if (isLikelyLocationSegment(seg)) {
        return seg
          .replace(/^(?:location|address|based\s+in)\s*:\s*/i, '')
          .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
          .trim();
      }
    }
  }
  return '';
}

function countJobTitleHits(text: string): number {
  const words = text
    .toLowerCase()
    .split(/[^a-z-]+/)
    .filter(Boolean);
  return words.filter((w) => JOB_TITLE_KEYWORDS.has(w)).length;
}

/**
 * Extract the dominant largest-font text cluster from a banner line that mixes
 * a big Name on the left with smaller Email/Phone contact info on the right.
 */
function extractLargestFontNameFragment(line: DocumentLine): string | null {
  if (!line.items || line.items.length < 2) return null;
  const maxFs = Math.max(...line.items.map((it) => it.fontSize));
  const minFs = Math.min(...line.items.map((it) => it.fontSize));
  // Only split when there's a clear typographic hierarchy on the same horizontal row
  if (maxFs - minFs < 3) return null;

  const largeItems = line.items
    .filter((it) => it.fontSize >= maxFs * 0.85 && it.text.trim().length > 0)
    .sort((a, b) => a.x - b.x);
  if (largeItems.length === 0) return null;

  const text = largeItems
    .map((it) => it.text.trim())
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text || null;
}

/**
 * Strip embedded emails, URLs, phones, and bullets from a mixed header line
 * to test whether the leading prefix is a clean full name.
 */
function extractCleanedNameFragment(line: DocumentLine): string {
  const fontCluster = extractLargestFontNameFragment(line);
  if (fontCluster) return fontCluster;

  let text = line.text.trim();
  // Strip email, URLs, and phone numbers
  text = text
    .replace(new RegExp(EMAIL_REGEX.source, 'g'), ' | ')
    .replace(/(?:https?:\/\/|www\.)[^\s|•·]+/gi, ' | ')
    .replace(PHONE_CANDIDATE_REGEX, ' | ');

  return text.split(/\s*[|•·—–]\s*/)[0].replace(/\s+/g, ' ').trim();
}

/**
 * Score a candidate line for being the candidate's Full Name.
 */
function scoreNameCandidate(
  line: DocumentLine,
  index: number,
  maxFontSizeInHeader: number
): { score: number; candidateName: string } {
  const rawText = line.text.trim();
  if (!rawText) return { score: -10, candidateName: '' };

  const hasFontSplitBanner = extractLargestFontNameFragment(line) !== null;
  const hasContactNoise =
    EMAIL_REGEX.test(rawText) ||
    /https?:\/\/|linkedin\.com|github\.com/i.test(rawText) ||
    Boolean(extractPhone(rawText));

  // If line has contact info, only allow it as a name candidate when either:
  // (a) the name sits in a distinctly larger font on the same banner row, or
  // (b) it's line 0 and stripping contact tokens leaves a clean 2-4 word name.
  if (hasContactNoise && !hasFontSplitBanner && index > 0) {
    return { score: -10, candidateName: '' };
  }

  const primary = hasContactNoise
    ? extractCleanedNameFragment(line)
    : rawText.split(/\s*[|•—–-]\s*/)[0].trim();

  if (!primary || /\d/.test(primary) || primary.includes(':') || primary.includes('@')) {
    return { score: -8, candidateName: '' };
  }

  const words = primary.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 4) return { score: -4, candidateName: '' };
  if (!words.every((w) => /^[A-Za-z][A-Za-z.'-]*$/.test(w))) {
    return { score: -5, candidateName: '' };
  }

  let score = 0;
  if (line.maxFontSize >= maxFontSizeInHeader - 0.5 && maxFontSizeInHeader > 11) score += 4;
  if (hasFontSplitBanner) score += 2.5;
  if (index === 0) score += 2.5;
  else if (index === 1) score += 1.0;
  if (line.isBold) score += 1.5;
  if (line.isAllCaps) score += 0.8;

  // Penalize if it looks like a job title or a location
  const titleHits = countJobTitleHits(primary);
  if (titleHits > 0) score -= titleHits * 3;
  if (isLikelyLocationSegment(primary)) score -= 4;

  // Bonus for Title Case words
  const isTitleCase = words.every((w) => /^[A-Z][a-z.'-]*$/.test(w));
  if (isTitleCase) score += 1.5;

  return { score, candidateName: primary };
}

/**
 * Score a candidate line for being the candidate's Role / Professional Title headline.
 */
function scoreRoleCandidate(line: DocumentLine, index: number, nameLineIdx: number): number {
  if (index === nameLineIdx) return -10;
  const text = line.text.trim();
  if (!text || text.length > 85) return -10;
  if (EMAIL_REGEX.test(text) || /https?:\/\/|linkedin\.com|github\.com/i.test(text)) return -10;
  if (extractPhone(text)) return -10;
  if (hasDateRange(text)) return -8;
  if (isLikelyLocationSegment(text)) return -8;

  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 1 || words.length > 10) return -6;

  let score = 0;
  const titleHits = countJobTitleHits(text);
  score += titleHits * 2.5;
  if (nameLineIdx >= 0 && index === nameLineIdx + 1) score += 2.5;
  else if (nameLineIdx >= 0 && index === nameLineIdx + 2) score += 1.0;
  if (line.isBold || line.isItalic) score += 0.8;
  if (/[|/]/.test(text) && titleHits > 0) score += 0.8;

  return score;
}

/**
 * Extract PersonalInfo from the header zone (with full-document fallback for email/phone/links
 * when a 2-column resume places contact info inside a sidebar).
 */
export function parsePersonalInfo(
  headerLines: DocumentLine[],
  allLines: DocumentLine[],
  documentHyperlinks: string[]
): ParsedPersonalInfo {
  const searchPool = headerLines.length > 0 ? headerLines : allLines.slice(0, 12);
  const headerText = searchPool.map((l) => l.text).join('\n');
  const fullTopText = allLines
    .slice(0, Math.min(35, allLines.length))
    .map((l) => l.text)
    .join('\n');

  // 1. Email
  let email = headerText.match(EMAIL_REGEX)?.[0] || fullTopText.match(EMAIL_REGEX)?.[0] || '';
  if (!email) {
    const mailto = documentHyperlinks.find((u) => u.toLowerCase().startsWith('mailto:'));
    if (mailto) {
      email = mailto.replace(/^mailto:/i, '').split('?')[0].trim();
    }
  }

  // 2. Phone
  const phone = extractPhone(headerText) || extractPhone(fullTopText);

  // 3. Links (combine visible text + PDF/DOCX hyperlink annotations)
  const allCandidateLinks = new Set<string>(documentHyperlinks);
  for (const line of searchPool) {
    for (const u of line.links) allCandidateLinks.add(u);
  }
  const textToScanLinks = `${headerText}\n${fullTopText}`;
  const liMatch = textToScanLinks.match(LINKEDIN_REGEX);
  if (liMatch) allCandidateLinks.add(liMatch[0]);
  const ghMatch = textToScanLinks.match(GITHUB_REGEX);
  if (ghMatch) allCandidateLinks.add(ghMatch[0]);
  const genericMatches = headerText.match(GENERIC_URL_REGEX) || [];
  for (const m of genericMatches) {
    // Skip email domains
    if (email && email.toLowerCase().endsWith(m.toLowerCase())) continue;
    allCandidateLinks.add(m);
  }

  let linkedin: string | undefined;
  let github: string | undefined;
  let portfolio: string | undefined;
  let website: string | undefined;

  for (const rawLink of allCandidateLinks) {
    if (/^mailto:|^tel:/i.test(rawLink)) continue;
    const norm = normalizeUrl(rawLink);
    const low = norm.toLowerCase();

    if (!linkedin && low.includes('linkedin.com/in/')) {
      linkedin = norm;
    } else if (!github && /^https?:\/\/(?:www\.)?github\.com\/[a-zA-Z0-9_-]+\/?$/i.test(norm)) {
      github = norm;
    } else if (
      !low.includes('linkedin.com') &&
      !low.includes('github.com') &&
      !low.includes('twitter.com') &&
      !low.includes('facebook.com') &&
      !low.includes('instagram.com')
    ) {
      if (!portfolio) portfolio = norm;
      else if (!website && norm !== portfolio) website = norm;
    }
  }

  // Fallback for github links that point to a repo if no profile link was found
  if (!github) {
    for (const rawLink of allCandidateLinks) {
      const norm = normalizeUrl(rawLink);
      const repoMatch = norm.match(/^(https?:\/\/(?:www\.)?github\.com\/[a-zA-Z0-9_-]+)/i);
      if (repoMatch) {
        github = repoMatch[1];
        break;
      }
    }
  }

  // 4. Full Name (weighted feature scoring, supporting banner lines with Name + Contact on same row)
  const maxFontSizeInHeader = Math.max(...searchPool.map((l) => l.maxFontSize), 10);
  let bestNameIdx = -1;
  let bestNameScore = 0;
  let bestCandidateName = '';
  for (let i = 0; i < Math.min(searchPool.length, 8); i++) {
    const { score, candidateName } = scoreNameCandidate(searchPool[i], i, maxFontSizeInHeader);
    if (score > bestNameScore && candidateName) {
      bestNameScore = score;
      bestNameIdx = i;
      bestCandidateName = candidateName;
    }
  }

  let fullName = '';
  let inlineRole = '';
  if (bestNameIdx >= 0) {
    fullName = bestCandidateName;
    const rawNameLine = searchPool[bestNameIdx].text.trim();
    const pipeParts = rawNameLine.split(/\s*[|—–]\s*/);
    if (
      pipeParts.length >= 2 &&
      !EMAIL_REGEX.test(pipeParts[1]) &&
      !extractPhone(pipeParts[1]) &&
      countJobTitleHits(pipeParts[1]) > 0
    ) {
      inlineRole = pipeParts[1].trim();
    }
  }

  // Normalize ALL CAPS name to Title Case (e.g., "JANE DOE" -> "Jane Doe")
  if (fullName && fullName === fullName.toUpperCase() && fullName.length > 3) {
    fullName = fullName
      .toLowerCase()
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }

  // 5. Role / Professional Title
  let title = inlineRole;
  if (!title) {
    let bestRoleIdx = -1;
    let bestRoleScore = 1.5;
    for (let i = 0; i < Math.min(searchPool.length, 8); i++) {
      const score = scoreRoleCandidate(searchPool[i], i, bestNameIdx);
      if (score > bestRoleScore) {
        bestRoleScore = score;
        bestRoleIdx = i;
      }
    }
    if (bestRoleIdx >= 0) {
      title = searchPool[bestRoleIdx].text.trim();
    }
  }

  // 6. Location
  const location = extractLocation(searchPool) || extractLocation(allLines.slice(0, 20));

  return {
    fullName,
    title,
    email,
    phone,
    location,
    ...(linkedin ? { linkedin } : {}),
    ...(github ? { github } : {}),
    ...(portfolio ? { portfolio } : {}),
    ...(website ? { website } : {}),
  };
}
