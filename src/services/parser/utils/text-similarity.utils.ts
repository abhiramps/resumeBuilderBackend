/**
 * Deterministic NLP text normalization, stemming, and similarity utilities.
 * Used to accurately match non-standard, misspelled, or compound resume headings.
 */

const STOP_WORDS = new Set([
  'my',
  'the',
  'a',
  'an',
  'of',
  'in',
  'on',
  'at',
  'for',
  'to',
  'with',
  'and',
  'or',
  '&',
]);

/**
 * Normalize a candidate section heading by removing numbering, bullets, icons,
 * trailing colons, and excess whitespace.
 */
export function normalizeHeading(raw: string): string {
  return raw
    .replace(/^[\d]+\s*[.):\-–—]\s*/, '') // leading "01. " or "1) "
    .replace(/^[\u2022\u25CF\u25AA\u25B8\u25BA\u2023\u2043\-*#>]+\s*/, '') // leading bullets/symbols
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ') // strip emoji/icons
    .replace(/[:|•·–—_=~]+$/g, '') // trailing punctuation/dividers
    .replace(/^[:|•·–—_=~]+/g, '')
    .replace(/['’]/g, '') // "Where I've Worked" -> "Where Ive Worked"
    .replace(/[^a-zA-Z0-9&\s/-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Lightweight suffix stemmer tailored to resume vocabulary.
 */
export function lightStem(word: string): string {
  let w = word.toLowerCase().trim();
  if (w.length <= 3) return w;

  const suffixes = [
    'ications',
    'ication',
    'izations',
    'ization',
    'ments',
    'ment',
    'ships',
    'ship',
    'ities',
    'ility',
    'ations',
    'ation',
    'ences',
    'ence',
    'ances',
    'ance',
    'ings',
    'ing',
    'ies',
    'ied',
    'ers',
    'es',
    'ed',
    's',
  ];

  for (const suffix of suffixes) {
    if (w.endsWith(suffix) && w.length - suffix.length >= 3) {
      w = w.slice(0, -suffix.length);
      break;
    }
  }
  return w;
}

/**
 * Tokenize and stem a heading, stripping stop words.
 */
export function tokenizeHeading(raw: string): string[] {
  const normalized = normalizeHeading(raw);
  return normalized
    .split(/[\s/&,-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !STOP_WORDS.has(t));
}

/**
 * Standard Levenshtein edit distance between two strings.
 */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);

  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }

  return prev[b.length];
}

/**
 * Normalized Levenshtein similarity in [0, 1].
 */
export function levenshteinSimilarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshteinDistance(a, b) / maxLen;
}

/**
 * Dice coefficient over character bigrams (robust to minor spelling variations).
 */
export function diceBigramSimilarity(a: string, b: string): number {
  const s1 = a.replace(/\s+/g, '');
  const s2 = b.replace(/\s+/g, '');
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) return 0;

  const bigrams = new Map<string, number>();
  for (let i = 0; i < s1.length - 1; i++) {
    const bg = s1.slice(i, i + 2);
    bigrams.set(bg, (bigrams.get(bg) || 0) + 1);
  }

  let intersection = 0;
  for (let i = 0; i < s2.length - 1; i++) {
    const bg = s2.slice(i, i + 2);
    const count = bigrams.get(bg) || 0;
    if (count > 0) {
      bigrams.set(bg, count - 1);
      intersection++;
    }
  }

  return (2 * intersection) / (s1.length - 1 + (s2.length - 1));
}

/**
 * Combined fuzzy heading similarity combining exact token stem overlap,
 * Levenshtein similarity, and bigram Dice similarity.
 */
export function headingSimilarity(candidateRaw: string, aliasRaw: string): number {
  const cand = normalizeHeading(candidateRaw);
  const alias = normalizeHeading(aliasRaw);
  if (!cand || !alias) return 0;
  if (cand === alias) return 1;

  // Check whole-string similarity (great for single-word typos like "Experiance" vs "Experience")
  const lev = levenshteinSimilarity(cand, alias);
  const dice = diceBigramSimilarity(cand, alias);
  const stringScore = Math.max(lev, dice);

  // Check stemmed token Jaccard + fuzzy token match
  const candTokens = tokenizeHeading(cand).map(lightStem);
  const aliasTokens = tokenizeHeading(alias).map(lightStem);
  if (candTokens.length === 0 || aliasTokens.length === 0) return stringScore;

  let matched = 0;
  for (const ct of candTokens) {
    let bestToken = 0;
    for (const at of aliasTokens) {
      if (ct === at) {
        bestToken = 1;
        break;
      }
      const sim = levenshteinSimilarity(ct, at);
      if (sim >= 0.78 && sim > bestToken) {
        bestToken = sim;
      }
    }
    matched += bestToken;
  }

  const unionSize = new Set([...candTokens, ...aliasTokens]).size;
  const tokenScore = unionSize > 0 ? matched / Math.max(candTokens.length, aliasTokens.length) : 0;

  // Boost when all alias tokens appear inside a slightly embellished candidate
  // e.g. "My Technical Skills & Core Stack" containing "technical skills"
  let aliasCoverage = 0;
  for (const at of aliasTokens) {
    if (candTokens.some((ct) => ct === at || levenshteinSimilarity(ct, at) >= 0.82)) {
      aliasCoverage++;
    }
  }
  const coverageScore =
    aliasTokens.length >= 1 && candTokens.length <= 5
      ? (aliasCoverage / aliasTokens.length) * (aliasTokens.length >= 2 ? 0.92 : 0.82)
      : 0;

  return Math.min(1, Math.max(stringScore, tokenScore, coverageScore));
}

/**
 * Check if a line starts with a bullet glyph or list marker.
 */
export function isBulletLine(text: string): boolean {
  return /^\s*(?:[\u2022\u25CF\u25CB\u25AA\u25AB\u25A0\u25B8\u25BA\u25B6\u2023\u2043\u00B7\u2219\u27A2\u2713\u2714➤➢▪▫●○◦·‣•]|[-–—*+]\s+)/.test(
    text
  );
}

/**
 * Strip leading bullet glyph from a line.
 */
export function stripBullet(text: string): string {
  return text
    .replace(
      /^\s*(?:[\u2022\u25CF\u25CB\u25AA\u25AB\u25A0\u25B8\u25BA\u25B6\u2023\u2043\u00B7\u2219\u27A2\u2713\u2714➤➢▪▫●○◦·‣•]\s*|[-–—*+]\s+)/,
      ''
    )
    .trim();
}
