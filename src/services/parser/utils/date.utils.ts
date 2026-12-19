/**
 * Resume date and date-range parser.
 * Normalizes diverse resume date notations into frontend-compatible `YYYY-MM` strings.
 */

export interface ParsedDateRange {
  startDate: string; // YYYY-MM or ''
  endDate?: string; // YYYY-MM or undefined when current
  current: boolean;
  matchedText: string;
  startIndex: number;
  endIndex: number;
  defaultedMonth: boolean;
}

const MONTH_MAP: Record<string, string> = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12',
  // Seasons mapped to representative start months
  spring: '03',
  summer: '06',
  fall: '09',
  autumn: '09',
  winter: '01',
  q1: '01',
  q2: '04',
  q3: '07',
  q4: '10',
};

const MONTH_TOKEN =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|spring|summer|fall|autumn|winter|q[1-4])';

const YEAR_TOKEN = "(?:(?:19|20)\\d{2}|['’]\\d{2})";

const PRESENT_TOKEN = '(?:present|current(?:ly)?|now|ongoing|till\\s+date|to\\s+date|date)';

const SINGLE_DATE_PATTERN = `(?:(?:expected\\s+|anticipated\\s+|graduating\\s+)?(?:${MONTH_TOKEN}\\.?\\s*,?\\s*${YEAR_TOKEN}|(?:0?[1-9]|1[0-2])\\s*[/-]\\s*(?:19|20)\\d{2}|(?:19|20)\\d{2}\\s*[/-]\\s*(?:0?[1-9]|1[0-2])|(?:19|20)\\d{2}))`;

const DATE_RANGE_REGEX = new RegExp(
  `(${SINGLE_DATE_PATTERN})\\s*(?:[-–—~]|\\bto\\b|\\bthrough\\b|\\buntil\\b)\\s*(${PRESENT_TOKEN}|${SINGLE_DATE_PATTERN})`,
  'i'
);

const SINGLE_DATE_REGEX = new RegExp(`\\b(${SINGLE_DATE_PATTERN})\\b`, 'i');

function normalizeYear(raw: string): string | null {
  const cleaned = raw.replace(/['’]/g, '').trim();
  if (/^(19|20)\d{2}$/.test(cleaned)) {
    return cleaned;
  }
  if (/^\d{2}$/.test(cleaned)) {
    const num = parseInt(cleaned, 10);
    return num >= 50 ? `19${cleaned}` : `20${cleaned}`;
  }
  return null;
}

/**
 * Parse a single date token into `YYYY-MM`.
 */
export function parseSingleDate(raw: string): { value: string; defaultedMonth: boolean } | null {
  const text = raw
    .replace(/^(?:expected|anticipated|graduating|issued|valid\s+until|expires?)\s+/i, '')
    .trim();

  // 1. Month + Year (e.g., "Jan 2022", "September, 2021", "Sep '21")
  const monthYearMatch = text.match(
    new RegExp(`^(${MONTH_TOKEN})\\.?\\s*,?\\s*(${YEAR_TOKEN})$`, 'i')
  );
  if (monthYearMatch) {
    const monthKey = monthYearMatch[1].toLowerCase().replace(/\.$/, '');
    const month = MONTH_MAP[monthKey];
    const year = normalizeYear(monthYearMatch[2]);
    if (month && year) {
      return { value: `${year}-${month}`, defaultedMonth: false };
    }
  }

  // 2. MM/YYYY or MM-YYYY
  const mmYyyyMatch = text.match(/^(0?[1-9]|1[0-2])\s*[/-]\s*((?:19|20)\d{2})$/);
  if (mmYyyyMatch) {
    const month = mmYyyyMatch[1].padStart(2, '0');
    return { value: `${mmYyyyMatch[2]}-${month}`, defaultedMonth: false };
  }

  // 3. YYYY-MM or YYYY/MM
  const yyyyMmMatch = text.match(/^((?:19|20)\d{2})\s*[/-]\s*(0?[1-9]|1[0-2])$/);
  if (yyyyMmMatch) {
    const month = yyyyMmMatch[2].padStart(2, '0');
    return { value: `${yyyyMmMatch[1]}-${month}`, defaultedMonth: false };
  }

  // 4. Year only (e.g., "2022") -> default month to 01 for editor dropdown compatibility
  const yearOnlyMatch = text.match(/^((?:19|20)\d{2})$/);
  if (yearOnlyMatch) {
    return { value: `${yearOnlyMatch[1]}-01`, defaultedMonth: true };
  }

  return null;
}

/**
 * Extract the first date range (e.g. "Jan 2021 - Present") from a line of text.
 */
export function extractDateRange(text: string): ParsedDateRange | null {
  const match = text.match(DATE_RANGE_REGEX);
  if (!match || match.index === undefined) return null;

  const rawStart = match[1].trim();
  const rawEnd = match[2].trim();

  const parsedStart = parseSingleDate(rawStart);
  if (!parsedStart) return null;

  const isPresent = new RegExp(`^${PRESENT_TOKEN}$`, 'i').test(rawEnd);
  if (isPresent) {
    return {
      startDate: parsedStart.value,
      endDate: undefined,
      current: true,
      matchedText: match[0],
      startIndex: match.index,
      endIndex: match.index + match[0].length,
      defaultedMonth: parsedStart.defaultedMonth,
    };
  }

  const parsedEnd = parseSingleDate(rawEnd);
  if (!parsedEnd) return null;

  return {
    startDate: parsedStart.value,
    endDate: parsedEnd.value,
    current: false,
    matchedText: match[0],
    startIndex: match.index,
    endIndex: match.index + match[0].length,
    defaultedMonth: parsedStart.defaultedMonth || parsedEnd.defaultedMonth,
  };
}

/**
 * Extract a single standalone date (e.g., graduation date or certification issue date).
 */
export function extractSingleDate(text: string): {
  date: string;
  matchedText: string;
  startIndex: number;
  endIndex: number;
  defaultedMonth: boolean;
} | null {
  // First prefer a full Month+Year or MM/YYYY match before falling back to bare year
  const monthOrSlash = text.match(
    new RegExp(
      `\\b(?:expected\\s+|anticipated\\s+)?(?:${MONTH_TOKEN}\\.?\\s*,?\\s*${YEAR_TOKEN}|(?:0?[1-9]|1[0-2])\\s*[/-]\\s*(?:19|20)\\d{2}|(?:19|20)\\d{2}\\s*[/-]\\s*(?:0?[1-9]|1[0-2]))\\b`,
      'i'
    )
  );
  if (monthOrSlash && monthOrSlash.index !== undefined) {
    const parsed = parseSingleDate(monthOrSlash[0]);
    if (parsed) {
      return {
        date: parsed.value,
        matchedText: monthOrSlash[0],
        startIndex: monthOrSlash.index,
        endIndex: monthOrSlash.index + monthOrSlash[0].length,
        defaultedMonth: parsed.defaultedMonth,
      };
    }
  }

  const match = text.match(SINGLE_DATE_REGEX);
  if (!match || match.index === undefined) return null;

  const parsed = parseSingleDate(match[1]);
  if (!parsed) return null;

  return {
    date: parsed.value,
    matchedText: match[0],
    startIndex: match.index,
    endIndex: match.index + match[0].length,
    defaultedMonth: parsed.defaultedMonth,
  };
}

/**
 * Strip a matched date or date range cleanly from a header line, tidying stray pipes/parens.
 */
export function stripDateSpan(text: string, matchedText: string): string {
  return text
    .replace(matchedText, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/\[\s*\]/g, ' ')
    .replace(/^\s*[|•·,–—-]+\s*/, '')
    .replace(/\s*[|•·,–—-]+\s*$/, '')
    .replace(/\s*\|\s*\|/g, ' | ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Quick check whether a line contains a date range.
 */
export function hasDateRange(text: string): boolean {
  return extractDateRange(text) !== null;
}
