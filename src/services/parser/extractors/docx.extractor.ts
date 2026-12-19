import mammoth from 'mammoth';
import { DocumentLine, LayoutType, ParsedDocument, RawTextItem } from '../../../types/parser.types';
import { isBulletLine } from '../utils/text-similarity.utils';

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&ndash;/gi, '–')
    .replace(/&mdash;/gi, '—')
    .replace(/&bull;/gi, '•')
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractLinksFromHtml(html: string): string[] {
  const links: string[] = [];
  const hrefRegex = /href\s*=\s*["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = hrefRegex.exec(html)) !== null) {
    const url = decodeHtmlEntities(match[1]).trim();
    if (url && !url.startsWith('#')) {
      links.push(url);
    }
  }
  return Array.from(new Set(links));
}

function isAllCapsText(text: string): boolean {
  const letters = text.replace(/[^a-zA-Z]/g, '');
  return letters.length >= 2 && letters === letters.toUpperCase();
}

function makeLine(
  text: string,
  opts: {
    fontSize: number;
    isBold: boolean;
    isItalic: boolean;
    isBullet: boolean;
    gapAbove: number;
    column: number;
    links: string[];
    lineIndex: number;
  }
): DocumentLine {
  const y = Math.max(0, 800 - opts.lineIndex * 14);
  const item: RawTextItem = {
    text,
    x: opts.isBullet ? 24 : 0,
    y,
    width: text.length * opts.fontSize * 0.5,
    height: opts.fontSize,
    fontSize: opts.fontSize,
    fontName: opts.isBold ? 'Bold' : 'Regular',
    isBold: opts.isBold,
    isItalic: opts.isItalic,
    isAllCaps: isAllCapsText(text),
    page: 1,
    hyperlink: opts.links[0],
  };

  return {
    text,
    items: [item],
    page: 1,
    x: item.x,
    y,
    width: item.width,
    height: item.height,
    maxFontSize: opts.fontSize,
    isBold: opts.isBold,
    isItalic: opts.isItalic,
    isAllCaps: item.isAllCaps,
    isBullet: opts.isBullet || isBulletLine(text),
    indent: item.x,
    gapAbove: opts.gapAbove,
    column: opts.column,
    links: opts.links,
  };
}

/**
 * Parse simple HTML block elements (<h1-h6>, <p>, <li>) into DocumentLines.
 */
function parseHtmlFragmentToLines(
  html: string,
  column: number,
  counter: { value: number }
): DocumentLine[] {
  const lines: DocumentLine[] = [];
  const blockRegex = /<(h[1-6]|p|li)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;

  while ((match = blockRegex.exec(html)) !== null) {
    const tag = match[1].toLowerCase();
    const innerHtml = match[2];

    // Split internal <br> breaks into separate lines
    const subParts = innerHtml.split(/<br\s*\/?>/gi);
    for (let idx = 0; idx < subParts.length; idx++) {
      const part = subParts[idx];
      const text = stripTags(part);
      if (!text) continue;

      const links = extractLinksFromHtml(part);
      const isHeading = tag.startsWith('h');
      const headingLevel = isHeading ? parseInt(tag[1], 10) : 0;

      // Check if the majority of text inside the paragraph is bold/strong
      const boldMatches = part.match(/<(?:strong|b)(?:\s[^>]*)?>([\s\S]*?)<\/(?:strong|b)>/gi) || [];
      const boldChars = boldMatches.reduce((sum, m) => sum + stripTags(m).length, 0);
      const isBold = isHeading || (text.length > 0 && boldChars / text.length >= 0.65);

      const italicMatches = part.match(/<(?:em|i)(?:\s[^>]*)?>([\s\S]*?)<\/(?:em|i)>/gi) || [];
      const italicChars = italicMatches.reduce((sum, m) => sum + stripTags(m).length, 0);
      const isItalic = text.length > 0 && italicChars / text.length >= 0.65;

      const fontSize =
        headingLevel === 1
          ? 20
          : headingLevel === 2
            ? 15
            : headingLevel === 3
              ? 13
              : headingLevel >= 4
                ? 12
                : 10.5;

      const isBullet = tag === 'li' && idx === 0;
      const gapAbove = isHeading ? 14 : tag === 'p' && idx === 0 ? 6 : 2;

      lines.push(
        makeLine(isBullet ? `• ${text}` : text, {
          fontSize,
          isBold,
          isItalic,
          isBullet,
          gapAbove,
          column,
          links,
          lineIndex: counter.value++,
        })
      );
    }
  }

  return lines;
}

/**
 * Linearize HTML tables cleanly:
 * - If a 2-column table has multi-paragraph sidebar cells, emit Column 0 then Column 1.
 * - If a table consists of short single-line rows (e.g., "Job Title | 2021 - 2024"), join cells with " | ".
 */
function parseHtmlTableToLines(
  tableHtml: string,
  counter: { value: number }
): { lines: DocumentLine[]; isSidebarTable: boolean } {
  const rowRegex = /<tr(?:\s[^>]*)?>([\s\S]*?)<\/tr>/gi;
  const rows: string[][] = [];
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(tableHtml)) !== null) {
    const cellRegex = /<t[dh](?:\s[^>]*)?>([\s\S]*?)<\/t[dh]>/gi;
    const cells: string[] = [];
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
      cells.push(cellMatch[1]);
    }
    if (cells.length > 0) rows.push(cells);
  }

  if (rows.length === 0) return { lines: [], isSidebarTable: false };

  // Detect 2-column sidebar layout table (any cell contains >= 3 block elements)
  const hasMultiBlockCells = rows.some((cells) =>
    cells.some((cell) => (cell.match(/<(?:p|li|h[1-6])\b/gi) || []).length >= 3)
  );
  const maxCols = Math.max(...rows.map((r) => r.length));

  if (hasMultiBlockCells && maxCols === 2) {
    const leftLines: DocumentLine[] = [];
    const rightLines: DocumentLine[] = [];
    for (const cells of rows) {
      if (cells[0]) {
        leftLines.push(...parseHtmlFragmentToLines(cells[0], 0, counter));
      }
      if (cells[1]) {
        rightLines.push(...parseHtmlFragmentToLines(cells[1], 1, counter));
      }
    }
    return { lines: [...leftLines, ...rightLines], isSidebarTable: true };
  }

  // Standard tabular rows -> keep row cells together
  const lines: DocumentLine[] = [];
  for (const cells of rows) {
    const cellTexts = cells.map((c) => stripTags(c)).filter(Boolean);
    if (cellTexts.length === 0) continue;
    const joined = cellTexts.join(' | ');
    const links = extractLinksFromHtml(cells.join(' '));
    const hasBold = /<(?:strong|b|h[1-6])\b/i.test(cells[0] || '');

    lines.push(
      makeLine(joined, {
        fontSize: 10.5,
        isBold: hasBold,
        isItalic: false,
        isBullet: false,
        gapAbove: 6,
        column: 0,
        links,
        lineIndex: counter.value++,
      })
    );
  }

  return { lines, isSidebarTable: false };
}

/**
 * Extract structured DocumentLines and hyperlinks from a DOCX buffer using mammoth.
 */
export async function extractDocxDocument(buffer: Buffer): Promise<ParsedDocument> {
  const { value: html } = await mammoth.convertToHtml({ buffer });
  const allHyperlinks = extractLinksFromHtml(html);

  const lines: DocumentLine[] = [];
  const counter = { value: 0 };
  let isTwoColumn = false;

  // Split top-level HTML around <table>...</table> blocks so order is preserved
  const tableSplitRegex = /(<table(?:\s[^>]*)?>[\s\S]*?<\/table>)/gi;
  const segments = html.split(tableSplitRegex);

  for (const segment of segments) {
    if (!segment.trim()) continue;
    if (/^<table\b/i.test(segment.trim())) {
      const result = parseHtmlTableToLines(segment, counter);
      if (result.isSidebarTable) isTwoColumn = true;
      lines.push(...result.lines);
    } else {
      lines.push(...parseHtmlFragmentToLines(segment, 0, counter));
    }
  }

  // Fallback to raw text if HTML had unusual structure without standard block tags
  if (lines.length === 0) {
    const { value: raw } = await mammoth.extractRawText({ buffer });
    const rawLines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const text of rawLines) {
      lines.push(
        makeLine(text, {
          fontSize: 10.5,
          isBold: false,
          isItalic: false,
          isBullet: isBulletLine(text),
          gapAbove: 4,
          column: 0,
          links: [],
          lineIndex: counter.value++,
        })
      );
    }
  }

  const layoutType: LayoutType = isTwoColumn ? 'two-column' : 'single-column';
  const rawText = lines.map((l) => l.text).join('\n');

  return {
    lines,
    pageCount: 1,
    layoutType,
    isScannedPdf: false,
    rawText,
    hyperlinks: allHyperlinks,
  };
}
