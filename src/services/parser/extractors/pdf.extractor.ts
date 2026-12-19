import { getDocumentProxy, extractLinkItems } from 'unpdf';
import { DocumentLine, LayoutType, ParsedDocument, RawTextItem } from '../../../types/parser.types';
import { isBulletLine } from '../utils/text-similarity.utils';

interface PdfTextContentItem {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  fontName?: string;
  hasEOL?: boolean;
}

interface PdfTextStyle {
  fontFamily?: string;
  ascent?: number;
  descent?: number;
  vertical?: boolean;
}

interface LinkBox {
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const BOLD_FONT_REGEX = /bold|black|heavy|semibold|demi|medi|extrabold|ultrabold|700|800|900|\b(?:bd|b)\b/i;
const ITALIC_FONT_REGEX = /italic|oblique|\bit\b/i;
const PAGE_NUMBER_REGEX = /^(?:page\s*)?\d+(?:\s*(?:of|\/)\s*\d+)?$/i;

function isAllCapsText(text: string): boolean {
  const letters = text.replace(/[^a-zA-Z]/g, '');
  return letters.length >= 2 && letters === letters.toUpperCase();
}

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  pad = 4
): boolean {
  return (
    a.x <= b.x + b.width + pad &&
    a.x + a.width + pad >= b.x &&
    a.y <= b.y + b.height + pad &&
    a.y + a.height + pad >= b.y
  );
}

/**
 * Detect whether a page has a two-column vertical whitespace gutter.
 * Returns the split X coordinate if a strong 2-column layout is detected, else null.
 */
function detectColumnSplitX(items: RawTextItem[], pageWidth: number): number | null {
  if (items.length < 20 || pageWidth <= 0) return null;

  // Exclude the top 15% header band (which is often full-width even on 2-col resumes)
  const ys = items.map((it) => it.y);
  const maxY = Math.max(...ys);
  const minY = Math.min(...ys);
  const spanY = maxY - minY;
  if (spanY < 100) return null;

  const headerCutoffY = maxY - spanY * 0.16;
  const bodyItems = items.filter((it) => it.y < headerCutoffY && it.text.trim().length > 0);
  if (bodyItems.length < 16) return null;

  // Scan candidate X positions between 22% and 72% of page width in 4pt steps
  const minSplitX = pageWidth * 0.22;
  const maxSplitX = pageWidth * 0.72;
  const gutterHalfWidth = 6;

  // Group body items into approximate horizontal bands (rows of ~14pt height)
  const bandHeight = 14;
  const bands = new Map<number, RawTextItem[]>();
  for (const it of bodyItems) {
    const bandKey = Math.floor(it.y / bandHeight);
    const list = bands.get(bandKey) || [];
    list.push(it);
    bands.set(bandKey, list);
  }
  const totalBands = bands.size;
  if (totalBands < 8) return null;

  let bestSplitX: number | null = null;
  let bestScore = 0;

  for (let x = minSplitX; x <= maxSplitX; x += 4) {
    let crossingCount = 0;
    let bothSidesBands = 0;

    for (const bandItems of bands.values()) {
      let hasLeft = false;
      let hasRight = false;
      let crosses = false;

      for (const it of bandItems) {
        const left = it.x;
        const right = it.x + Math.max(it.width, 1);
        if (left < x - gutterHalfWidth && right > x + gutterHalfWidth) {
          crosses = true;
          break;
        }
        if (right <= x + gutterHalfWidth) hasLeft = true;
        if (left >= x - gutterHalfWidth) hasRight = true;
      }

      if (crosses) {
        crossingCount++;
      } else if (hasLeft && hasRight) {
        bothSidesBands++;
      }
    }

    // Require strong separation:
    // - At least 30% of body bands have distinct content on BOTH left and right sides
    // - Very few full-width crossing bands (<= 18% of bands)
    // - Both columns have meaningful content
    const bothRatio = bothSidesBands / totalBands;
    const crossRatio = crossingCount / totalBands;
    if (bothRatio >= 0.3 && crossRatio <= 0.18 && bothSidesBands >= 5) {
      // Avoid splitting a right-aligned date column (e.g., "Jan 2020 - Present") from body text
      const rightItems = bodyItems.filter((it) => it.x >= x - gutterHalfWidth);
      const rightAvgWords =
        rightItems.reduce((sum, it) => sum + it.text.trim().split(/\s+/).length, 0) /
        Math.max(rightItems.length, 1);
      const rightCharCount = rightItems.reduce((sum, it) => sum + it.text.trim().length, 0);
      const leftCharCount = bodyItems
        .filter((it) => it.x + it.width <= x + gutterHalfWidth)
        .reduce((sum, it) => sum + it.text.trim().length, 0);

      // Right column must have real content (>12% of total body chars) and not just short dates
      const totalChars = leftCharCount + rightCharCount;
      const rightShare = totalChars > 0 ? rightCharCount / totalChars : 0;
      const leftShare = totalChars > 0 ? leftCharCount / totalChars : 0;

      if (rightShare >= 0.14 && leftShare >= 0.14 && (rightAvgWords >= 1.2 || rightShare >= 0.2)) {
        const score = bothRatio * 2 - crossRatio * 3 + Math.min(leftShare, rightShare);
        if (score > bestScore) {
          bestScore = score;
          bestSplitX = x;
        }
      }
    }
  }

  // Ensure both left and right columns have multi-line blocks (not single-line key/value tables)
  if (bestSplitX !== null) {
    const leftCount = bodyItems.filter((it) => it.x + it.width <= bestSplitX! + gutterHalfWidth).length;
    const rightCount = bodyItems.filter((it) => it.x >= bestSplitX! - gutterHalfWidth).length;
    if (leftCount < 6 || rightCount < 6) {
      return null;
    }
  }

  return bestSplitX;
}

/**
 * Group RawTextItems within a single zone (full-width or one column) into ordered DocumentLines.
 */
function groupItemsIntoLines(items: RawTextItem[], column: number): DocumentLine[] {
  if (items.length === 0) return [];

  // Sort top-to-bottom (higher PDF Y first), then left-to-right (lower X first)
  const sorted = [...items].sort((a, b) => {
    const yDiff = b.y - a.y;
    const tol = Math.max(a.fontSize, b.fontSize) * 0.4;
    if (Math.abs(yDiff) > tol) return yDiff;
    return a.x - b.x;
  });

  const rawLineGroups: RawTextItem[][] = [];
  for (const item of sorted) {
    const lastGroup = rawLineGroups[rawLineGroups.length - 1];
    if (!lastGroup) {
      rawLineGroups.push([item]);
      continue;
    }
    const refY = lastGroup[0].y;
    const refSize = Math.max(lastGroup[0].fontSize, item.fontSize, 8);
    if (Math.abs(item.y - refY) <= refSize * 0.42) {
      lastGroup.push(item);
    } else {
      rawLineGroups.push([item]);
    }
  }

  const lines: DocumentLine[] = [];
  let prevY: number | null = null;
  let prevHeight = 12;

  for (const group of rawLineGroups) {
    group.sort((a, b) => a.x - b.x);

    // Join runs with intelligent spacing based on horizontal gap
    let lineText = '';
    for (let i = 0; i < group.length; i++) {
      const curr = group[i];
      if (i === 0) {
        lineText = curr.text;
        continue;
      }
      const prev = group[i - 1];
      const gap = curr.x - (prev.x + prev.width);
      const spaceThreshold = Math.max(curr.fontSize, prev.fontSize) * 0.18;
      const needsSpace =
        gap > spaceThreshold &&
        !lineText.endsWith(' ') &&
        !curr.text.startsWith(' ');
      lineText += (needsSpace ? ' ' : '') + curr.text;
    }

    const cleanedText = lineText.replace(/\s+/g, ' ').trim();
    if (!cleanedText) continue;

    // Skip standalone page numbers like "Page 1 of 2" or "1"
    if (PAGE_NUMBER_REGEX.test(cleanedText)) continue;

    const minX = Math.min(...group.map((g) => g.x));
    const maxRight = Math.max(...group.map((g) => g.x + g.width));
    const avgY = group.reduce((s, g) => s + g.y, 0) / group.length;
    const maxFontSize = Math.max(...group.map((g) => g.fontSize));
    const maxHeight = Math.max(...group.map((g) => g.height || g.fontSize));

    // Majority-weighted bold / italic check
    const totalChars = group.reduce((s, g) => s + g.text.trim().length, 0) || 1;
    const boldChars = group
      .filter((g) => g.isBold)
      .reduce((s, g) => s + g.text.trim().length, 0);
    const italicChars = group
      .filter((g) => g.isItalic)
      .reduce((s, g) => s + g.text.trim().length, 0);

    const links = Array.from(
      new Set(group.map((g) => g.hyperlink).filter((u): u is string => Boolean(u)))
    );

    const gapAbove =
      prevY !== null ? Math.max(0, prevY - avgY - prevHeight) : 0;

    lines.push({
      text: cleanedText,
      items: group,
      page: group[0].page,
      x: minX,
      y: avgY,
      width: Math.max(0, maxRight - minX),
      height: maxHeight,
      maxFontSize,
      isBold: boldChars / totalChars >= 0.55,
      isItalic: italicChars / totalChars >= 0.55,
      isAllCaps: isAllCapsText(cleanedText),
      isBullet: isBulletLine(cleanedText),
      indent: minX,
      gapAbove,
      column,
      links,
    });

    prevY = avgY;
    prevHeight = maxHeight;
  }

  // Merge standalone bullet-only lines (e.g. a "•" glyph whose baseline sits slightly
  // above the text line in graphic/Canva/Docs PDFs) onto the immediately following text line.
  const mergedLines: DocumentLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const curr = lines[i];
    const isLoneBullet = /^[\u2022\u25CF\u25CB\u25AA\u25AB\u25A0\u25B8\u25BA\u25B6\u2023\u2043\u00B7\u2219\u27A2•\-–—*]$/.test(
      curr.text.trim()
    );
    const next = lines[i + 1];
    if (
      isLoneBullet &&
      next &&
      next.page === curr.page &&
      next.column === curr.column &&
      Math.abs(curr.y - next.y) <= Math.max(next.maxFontSize, 10) * 1.8
    ) {
      mergedLines.push({
        ...next,
        text: `• ${next.text.replace(/^•\s*/, '')}`,
        isBullet: true,
        gapAbove: Math.max(curr.gapAbove, next.gapAbove),
      });
      i++; // consume next
    } else {
      mergedLines.push(curr);
    }
  }

  return mergedLines;
}

/**
 * Extract layout-aware DocumentLines and embedded hyperlinks from a PDF buffer.
 */
export async function extractPdfDocument(buffer: Buffer): Promise<ParsedDocument> {
  const uint8 = new Uint8Array(buffer);
  const pdf = await getDocumentProxy(uint8);

  try {
    const pageCount = pdf.numPages;
    const allLines: DocumentLine[] = [];
    const allHyperlinks = new Set<string>();
    let twoColumnPages = 0;
    let singleColumnPages = 0;

    // Extract clickable PDF link annotations across all pages
    let linkPages: LinkBox[][] = [];
    try {
      const linkResult = await extractLinkItems(pdf);
      linkPages = linkResult.links.map((pageLinks) =>
        pageLinks
          .filter((l) => Boolean(l.url))
          .map((l) => ({
            url: l.url as string,
            x: l.bounds.x,
            y: l.bounds.y,
            width: l.bounds.width,
            height: l.bounds.height,
          }))
      );
      for (const pageLinks of linkPages) {
        for (const l of pageLinks) {
          allHyperlinks.add(l.url);
        }
      }
    } catch {
      linkPages = [];
    }

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();
      const styles = (textContent.styles || {}) as Record<string, PdfTextStyle>;
      const pageLinks = linkPages[pageNum - 1] || [];

      const rawItems: RawTextItem[] = [];
      for (const raw of textContent.items as PdfTextContentItem[]) {
        if (!raw.str || !raw.str.trim()) continue;
        const transform = raw.transform || [10, 0, 0, 10, 0, 0];
        const fontSize = Math.round(Math.hypot(transform[0], transform[1]) * 10) / 10 || 10;
        const x = transform[4] ?? 0;
        const y = transform[5] ?? 0;
        const width = raw.width ?? raw.str.length * fontSize * 0.5;
        const height = raw.height || fontSize;
        const fontName = raw.fontName || '';
        const fontFamily = styles[fontName]?.fontFamily || '';
        const fontSignature = `${fontName} ${fontFamily}`;

        const matchingLink = pageLinks.find((link) =>
          rectsOverlap({ x, y, width, height }, link)
        );

        rawItems.push({
          text: raw.str,
          x,
          y,
          width,
          height,
          fontSize,
          fontName: fontSignature.trim(),
          isBold: BOLD_FONT_REGEX.test(fontSignature),
          isItalic: ITALIC_FONT_REGEX.test(fontSignature),
          isAllCaps: isAllCapsText(raw.str),
          page: pageNum,
          hyperlink: matchingLink?.url,
        });
      }

      if (rawItems.length === 0) continue;

      const splitX = detectColumnSplitX(rawItems, viewport.width);
      if (splitX !== null) {
        twoColumnPages++;
        // Separate full-width header/footer items that span across splitX
        const ys = rawItems.map((it) => it.y);
        const maxY = Math.max(...ys);
        const minY = Math.min(...ys);
        const headerBandY = maxY - (maxY - minY) * 0.16;

        const headerItems: RawTextItem[] = [];
        const leftItems: RawTextItem[] = [];
        const rightItems: RawTextItem[] = [];

        // Check if header band actually spans across the split (full-width header)
        const topBandItems = rawItems.filter((it) => it.y >= headerBandY);
        const hasFullWidthHeader = topBandItems.some(
          (it) => it.x < splitX - 6 && it.x + it.width > splitX + 6
        );

        for (const it of rawItems) {
          if (hasFullWidthHeader && it.y >= headerBandY) {
            headerItems.push(it);
          } else if (it.x + it.width * 0.5 < splitX) {
            leftItems.push(it);
          } else {
            rightItems.push(it);
          }
        }

        // Order: Header -> Left Column -> Right Column
        // (If right column has a much larger font header or starts higher with name, keep header first)
        allLines.push(
          ...groupItemsIntoLines(headerItems, 0),
          ...groupItemsIntoLines(leftItems, 0),
          ...groupItemsIntoLines(rightItems, 1)
        );
      } else {
        singleColumnPages++;
        allLines.push(...groupItemsIntoLines(rawItems, 0));
      }
    }

    const rawText = allLines.map((l) => l.text).join('\n');
    const nonWhitespaceChars = rawText.replace(/\s+/g, '').length;
    const isScannedPdf = pageCount > 0 && nonWhitespaceChars < 40;

    let layoutType: LayoutType = 'single-column';
    if (twoColumnPages > 0 && singleColumnPages > 0) {
      layoutType = 'mixed';
    } else if (twoColumnPages > 0) {
      layoutType = 'two-column';
    }

    return {
      lines: allLines,
      pageCount,
      layoutType,
      isScannedPdf,
      rawText,
      hyperlinks: Array.from(allHyperlinks),
    };
  } finally {
    if (typeof pdf.destroy === 'function') {
      await pdf.destroy();
    } else if (typeof pdf.cleanup === 'function') {
      await pdf.cleanup();
    }
  }
}
