import { nanoid } from 'nanoid';
import { DocumentLine, ParsedProject } from '../../../types/parser.types';
import { ACTION_VERBS, SKILL_TO_CATEGORY_MAP } from '../dictionaries';
import { extractDateRange, extractSingleDate, stripDateSpan } from '../utils/date.utils';
import { stripBullet } from '../utils/text-similarity.utils';

const TECH_STACK_LABEL_REGEX =
  /^(?:tech(?:nologies|\s*stack)?|tools(?:\s*used)?|built\s+with|stack|skills\s+used)\s*[:\-–]\s*(.+)$/i;

const URL_REGEX = /https?:\/\/[^\s<>()|,;]+/gi;

function normalizeUrl(raw: string): string {
  const cleaned = raw.trim().replace(/[.,;)]+$/, '');
  if (!cleaned) return '';
  return /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
}

function looksLikeTechList(segment: string): boolean {
  const tokens = segment
    .split(/[,/•·]+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length < 2) return false;
  const hits = tokens.filter((t) => SKILL_TO_CATEGORY_MAP.has(t)).length;
  return hits / tokens.length >= 0.45;
}

/**
 * Parse a Projects section block into structured ParsedProject entries.
 */
export function parseProjectsSection(lines: DocumentLine[]): {
  projects: ParsedProject[];
  defaultedMonthCount: number;
} {
  if (lines.length === 0) return { projects: [], defaultedMonthCount: 0 };

  const chunks: Array<{ headerLine: DocumentLine; bodyLines: DocumentLine[] }> = [];
  let current: { headerLine: DocumentLine; bodyLines: DocumentLine[] } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.text.trim();
    const isTechLine = TECH_STACK_LABEL_REGEX.test(stripBullet(t));

    const startsNewProject =
      !current ||
      (!line.isBullet &&
        !isTechLine &&
        current.bodyLines.length > 0 &&
        (line.isBold ||
          line.gapAbove >= 8 ||
          extractDateRange(t) !== null ||
          t.includes('|') ||
          line.links.length > 0));

    if (startsNewProject) {
      current = { headerLine: line, bodyLines: [] };
      chunks.push(current);
    } else if (current) {
      current.bodyLines.push(line);
    }
  }

  const projects: ParsedProject[] = [];
  let defaultedMonthCount = 0;

  for (const chunk of chunks) {
    let headerText = stripBullet(chunk.headerLine.text);
    let startDate = '';
    let endDate: string | undefined;
    let currentFlag = false;
    const techStack = new Set<string>();
    let url: string | undefined;
    let githubUrl: string | undefined;

    const collectUrls = (text: string, embeddedLinks: string[]) => {
      const candidates = [...embeddedLinks, ...(text.match(URL_REGEX) || [])];
      for (const c of candidates) {
        const norm = normalizeUrl(c);
        if (!norm) continue;
        if (norm.toLowerCase().includes('github.com')) {
          if (!githubUrl) githubUrl = norm;
        } else if (!url) {
          url = norm;
        }
      }
    };

    collectUrls(headerText, chunk.headerLine.links);
    headerText = headerText.replace(URL_REGEX, ' ').trim();

    // Extract date range or single date from header
    const dr = extractDateRange(headerText);
    if (dr) {
      startDate = dr.startDate;
      endDate = dr.current ? undefined : dr.endDate;
      currentFlag = dr.current;
      if (dr.defaultedMonth) defaultedMonthCount++;
      headerText = stripDateSpan(headerText, dr.matchedText);
    } else {
      const single = extractSingleDate(headerText);
      if (single) {
        startDate = single.date;
        if (single.defaultedMonth) defaultedMonthCount++;
        headerText = stripDateSpan(headerText, single.matchedText);
      }
    }

    // Split header on "|" or "—" to detect inline tech stack (e.g. "ResumeBuilder | React, Node.js, Postgres")
    const headerParts = headerText
      .split(/\s*[|—]\s*|\s+[-–]\s+/)
      .map((p) => p.trim())
      .filter(Boolean);

    let name = headerParts[0] || headerText;
    const descriptionParts: string[] = [];
    const achievements: string[] = [];

    for (let p = 1; p < headerParts.length; p++) {
      const part = headerParts[p];
      if (/^(?:github|source|code|demo|live|link)$/i.test(part)) continue;
      if (looksLikeTechList(part)) {
        part
          .split(/[,•·]+/)
          .map((t) => t.trim())
          .filter(Boolean)
          .forEach((t) => techStack.add(t));
      } else if (!descriptionParts.length && part.length > 20) {
        descriptionParts.push(part);
      }
    }

    // Parse body lines
    for (const line of chunk.bodyLines) {
      collectUrls(line.text, line.links);
      const cleaned = stripBullet(line.text).replace(URL_REGEX, '').trim();
      if (!cleaned) continue;

      const techMatch = cleaned.match(TECH_STACK_LABEL_REGEX);
      if (techMatch) {
        techMatch[1]
          .split(/[,|•·;]+/)
          .map((t) => t.trim())
          .filter(Boolean)
          .forEach((t) => techStack.add(t));
        continue;
      }

      if (!startDate) {
        const bodyDr = extractDateRange(cleaned);
        if (bodyDr && cleaned.length <= bodyDr.matchedText.length + 12) {
          startDate = bodyDr.startDate;
          endDate = bodyDr.current ? undefined : bodyDr.endDate;
          currentFlag = bodyDr.current;
          if (bodyDr.defaultedMonth) defaultedMonthCount++;
          continue;
        }
      }

      if (line.isBullet) {
        achievements.push(cleaned);
      } else if (achievements.length > 0) {
        achievements[achievements.length - 1] =
          `${achievements[achievements.length - 1]} ${cleaned}`.replace(/\s+/g, ' ').trim();
      } else {
        descriptionParts.push(cleaned);
      }
    }

    // Handle vector-bulleted PDFs where bullet glyphs are drawn as graphics (isBullet === false for all lines)
    let description = descriptionParts.join(' ').replace(/\s+/g, ' ').trim();
    if (achievements.length === 0 && description) {
      const isActionStart = (s: string) => {
        const first = (s.split(/[\s,;:]+/)[0] || '').toLowerCase().replace(/[^a-z-]/g, '');
        return ACTION_VERBS.has(first);
      };
      // Preserve any short non-punctuated subtitle line(s) at the start (e.g. "Policy Information Management")
      let splitIdx = 0;
      while (
        splitIdx < descriptionParts.length &&
        !isActionStart(descriptionParts[splitIdx]) &&
        !/[.!?]$/.test(descriptionParts[splitIdx]) &&
        descriptionParts[splitIdx].split(/\s+/).length <= 8
      ) {
        splitIdx++;
      }
      const subtitleText = descriptionParts.slice(0, splitIdx).join(' ').trim();
      const bodyText = descriptionParts.slice(splitIdx).join(' ').replace(/\s+/g, ' ').trim();
      const sentences = bodyText
        .split(/(?<=[.!?])\s+(?=[A-Z])/)
        .map((s) => s.trim())
        .filter(Boolean);
      const actionCount = sentences.filter(isActionStart).length;
      if (sentences.length >= 2 && actionCount >= 2) {
        const firstActionIdx = sentences.findIndex(isActionStart);
        const leadingDesc = [subtitleText, ...sentences.slice(0, firstActionIdx)].filter(Boolean).join(' ');
        description = leadingDesc;
        achievements.push(...sentences.slice(firstActionIdx));
      }
    }

    name = name.replace(/[:|–—-]+$/, '').trim();
    if (!name && !description && achievements.length === 0) continue;

    projects.push({
      id: `proj_${nanoid(8)}`,
      name: name || 'Project',
      description,
      techStack: Array.from(techStack),
      startDate,
      endDate,
      current: currentFlag,
      ...(url ? { url } : {}),
      ...(githubUrl ? { githubUrl } : {}),
      achievements,
    });
  }

  return { projects, defaultedMonthCount };
}
