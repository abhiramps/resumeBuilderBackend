import { nanoid } from 'nanoid';
import { DocumentLine, ParsedSkill } from '../../../types/parser.types';
import { SKILL_TO_CATEGORY_MAP } from '../dictionaries';
import { stripBullet } from '../utils/text-similarity.utils';

const LEVEL_PATTERNS: Array<{ regex: RegExp; level: ParsedSkill['level'] }> = [
  { regex: /\b(?:expert|mastery|master|native|fluent|proficient\+|5\/5)\b/i, level: 'expert' },
  { regex: /\b(?:advanced|strong|proficient|4\/5)\b/i, level: 'advanced' },
  { regex: /\b(?:beginner|basic|familiar|foundational|novice|learning|1\/5|2\/5)\b/i, level: 'beginner' },
  { regex: /\b(?:intermediate|working|moderate|3\/5)\b/i, level: 'intermediate' },
];

/**
 * Split a comma/pipe/bullet list while preserving commas inside parentheses
 * e.g., "AWS (EC2, S3, Lambda), Docker, Kubernetes" -> ["AWS (EC2, S3, Lambda)", "Docker", "Kubernetes"]
 */
function splitRespectingParens(input: string): string[] {
  const results: string[] = [];
  let current = '';
  let depth = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '(' || ch === '[') {
      depth++;
      current += ch;
    } else if (ch === ')' || ch === ']') {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (depth === 0 && (ch === ',' || ch === '|' || ch === ';' || ch === '•' || ch === '·' || ch === '▪')) {
      if (current.trim()) results.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) results.push(current.trim());
  return results;
}

function extractLevelAndCleanName(raw: string): { name: string; level: ParsedSkill['level'] } {
  let text = raw.trim();
  let level: ParsedSkill['level'] = 'intermediate';

  // Check parenthetical level: "Python (Expert)" or "React (4 years)"
  const parenMatch = text.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
  if (parenMatch) {
    const inner = parenMatch[2];
    for (const lp of LEVEL_PATTERNS) {
      if (lp.regex.test(inner)) {
        level = lp.level;
        text = parenMatch[1].trim();
        break;
      }
    }
  } else {
    // Check dash level: "Python - Advanced"
    const dashMatch = text.match(/^(.+?)\s+[-–—]\s+([A-Za-z+\s]+)$/);
    if (dashMatch) {
      for (const lp of LEVEL_PATTERNS) {
        if (lp.regex.test(dashMatch[2])) {
          level = lp.level;
          text = dashMatch[1].trim();
          break;
        }
      }
    }
  }

  return { name: text.replace(/\.+$/, '').trim(), level };
}

function autoCategorizeSkill(skillName: string): string {
  const lower = skillName.toLowerCase();
  const exact = SKILL_TO_CATEGORY_MAP.get(lower);
  if (exact) return exact;

  // Strip parenthetical details (e.g. "AWS (EC2, S3)" -> "aws")
  const base = lower.replace(/\s*\(.*?\)\s*/g, '').trim();
  const baseMatch = SKILL_TO_CATEGORY_MAP.get(base);
  if (baseMatch) return baseMatch;

  // Partial match for multi-word skills like "Apache Kafka" or "React Native CLI"
  for (const [key, cat] of SKILL_TO_CATEGORY_MAP.entries()) {
    if (key.length >= 3 && (base === key || base.startsWith(`${key} `) || base.endsWith(` ${key}`))) {
      return cat;
    }
  }

  return 'General';
}

/**
 * Split a PDF line containing multiple horizontally spaced skill columns
 * (e.g. a 2- or 3-column bulleted grid like "• React.Js   • JavaScript   • Agile Methodology")
 * using item X-coordinate gaps when raw items are available.
 */
function splitGridColumnsFromLine(line: DocumentLine): string[] | null {
  if (!line.items || line.items.length < 2) return null;
  const sorted = [...line.items]
    .filter((it) => it.text.trim().length > 0)
    .sort((a, b) => a.x - b.x);
  if (sorted.length < 2) return null;

  const groups: string[] = [];
  let current = sorted[0].text;
  let hasWideColumnGap = false;

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const gap = curr.x - (prev.x + prev.width);
    const colGapThreshold = Math.max(curr.fontSize, prev.fontSize, 10) * 2.2;
    const isInlineBullet = /^[\u2022\u25CF\u25CB\u25AA\u25B8•·]$/.test(curr.text.trim());

    if (gap > colGapThreshold || isInlineBullet) {
      if (gap > colGapThreshold) hasWideColumnGap = true;
      const cleaned = stripBullet(current).trim();
      if (cleaned) groups.push(cleaned);
      current = isInlineBullet ? '' : curr.text;
    } else {
      const spaceThreshold = Math.max(curr.fontSize, prev.fontSize) * 0.18;
      const needsSpace =
        current.length > 0 &&
        gap > spaceThreshold &&
        !current.endsWith(' ') &&
        !curr.text.startsWith(' ');
      current += (needsSpace ? ' ' : '') + curr.text;
    }
  }

  const lastCleaned = stripBullet(current).trim();
  if (lastCleaned) groups.push(lastCleaned);

  return hasWideColumnGap && groups.length >= 2 ? groups : null;
}

/**
 * Parse a Skills section block supporting:
 * 1. Categorized lines ("Languages: Python, TypeScript, Go")
 * 2. Multi-column PDF skill grids ("• React.Js   • JavaScript   • Agile Methodology")
 * 3. Flat comma/pipe/bullet lists ("React • Node.js • PostgreSQL • Docker")
 * 4. Parenthetical groups ("AWS (EC2, S3, Lambda)")
 * 5. Proficiency levels ("Python (Expert)")
 */
export function parseSkillsSection(lines: DocumentLine[]): ParsedSkill[] {
  const skills: ParsedSkill[] = [];
  const seen = new Set<string>();
  let activeCategory: string | null = null;

  const addSkill = (rawToken: string, explicitCategory?: string | null) => {
    const { name, level } = extractLevelAndCleanName(rawToken);
    if (!name || name.length > 60) return;
    // Ignore sentence-like prose accidentally sitting in skills
    if (name.split(/\s+/).length > 6) return;

    const dedupeKey = name.toLowerCase();
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);

    const category =
      explicitCategory && explicitCategory.trim().length >= 2
        ? explicitCategory.trim()
        : autoCategorizeSkill(name);

    skills.push({
      id: `sk_${nanoid(8)}`,
      name,
      category,
      level,
    });
  };

  for (const line of lines) {
    // Case 0: Multi-column PDF skill grid on a single horizontal row
    const gridCells = splitGridColumnsFromLine(line);
    if (gridCells) {
      for (const cell of gridCells) {
        for (const tok of splitRespectingParens(cell)) {
          addSkill(tok, activeCategory);
        }
      }
      continue;
    }

    const cleaned = stripBullet(line.text);
    if (!cleaned) continue;

    // Case 1: "Category: skill1, skill2, skill3"
    const colonIdx = cleaned.indexOf(':');
    if (colonIdx > 1 && colonIdx <= 42) {
      const potentialCat = cleaned.slice(0, colonIdx).trim();
      const rest = cleaned.slice(colonIdx + 1).trim();

      if (potentialCat && !/https?/i.test(potentialCat)) {
        if (rest.length === 0) {
          // Standalone category sub-header ("Cloud & DevOps:")
          activeCategory = potentialCat;
          continue;
        }
        const tokens = splitRespectingParens(rest);
        for (const tok of tokens) {
          addSkill(tok, potentialCat);
        }
        activeCategory = potentialCat;
        continue;
      }
    }

    // Case 2: Bold short standalone sub-category line (no commas/pipes, <= 3 words, not itself a known skill)
    if (
      line.isBold &&
      !line.isBullet &&
      !cleaned.includes(',') &&
      !cleaned.includes('|') &&
      cleaned.split(/\s+/).length <= 3 &&
      !SKILL_TO_CATEGORY_MAP.has(cleaned.toLowerCase())
    ) {
      activeCategory = cleaned;
      continue;
    }

    // Case 3: Flat or bulleted list of skills
    const tokens = splitRespectingParens(cleaned);
    for (const tok of tokens) {
      addSkill(tok, activeCategory);
    }
  }

  return skills;
}
