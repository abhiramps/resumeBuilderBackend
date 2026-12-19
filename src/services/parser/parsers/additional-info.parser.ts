import { nanoid } from 'nanoid';
import {
  DocumentLine,
  ParsedAdditionalInfoItem,
  ParsedCustomSection,
} from '../../../types/parser.types';
import { stripBullet } from '../utils/text-similarity.utils';

/**
 * Parse an Additional Information subsection (e.g., Languages, Awards, Volunteering, Interests)
 * into one or more ParsedAdditionalInfoItem blocks.
 */
export function parseAdditionalInfoSection(
  heading: string,
  lines: DocumentLine[]
): ParsedAdditionalInfoItem[] {
  if (lines.length === 0) return [];

  // Check if lines are key-value sub-items like "Languages: English, Spanish" / "Interests: Chess, Hiking"
  const subItems: ParsedAdditionalInfoItem[] = [];
  const looseItems: string[] = [];

  for (const line of lines) {
    const cleaned = stripBullet(line.text);
    if (!cleaned) continue;

    const colonIdx = cleaned.indexOf(':');
    const isGenericHeading = /^(?:additional|other|misc)/i.test(heading.trim());

    if (isGenericHeading && colonIdx > 1 && colonIdx <= 32) {
      const subTitle = cleaned.slice(0, colonIdx).trim();
      const rest = cleaned.slice(colonIdx + 1).trim();
      if (subTitle && rest) {
        const values = rest
          .split(/[,|•·;]+/)
          .map((v) => v.trim())
          .filter(Boolean);
        subItems.push({
          id: `add_${nanoid(8)}`,
          title: subTitle,
          content: values.length > 0 ? values : [rest],
        });
        continue;
      }
    }

    // For compact single-line lists like "English (Native), Spanish (Fluent)" under "Languages"
    if (
      !line.isBullet &&
      lines.length <= 2 &&
      /^(?:languages|interests|hobbies)/i.test(heading.trim())
    ) {
      const parts = cleaned
        .split(/[,|•·;]+/)
        .map((p) => p.trim())
        .filter(Boolean);
      looseItems.push(...parts);
    } else {
      looseItems.push(cleaned);
    }
  }

  if (looseItems.length > 0) {
    subItems.push({
      id: `add_${nanoid(8)}`,
      title: heading.trim() || 'Additional Information',
      content: looseItems,
    });
  }

  return subItems;
}

/**
 * Preserve any unrecognized section cleanly as a CustomSection so zero resume content is lost.
 */
export function parseCustomSection(
  heading: string,
  lines: DocumentLine[],
  order: number
): ParsedCustomSection {
  const content = lines
    .map((l) => (l.isBullet ? `• ${stripBullet(l.text)}` : l.text.trim()))
    .filter(Boolean)
    .join('\n');

  return {
    id: `cust_${nanoid(8)}`,
    title: heading.trim() || 'Custom Section',
    content,
    order,
  };
}
