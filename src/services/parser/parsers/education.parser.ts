import { nanoid } from 'nanoid';
import { DocumentLine, ParsedEducation } from '../../../types/parser.types';
import {
  COMMON_COUNTRIES_AND_CITIES,
  DEGREE_PATTERNS,
  INSTITUTION_KEYWORDS,
  US_CA_STATE_CODES,
} from '../dictionaries';
import {
  extractDateRange,
  extractSingleDate,
  stripDateSpan,
} from '../utils/date.utils';
import { stripBullet } from '../utils/text-similarity.utils';

const GPA_REGEX =
  /\b(?:(?:cumulative\s+)?(?:gpa|cgpa|grade\s*point\s*average)|percentage|score)\s*[:\-–]?\s*(\d(?:\.\d{1,2})?(?:\s*\/\s*(?:4(?:\.0)?|5(?:\.0)?|10(?:\.0)?|100))?|\d{2}(?:\.\d{1,2})?%)/i;

const COURSEWORK_REGEX =
  /(?:relevant\s+)?(?:coursework|courses|key\s+subjects|subjects)\s*[:\-–]\s*(.+)$/i;

function isDegreeText(text: string): boolean {
  return DEGREE_PATTERNS.some((rx) => rx.test(text));
}

function isInstitutionText(text: string): boolean {
  return INSTITUTION_KEYWORDS.test(text);
}

function extractLocation(text: string): { location: string; remainder: string } {
  const trimmed = text.trim();
  const cityState = trimmed.match(/^(.*?)[\s,|–—-]+([A-Za-z][A-Za-z.\s'-]{1,24},\s*([A-Z]{2}))$/);
  if (cityState && US_CA_STATE_CODES.has(cityState[3])) {
    return { location: cityState[2].trim(), remainder: cityState[1].trim() };
  }

  const low = trimmed.toLowerCase();
  const commaParts = low.split(',').map((p) => p.trim());
  if (
    commaParts.length === 2 &&
    commaParts.some((p) => COMMON_COUNTRIES_AND_CITIES.has(p)) &&
    !isDegreeText(trimmed) &&
    !isInstitutionText(trimmed)
  ) {
    return { location: trimmed, remainder: '' };
  }

  return { location: '', remainder: trimmed };
}

/**
 * Parse an Education section block into structured ParsedEducation items.
 */
export function parseEducationSection(lines: DocumentLine[]): {
  education: ParsedEducation[];
  defaultedMonthCount: number;
} {
  if (lines.length === 0) return { education: [], defaultedMonthCount: 0 };

  // Segment into individual education entries
  const chunks: DocumentLine[][] = [];
  let current: DocumentLine[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.text.trim();
    const isMetaDetail =
      line.isBullet ||
      GPA_REGEX.test(t) ||
      COURSEWORK_REGEX.test(t) ||
      /^(?:honors|awards|activities|thesis|dissertation|minor|concentration)\s*:/i.test(t);

    if (current.length === 0) {
      current.push(line);
      continue;
    }

    const currentHasDegree = current.some((l) => isDegreeText(l.text));
    const currentHasInst = current.some((l) => isInstitutionText(l.text));
    const lineIsNewAnchor =
      !isMetaDetail &&
      ((currentHasDegree && isDegreeText(t)) ||
        (currentHasInst && isInstitutionText(t)) ||
        (currentHasDegree && currentHasInst && (line.gapAbove >= 8 || line.isBold || extractDateRange(t) !== null)));

    if (lineIsNewAnchor) {
      chunks.push(current);
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) chunks.push(current);

  const education: ParsedEducation[] = [];
  let defaultedMonthCount = 0;

  for (const chunk of chunks) {
    let degree = '';
    let institution = '';
    let location = '';
    let startDate = '';
    let endDate: string | undefined;
    let gpa: string | undefined;
    const coursework: string[] = [];

    for (const line of chunk) {
      let text = stripBullet(line.text);
      if (!text) continue;

      // 1. Coursework
      const cwMatch = text.match(COURSEWORK_REGEX);
      if (cwMatch) {
        const items = cwMatch[1]
          .split(/[,;•·]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        coursework.push(...items);
        continue;
      }

      // 2. GPA
      const gpaMatch = text.match(GPA_REGEX);
      if (gpaMatch && !gpa) {
        gpa = gpaMatch[1].replace(/\s+/g, '');
        text = text.replace(gpaMatch[0], ' ').replace(/\s*[|•·,;]+\s*$/, '').trim();
        if (!text) continue;
      }

      // 3. Dates (range first, then single graduation date)
      if (!startDate && !endDate) {
        const dr = extractDateRange(text);
        if (dr) {
          startDate = dr.startDate;
          endDate = dr.current ? undefined : dr.endDate;
          if (dr.defaultedMonth) defaultedMonthCount++;
          text = stripDateSpan(text, dr.matchedText);
        } else {
          const single = extractSingleDate(text);
          if (single) {
            endDate = single.date;
            if (single.defaultedMonth) defaultedMonthCount++;
            text = stripDateSpan(text, single.matchedText);
          }
        }
      }

      if (!text) continue;

      // Split on pipes / bullets / dashes
      const parts = text
        .split(/\s*[|•·—]\s*|\s+[-–]\s+/)
        .map((p) => p.trim())
        .filter(Boolean);

      for (const part of parts) {
        const locRes = extractLocation(part);
        if (locRes.location && !location) {
          location = locRes.location;
        }
        const rem = locRes.remainder;
        if (!rem) continue;

        if (!degree && isDegreeText(rem)) {
          degree = rem;
        } else if (!institution && isInstitutionText(rem)) {
          institution = rem;
        } else if (!degree && institution) {
          degree = rem;
        } else if (!institution && degree) {
          institution = rem;
        } else if (!degree) {
          degree = rem;
        } else if (!institution) {
          institution = rem;
        }
      }
    }

    if (degree || institution) {
      education.push({
        id: `edu_${nanoid(8)}`,
        degree: degree || 'Degree',
        institution: institution || '',
        location,
        startDate,
        endDate,
        ...(gpa ? { gpa } : {}),
        ...(coursework.length > 0 ? { coursework } : {}),
      });
    }
  }

  return { education, defaultedMonthCount };
}
