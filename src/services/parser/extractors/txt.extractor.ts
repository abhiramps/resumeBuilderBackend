import { DocumentLine, ParsedDocument, RawTextItem } from '../../../types/parser.types';
import { isBulletLine } from '../utils/text-similarity.utils';

const DECORATIVE_DIVIDER_REGEX = /^[-–—=_*~•·|]{3,}$/;
const URL_REGEX = /https?:\/\/[^\s<>()]+/gi;

function isAllCapsText(text: string): boolean {
  const letters = text.replace(/[^a-zA-Z]/g, '');
  return letters.length >= 2 && letters === letters.toUpperCase();
}

/**
 * Extract structured DocumentLines from plain text (.txt file or pasted resume text).
 */
export function extractTextDocument(rawText: string): ParsedDocument {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\t/g, '  ');
  const rawLines = normalized.split('\n');

  const lines: DocumentLine[] = [];
  const allHyperlinks = new Set<string>();
  let blankLinesBefore = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      blankLinesBefore++;
      continue;
    }

    // If previous line was underlined with === or ---, mark previous line as a prominent header
    if (DECORATIVE_DIVIDER_REGEX.test(trimmed)) {
      if (lines.length > 0 && (trimmed.startsWith('=') || trimmed.startsWith('-'))) {
        const prev = lines[lines.length - 1];
        prev.isBold = true;
        prev.maxFontSize = Math.max(prev.maxFontSize, 14);
      }
      blankLinesBefore++;
      continue;
    }

    // Detect markdown-style headings (# Heading, ## Heading)
    const mdHeadingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    const cleanText = mdHeadingMatch ? mdHeadingMatch[2].trim() : trimmed;
    const isMdBold = /^\*\*(.+)\*\*$/.test(cleanText);
    const finalText = isMdBold ? cleanText.slice(2, -2).trim() : cleanText;

    const leadingSpaces = raw.length - raw.trimStart().length;
    const isAllCaps = isAllCapsText(finalText);
    const isBold = Boolean(mdHeadingMatch) || isMdBold || (isAllCaps && finalText.length <= 45);
    const fontSize = mdHeadingMatch
      ? mdHeadingMatch[1].length === 1
        ? 18
        : 14
      : i === 0 && !isBulletLine(finalText) && finalText.length <= 40
        ? 16
        : 10.5;

    const links = Array.from(finalText.match(URL_REGEX) || []);
    for (const url of links) allHyperlinks.add(url);

    const y = Math.max(0, 800 - lines.length * 14);
    const item: RawTextItem = {
      text: finalText,
      x: leadingSpaces * 4,
      y,
      width: finalText.length * fontSize * 0.5,
      height: fontSize,
      fontSize,
      fontName: isBold ? 'Bold' : 'Regular',
      isBold,
      isItalic: false,
      isAllCaps,
      page: 1,
      hyperlink: links[0],
    };

    lines.push({
      text: finalText,
      items: [item],
      page: 1,
      x: item.x,
      y,
      width: item.width,
      height: item.height,
      maxFontSize: fontSize,
      isBold,
      isItalic: false,
      isAllCaps,
      isBullet: isBulletLine(finalText),
      indent: leadingSpaces,
      gapAbove: blankLinesBefore > 0 ? 12 * Math.min(blankLinesBefore, 2) : 2,
      column: 0,
      links,
    });

    blankLinesBefore = 0;
  }

  return {
    lines,
    pageCount: 1,
    layoutType: 'single-column',
    isScannedPdf: false,
    rawText: lines.map((l) => l.text).join('\n'),
    hyperlinks: Array.from(allHyperlinks),
  };
}
