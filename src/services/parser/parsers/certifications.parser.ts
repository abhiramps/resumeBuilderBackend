import { nanoid } from 'nanoid';
import { DocumentLine, ParsedCertification } from '../../../types/parser.types';
import { CERTIFICATION_ISSUERS } from '../dictionaries';
import { extractDateRange, extractSingleDate, stripDateSpan } from '../utils/date.utils';
import { stripBullet } from '../utils/text-similarity.utils';

const CREDENTIAL_ID_REGEX = /(?:credential\s*id|cert(?:ificate)?\s*id|license\s*(?:id|#|no\.?)|id)\s*[:#-]?\s*([A-Z0-9-]{4,40})/i;
const URL_REGEX = /https?:\/\/[^\s<>()|,;]+/gi;

function findKnownIssuer(text: string): string | null {
  const low = text.toLowerCase();
  for (const issuer of CERTIFICATION_ISSUERS) {
    if (low.includes(issuer)) {
      return text.trim();
    }
  }
  return null;
}

/**
 * Parse a Certifications / Licenses section block into structured ParsedCertification entries.
 */
export function parseCertificationsSection(lines: DocumentLine[]): {
  certifications: ParsedCertification[];
  defaultedMonthCount: number;
} {
  if (lines.length === 0) return { certifications: [], defaultedMonthCount: 0 };

  const certifications: ParsedCertification[] = [];
  let defaultedMonthCount = 0;

  for (const line of lines) {
    const raw = stripBullet(line.text);
    if (!raw) continue;

    // Check if this line is purely supplementary metadata for the previous certification
    // (e.g., "Credential ID: ABC-123" or "Issued by Amazon Web Services | Jun 2023")
    const isSupplementary =
      certifications.length > 0 &&
      !line.isBullet &&
      (/^(?:credential|license|issued|expires?|valid|verify|url)/i.test(raw) ||
        (raw.length <= 50 && findKnownIssuer(raw) !== null && !/\b(?:certified|certificate|associate|professional|specialist|practitioner|administrator|architect)\b/i.test(raw)));

    if (isSupplementary) {
      const prev = certifications[certifications.length - 1];
      const credMatch = raw.match(CREDENTIAL_ID_REGEX);
      if (credMatch && !prev.credentialId) prev.credentialId = credMatch[1].trim();
      const urlMatch = line.links[0] || raw.match(URL_REGEX)?.[0];
      if (urlMatch && !prev.url) prev.url = urlMatch;
      if (!prev.issueDate) {
        const single = extractSingleDate(raw);
        if (single) {
          prev.issueDate = single.date;
          if (single.defaultedMonth) defaultedMonthCount++;
        }
      }
      if (!prev.issuer) {
        const cleanedIssuer = raw
          .replace(/^issued\s+by\s+/i, '')
          .replace(CREDENTIAL_ID_REGEX, '')
          .replace(URL_REGEX, '')
          .trim();
        if (cleanedIssuer) prev.issuer = cleanedIssuer;
      }
      continue;
    }

    let text = raw;
    let url = line.links[0] || text.match(URL_REGEX)?.[0];
    if (url) {
      text = text.replace(URL_REGEX, ' ').trim();
      url = url.replace(/[.,;)]+$/, '');
    }

    let credentialId: string | undefined;
    const credMatch = text.match(CREDENTIAL_ID_REGEX);
    if (credMatch) {
      credentialId = credMatch[1].trim();
      text = text.replace(credMatch[0], ' ').trim();
    }

    let issueDate = '';
    let expiryDate: string | undefined;
    const dr = extractDateRange(text);
    if (dr) {
      issueDate = dr.startDate;
      expiryDate = dr.current ? undefined : dr.endDate;
      if (dr.defaultedMonth) defaultedMonthCount++;
      text = stripDateSpan(text, dr.matchedText);
    } else {
      const single = extractSingleDate(text);
      if (single) {
        issueDate = single.date;
        if (single.defaultedMonth) defaultedMonthCount++;
        text = stripDateSpan(text, single.matchedText);
      }
    }

    // Split name & issuer on "|", "—", " - ", ", ", or " by "
    let name = text;
    let issuer = '';

    const byMatch = text.match(/^(.+?)\s+\b(?:by|from|issued\s+by)\b\s+(.+)$/i);
    if (byMatch) {
      name = byMatch[1].trim();
      issuer = byMatch[2].trim();
    } else {
      // Prefer strong delimiters (|, •, ·) before dashes so names like
      // "AWS Certified Solutions Architect – Associate | Amazon Web Services" stay intact.
      const strongParts = text
        .split(/\s*[|•·]\s*/)
        .map((p) => p.trim())
        .filter(Boolean);
      const parts =
        strongParts.length >= 2
          ? strongParts
          : text
              .split(/\s*[—]\s*|\s+[-–]\s+/)
              .map((p) => p.trim())
              .filter(Boolean);

      if (parts.length >= 2) {
        name = parts[0];
        issuer = parts[1];
      } else {
        // Try comma split if second half looks like a known issuer
        const lastComma = text.lastIndexOf(',');
        if (lastComma > 3) {
          const right = text.slice(lastComma + 1).trim();
          if (findKnownIssuer(right) || right.split(/\s+/).length <= 4) {
            name = text.slice(0, lastComma).trim();
            issuer = right;
          }
        }
      }
    }

    // Infer issuer from cert name if still empty (e.g. "AWS Certified Solutions Architect")
    if (!issuer) {
      const lowName = name.toLowerCase();
      if (lowName.startsWith('aws ') || lowName.includes('amazon web services')) {
        issuer = 'Amazon Web Services';
      } else if (lowName.includes('google cloud') || lowName.startsWith('gcp ')) {
        issuer = 'Google Cloud';
      } else if (lowName.includes('microsoft') || lowName.includes('azure')) {
        issuer = 'Microsoft';
      } else if (lowName.includes('kubernetes') || lowName.includes('cka') || lowName.includes('ckad')) {
        issuer = 'Cloud Native Computing Foundation';
      } else if (lowName.includes('comptia')) {
        issuer = 'CompTIA';
      } else if (lowName.includes('cisco') || lowName.includes('ccna')) {
        issuer = 'Cisco';
      }
    }

    if (name) {
      certifications.push({
        id: `cert_${nanoid(8)}`,
        name,
        issuer,
        issueDate,
        ...(expiryDate ? { expiryDate } : {}),
        ...(credentialId ? { credentialId } : {}),
        ...(url ? { url } : {}),
      });
    }
  }

  return { certifications, defaultedMonthCount };
}
