export interface BlueprintInput {
  layout?: {
    type?: 'single-column' | 'two-column-left' | 'two-column-right';
    sidebarWidth?: string;
    sidebarSections?: string[];
    maxWidth?: number;
    sectionSpacing?: number;
  };
  header?: {
    style?: 'classic' | 'modern-banner' | 'minimal' | 'split';
    alignment?: 'left' | 'center' | 'right';
    showBottomBorder?: boolean;
    borderThickness?: number;
    backgroundColor?: string;
    nameTransform?: 'uppercase' | 'none' | 'capitalize';
    contactSeparator?: 'dot' | 'pipe' | 'gap' | 'icons';
  };
  typography?: {
    fontFamily?: string;
    nameSize?: number;
    titleSize?: number;
    sectionHeaderSize?: number;
    bodySize?: number;
    lineHeight?: number;
  };
  colors?: {
    primary?: string;
    secondary?: string;
    text?: string;
    muted?: string;
    background?: string;
    sidebarBg?: string;
  };
  sections?: {
    headerTransform?: 'uppercase' | 'capitalize' | 'none';
    headerDecoration?: 'border-bottom' | 'left-accent' | 'background-pill' | 'none';
    bulletStyle?: 'disc' | 'hyphen' | 'square' | 'none';
    dateAlignment?: 'right' | 'inline';
    skillsDisplay?: 'categorized' | 'inline' | 'grid' | 'pills';
  };
}

interface SectionDescriptor {
  type: string;
  title: string;
  enabled: boolean;
  order: number;
}

const DEFAULT_SECTION_ORDER: SectionDescriptor[] = [
  { type: 'summary', title: 'Professional Summary', enabled: true, order: 0 },
  { type: 'experience', title: 'Experience', enabled: true, order: 1 },
  { type: 'projects', title: 'Projects', enabled: true, order: 2 },
  { type: 'skills', title: 'Skills', enabled: true, order: 3 },
  { type: 'education', title: 'Education', enabled: true, order: 4 },
  { type: 'certifications', title: 'Certifications', enabled: true, order: 5 },
  { type: 'languages', title: 'Languages', enabled: true, order: 6 },
  { type: 'additional-info', title: 'Additional Information', enabled: true, order: 7 },
  { type: 'custom', title: 'Additional', enabled: true, order: 8 },
];

const DEFAULT_SIDEBAR_SECTIONS = ['skills', 'education', 'certifications', 'languages', 'additional-info'];

function escapeHtml(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeCssColor(value: unknown, fallback: string): string {
  if (typeof value === 'string' && /^#[0-9A-Fa-f]{3,8}$/.test(value.trim())) {
    return value.trim();
  }
  return fallback;
}

function safeCssWidth(value: unknown, fallback: string): string {
  if (typeof value === 'string' && /^\d{1,3}(\.\d+)?(%|px|in|mm)$/.test(value.trim())) {
    return value.trim();
  }
  return fallback;
}

function safeFontFamily(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    return 'Inter, Arimo, Arial, Helvetica, sans-serif';
  }
  // Strip any CSS-injection characters like semicolons, braces, or quotes-breaking sequences
  const cleaned = value.replace(/[;{}<>]/g, '').trim();
  return cleaned || 'Inter, Arimo, Arial, Helvetica, sans-serif';
}

function cleanDisplayUrl(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
}

function formatDateRange(start?: unknown, end?: unknown, current?: unknown): string {
  const s = typeof start === 'string' ? start.trim() : '';
  const e = typeof end === 'string' ? end.trim() : '';
  const isCurrent = Boolean(current);
  if (!s && !e && !isCurrent) return '';
  if (s && isCurrent) return `${s} - Present`;
  if (s && e) return `${s} - ${e}`;
  return s || e;
}

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' ? (val as Record<string, unknown>) : {};
}

function asArray(val: unknown): Record<string, unknown>[] {
  return Array.isArray(val) ? val.map((v) => asRecord(v)) : [];
}

function str(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

export class ResumeHtmlRendererService {
  static render(
    rawContent: unknown,
    rawBlueprint?: BlueprintInput | null,
    fallbackTitle?: string
  ): { html: string; css: string } {
    const content = asRecord(rawContent);
    const bp = rawBlueprint ?? {};
    const contentLayout = asRecord(content.layout);
    const layoutColors = asRecord(contentLayout.colors);
    const layoutFontSize = asRecord(contentLayout.fontSize);
    const pageMargins = asRecord(contentLayout.pageMargins);

    const primaryColor = safeCssColor(layoutColors.primary ?? bp.colors?.primary, '#182139');
    const secondaryColor = safeCssColor(layoutColors.secondary ?? bp.colors?.secondary, '#58657D');
    const textColor = safeCssColor(layoutColors.text ?? bp.colors?.text, '#1F2937');
    const mutedColor = safeCssColor(bp.colors?.muted, secondaryColor);
    const bgColor = safeCssColor(bp.colors?.background, '#FFFFFF');
    const sidebarBg = safeCssColor(bp.colors?.sidebarBg, '#F6F7FB');

    const fontFamily = safeFontFamily(contentLayout.fontFamily ?? bp.typography?.fontFamily);
    const bodySize = Number(layoutFontSize.body ?? bp.typography?.bodySize ?? 10) || 10;
    const nameSize = Number(layoutFontSize.name ?? bp.typography?.nameSize ?? 22) || 22;
    const titleSize = Number(layoutFontSize.title ?? bp.typography?.titleSize ?? 12) || 12;
    const sectionHeaderSize =
      Number(layoutFontSize.sectionHeader ?? bp.typography?.sectionHeaderSize ?? 11) || 11;
    const lineHeight = Number(contentLayout.lineHeight ?? bp.typography?.lineHeight ?? 1.4) || 1.4;
    const sectionSpacing =
      Number(contentLayout.sectionSpacing ?? bp.layout?.sectionSpacing ?? 14) || 14;

    const marginTop = Number(pageMargins.top ?? 0.55) || 0.55;
    const marginRight = Number(pageMargins.right ?? 0.6) || 0.6;
    const marginBottom = Number(pageMargins.bottom ?? 0.55) || 0.55;
    const marginLeft = Number(pageMargins.left ?? 0.6) || 0.6;

    const layoutType = bp.layout?.type ?? 'single-column';
    const sidebarWidth = safeCssWidth(bp.layout?.sidebarWidth, '32%');
    const sidebarSet = new Set(
      Array.isArray(bp.layout?.sidebarSections) && bp.layout.sidebarSections.length > 0
        ? bp.layout.sidebarSections
        : DEFAULT_SIDEBAR_SECTIONS
    );

    const headerStyle = bp.header?.style ?? 'classic';
    const headerAlign = bp.header?.alignment ?? 'left';
    const nameTransform = bp.header?.nameTransform ?? 'none';
    const showBottomBorder = bp.header?.showBottomBorder ?? true;
    const borderThickness = Number(bp.header?.borderThickness ?? 1.5) || 1.5;
    const headerBg = bp.header?.backgroundColor
      ? safeCssColor(bp.header.backgroundColor, primaryColor)
      : headerStyle === 'modern-banner'
        ? primaryColor
        : 'transparent';
    const isBanner = headerStyle === 'modern-banner';

    const headerTransform = bp.sections?.headerTransform ?? 'uppercase';
    const headerDecoration = bp.sections?.headerDecoration ?? 'border-bottom';
    const skillsDisplay = bp.sections?.skillsDisplay ?? 'categorized';
    const contactSep =
      bp.header?.contactSeparator === 'pipe'
        ? ' | '
        : bp.header?.contactSeparator === 'gap'
          ? '   '
          : ' • ';

    const personal = asRecord(content.personalInfo);
    const fullName = str(personal.fullName) || str(fallbackTitle) || '';
    const headlineTitle = str(personal.title);
    const contactParts = [
      str(personal.email),
      str(personal.phone),
      str(personal.location),
      str(personal.linkedin) ? cleanDisplayUrl(str(personal.linkedin)) : '',
      str(personal.github) ? cleanDisplayUrl(str(personal.github)) : '',
      str(personal.portfolio) ? cleanDisplayUrl(str(personal.portfolio)) : '',
      str(personal.website) ? cleanDisplayUrl(str(personal.website)) : '',
    ].filter(Boolean);

    const headerHtml =
      fullName || headlineTitle || contactParts.length > 0
        ? `
      <header class="rb-header ${isBanner ? 'rb-header-banner' : ''}">
        ${fullName ? `<h1 class="rb-name">${escapeHtml(fullName)}</h1>` : ''}
        ${headlineTitle ? `<div class="rb-headline">${escapeHtml(headlineTitle)}</div>` : ''}
        ${
          contactParts.length > 0
            ? `<div class="rb-contact">${contactParts.map((p) => escapeHtml(p)).join(escapeHtml(contactSep))}</div>`
            : ''
        }
      </header>`
        : '';

    const orderedSections = this.resolveSectionOrder(content.sectionOrder);
    const renderedMain: string[] = [];
    const renderedSide: string[] = [];

    for (const sec of orderedSections) {
      if (!sec.enabled) continue;
      const sectionHtml = this.renderSection(sec.type, sec.title, content, skillsDisplay);
      if (!sectionHtml) continue;
      if (layoutType !== 'single-column' && sidebarSet.has(sec.type)) {
        renderedSide.push(sectionHtml);
      } else {
        renderedMain.push(sectionHtml);
      }
    }

    let bodyHtml: string;
    if (layoutType === 'two-column-left') {
      bodyHtml = `
        <div class="rb-two-col rb-two-col-left">
          <aside class="rb-sidebar">${renderedSide.join('\n')}</aside>
          <main class="rb-main">${renderedMain.join('\n')}</main>
        </div>`;
    } else if (layoutType === 'two-column-right') {
      bodyHtml = `
        <div class="rb-two-col rb-two-col-right">
          <main class="rb-main">${renderedMain.join('\n')}</main>
          <aside class="rb-sidebar">${renderedSide.join('\n')}</aside>
        </div>`;
    } else {
      bodyHtml = `<main class="rb-main">${renderedMain.join('\n')}</main>`;
    }

    const html = `<div class="rb-page">${headerHtml}${bodyHtml}</div>`;

    const sectionTitleDecorationCss =
      headerDecoration === 'left-accent'
        ? `border-left: 3px solid ${primaryColor}; padding-left: 8px;`
        : headerDecoration === 'background-pill'
          ? `background: ${sidebarBg}; padding: 3px 8px; border-radius: 3px;`
          : headerDecoration === 'none'
            ? ''
            : `border-bottom: 1.25px solid ${primaryColor}; padding-bottom: 3px;`;

    const css = `
      @page {
        size: letter;
        margin: ${marginTop}in ${marginRight}in ${marginBottom}in ${marginLeft}in;
      }
      body {
        font-family: ${fontFamily};
        font-size: ${bodySize}pt;
        line-height: ${lineHeight};
        color: ${textColor};
        background: ${bgColor};
      }
      .rb-page {
        width: 100%;
        color: ${textColor};
        background: ${bgColor};
      }
      .rb-header {
        text-align: ${headerAlign};
        margin-bottom: ${sectionSpacing}px;
        ${showBottomBorder && !isBanner ? `border-bottom: ${borderThickness}px solid ${primaryColor}; padding-bottom: 10px;` : ''}
      }
      .rb-header-banner {
        background: ${headerBg};
        color: #FFFFFF;
        padding: 16px 20px;
        border-radius: 4px;
      }
      .rb-name {
        margin: 0;
        font-size: ${nameSize}pt;
        font-weight: 700;
        color: ${isBanner ? '#FFFFFF' : primaryColor};
        text-transform: ${nameTransform};
        letter-spacing: ${nameTransform === 'uppercase' ? '0.6px' : '-0.2px'};
      }
      .rb-headline {
        margin-top: 3px;
        font-size: ${titleSize}pt;
        font-weight: 500;
        color: ${isBanner ? 'rgba(255,255,255,0.9)' : secondaryColor};
      }
      .rb-contact {
        margin-top: 6px;
        font-size: ${Math.max(bodySize - 0.5, 8.5)}pt;
        color: ${isBanner ? 'rgba(255,255,255,0.85)' : mutedColor};
      }
      .rb-two-col {
        display: flex;
        gap: 20px;
        align-items: flex-start;
      }
      .rb-sidebar {
        width: ${sidebarWidth};
        flex-shrink: 0;
        background: ${sidebarBg};
        padding: 12px 14px;
        border-radius: 4px;
      }
      .rb-main {
        flex: 1;
        min-width: 0;
      }
      .rb-section {
        margin-bottom: ${sectionSpacing}px;
      }
      .rb-section-title {
        margin: 0 0 8px 0;
        font-size: ${sectionHeaderSize}pt;
        font-weight: 700;
        color: ${primaryColor};
        text-transform: ${headerTransform};
        letter-spacing: ${headerTransform === 'uppercase' ? '0.6px' : '0.1px'};
        ${sectionTitleDecorationCss}
      }
      .rb-item {
        margin-bottom: 10px;
        page-break-inside: avoid;
      }
      .rb-item:last-child {
        margin-bottom: 0;
      }
      .rb-item-head {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: 12px;
      }
      .rb-item-title {
        font-weight: 700;
        color: ${textColor};
      }
      .rb-item-sub {
        color: ${secondaryColor};
        font-weight: 500;
      }
      .rb-item-date {
        color: ${mutedColor};
        font-size: ${Math.max(bodySize - 0.5, 8.5)}pt;
        white-space: nowrap;
      }
      .rb-desc {
        margin: 3px 0 0 0;
      }
      .rb-bullets {
        margin: 4px 0 0 0;
        padding-left: 16px;
        list-style-type: disc;
      }
      .rb-bullets li {
        margin-bottom: 2px;
      }
      .rb-skill-group {
        margin-bottom: 4px;
      }
      .rb-skill-cat {
        font-weight: 700;
        color: ${textColor};
      }
      .rb-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
      }
      .rb-pill {
        background: ${sidebarBg};
        border: 1px solid #DDE2EE;
        border-radius: 3px;
        padding: 2px 7px;
        font-size: ${Math.max(bodySize - 0.5, 8.5)}pt;
      }
    `;

    return { html, css };
  }

  private static resolveSectionOrder(rawOrder: unknown): SectionDescriptor[] {
    if (!Array.isArray(rawOrder) || rawOrder.length === 0) {
      return DEFAULT_SECTION_ORDER;
    }
    const parsed: SectionDescriptor[] = rawOrder
      .map((entry, idx) => {
        const rec = asRecord(entry);
        return {
          type: str(rec.type),
          title: str(rec.title) || str(rec.type),
          enabled: rec.enabled !== false,
          order: typeof rec.order === 'number' ? rec.order : idx,
        };
      })
      .filter((s) => Boolean(s.type))
      .sort((a, b) => a.order - b.order);

    return parsed.length > 0 ? parsed : DEFAULT_SECTION_ORDER;
  }

  private static renderSection(
    type: string,
    title: string,
    content: Record<string, unknown>,
    skillsDisplay: string
  ): string {
    switch (type) {
      case 'summary': {
        const summary = str(content.summary);
        if (!summary) return '';
        return `<section class="rb-section"><h2 class="rb-section-title">${escapeHtml(title)}</h2><p class="rb-desc">${escapeHtml(summary)}</p></section>`;
      }
      case 'experience': {
        const items = asArray(content.experience);
        if (items.length === 0) return '';
        const body = items
          .map((item) => {
            const role = str(item.jobTitle) || str(item.position);
            const company = str(item.company);
            const location = str(item.location);
            const date = formatDateRange(item.startDate, item.endDate, item.current);
            const desc = str(item.description);
            const rawBullets = Array.isArray(item.achievements)
              ? item.achievements
              : Array.isArray(item.highlights)
                ? item.highlights
                : [];
            const bullets = rawBullets.map((b) => str(b)).filter(Boolean);
            return `
              <div class="rb-item">
                <div class="rb-item-head">
                  <div>
                    <span class="rb-item-title">${escapeHtml(role)}</span>
                    ${company ? `<span class="rb-item-sub"> — ${escapeHtml(company)}${location ? `, ${escapeHtml(location)}` : ''}</span>` : ''}
                  </div>
                  ${date ? `<span class="rb-item-date">${escapeHtml(date)}</span>` : ''}
                </div>
                ${desc ? `<p class="rb-desc">${escapeHtml(desc)}</p>` : ''}
                ${bullets.length > 0 ? `<ul class="rb-bullets">${bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>` : ''}
              </div>`;
          })
          .join('');
        return `<section class="rb-section"><h2 class="rb-section-title">${escapeHtml(title)}</h2>${body}</section>`;
      }
      case 'projects': {
        const items = asArray(content.projects);
        if (items.length === 0) return '';
        const body = items
          .map((item) => {
            const name = str(item.name) || str(item.title);
            const date = formatDateRange(item.startDate, item.endDate, item.current);
            const desc = str(item.description);
            const techList = Array.isArray(item.techStack)
              ? item.techStack
              : Array.isArray(item.technologies)
                ? item.technologies
                : [];
            const tech = techList.map((t) => str(t)).filter(Boolean);
            const bullets = Array.isArray(item.achievements)
              ? item.achievements.map((b) => str(b)).filter(Boolean)
              : [];
            return `
              <div class="rb-item">
                <div class="rb-item-head">
                  <span class="rb-item-title">${escapeHtml(name)}</span>
                  ${date ? `<span class="rb-item-date">${escapeHtml(date)}</span>` : ''}
                </div>
                ${tech.length > 0 ? `<div class="rb-item-sub">${escapeHtml(tech.join(', '))}</div>` : ''}
                ${desc ? `<p class="rb-desc">${escapeHtml(desc)}</p>` : ''}
                ${bullets.length > 0 ? `<ul class="rb-bullets">${bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>` : ''}
              </div>`;
          })
          .join('');
        return `<section class="rb-section"><h2 class="rb-section-title">${escapeHtml(title)}</h2>${body}</section>`;
      }
      case 'skills': {
        const items = asArray(content.skills).filter((s) => str(s.name));
        if (items.length === 0) return '';
        if (skillsDisplay === 'pills') {
          const pills = items
            .map((s) => `<span class="rb-pill">${escapeHtml(str(s.name))}</span>`)
            .join('');
          return `<section class="rb-section"><h2 class="rb-section-title">${escapeHtml(title)}</h2><div class="rb-pills">${pills}</div></section>`;
        }
        if (skillsDisplay === 'inline') {
          const inline = items.map((s) => escapeHtml(str(s.name))).join(', ');
          return `<section class="rb-section"><h2 class="rb-section-title">${escapeHtml(title)}</h2><p class="rb-desc">${inline}</p></section>`;
        }
        const groups = new Map<string, string[]>();
        for (const skill of items) {
          const cat = str(skill.category) || 'General';
          const list = groups.get(cat) ?? [];
          list.push(str(skill.name));
          groups.set(cat, list);
        }
        const body = Array.from(groups.entries())
          .map(
            ([cat, names]) =>
              `<div class="rb-skill-group"><span class="rb-skill-cat">${escapeHtml(cat)}:</span> ${escapeHtml(names.join(', '))}</div>`
          )
          .join('');
        return `<section class="rb-section"><h2 class="rb-section-title">${escapeHtml(title)}</h2>${body}</section>`;
      }
      case 'education': {
        const items = asArray(content.education);
        if (items.length === 0) return '';
        const body = items
          .map((item) => {
            const degree = str(item.degree);
            const field = str(item.field);
            const inst = str(item.institution);
            const loc = str(item.location);
            const gpa = str(item.gpa);
            const date = formatDateRange(item.startDate, item.endDate, false);
            return `
              <div class="rb-item">
                <div class="rb-item-head">
                  <div>
                    <span class="rb-item-title">${escapeHtml(degree)}${field ? ` in ${escapeHtml(field)}` : ''}</span>
                    ${inst ? `<span class="rb-item-sub"> — ${escapeHtml(inst)}${loc ? `, ${escapeHtml(loc)}` : ''}</span>` : ''}
                  </div>
                  ${date ? `<span class="rb-item-date">${escapeHtml(date)}</span>` : ''}
                </div>
                ${gpa ? `<div class="rb-desc">GPA: ${escapeHtml(gpa)}</div>` : ''}
              </div>`;
          })
          .join('');
        return `<section class="rb-section"><h2 class="rb-section-title">${escapeHtml(title)}</h2>${body}</section>`;
      }
      case 'certifications': {
        const items = asArray(content.certifications);
        if (items.length === 0) return '';
        const body = items
          .map((item) => {
            const name = str(item.name);
            const issuer = str(item.issuer);
            const date = str(item.issueDate) || str(item.date) || str(item.issuedDate);
            return `
              <div class="rb-item">
                <div class="rb-item-head">
                  <div><span class="rb-item-title">${escapeHtml(name)}</span>${issuer ? `<span class="rb-item-sub"> — ${escapeHtml(issuer)}</span>` : ''}</div>
                  ${date ? `<span class="rb-item-date">${escapeHtml(date)}</span>` : ''}
                </div>
              </div>`;
          })
          .join('');
        return `<section class="rb-section"><h2 class="rb-section-title">${escapeHtml(title)}</h2>${body}</section>`;
      }
      case 'languages': {
        const items = asArray(content.languages).filter((l) => str(l.name));
        if (items.length === 0) return '';
        const line = items
          .map((l) => `${escapeHtml(str(l.name))}${str(l.proficiency) ? ` (${escapeHtml(str(l.proficiency))})` : ''}`)
          .join(', ');
        return `<section class="rb-section"><h2 class="rb-section-title">${escapeHtml(title)}</h2><p class="rb-desc">${line}</p></section>`;
      }
      case 'additional-info': {
        const items = asArray(content.additionalInfo);
        if (items.length === 0) return '';
        const body = items
          .map((item) => {
            const itemTitle = str(item.title);
            const entries = Array.isArray(item.content) ? item.content.map((c) => str(c)).filter(Boolean) : [];
            if (!itemTitle && entries.length === 0) return '';
            return `<div class="rb-skill-group">${itemTitle ? `<span class="rb-skill-cat">${escapeHtml(itemTitle)}:</span> ` : ''}${escapeHtml(entries.join(', '))}</div>`;
          })
          .join('');
        return body
          ? `<section class="rb-section"><h2 class="rb-section-title">${escapeHtml(title)}</h2>${body}</section>`
          : '';
      }
      case 'custom': {
        const items = asArray(content.customSections);
        if (items.length === 0) return '';
        return items
          .map((item) => {
            const cTitle = str(item.title) || title;
            const cBody = str(item.content);
            if (!cBody) return '';
            return `<section class="rb-section"><h2 class="rb-section-title">${escapeHtml(cTitle)}</h2><p class="rb-desc">${escapeHtml(cBody)}</p></section>`;
          })
          .join('');
      }
      default:
        return '';
    }
  }
}
