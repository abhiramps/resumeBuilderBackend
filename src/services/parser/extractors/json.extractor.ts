import { nanoid } from 'nanoid';
import {
  ParsedAdditionalInfoItem,
  ParsedCertification,
  ParsedCustomSection,
  ParsedEducation,
  ParsedPersonalInfo,
  ParsedProject,
  ParsedResumeContent,
  ParsedSectionMetadata,
  ParsedSkill,
  ParsedWorkExperience,
  ParseResumeResponse,
  SectionParseReport,
} from '../../../types/parser.types';
import { parseSingleDate } from '../utils/date.utils';

function genId(prefix: string): string {
  return `${prefix}_${nanoid(8)}`;
}

function normalizeJsonDate(val: unknown): string {
  if (typeof val !== 'string' || !val.trim()) return '';
  const trimmed = val.trim();
  if (/^\d{4}-\d{2}$/.test(trimmed)) return trimmed;
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 7);
  const parsed = parseSingleDate(trimmed);
  return parsed ? parsed.value : trimmed;
}

function asString(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean);
}

function normalizeLevel(val: unknown): ParsedSkill['level'] {
  if (typeof val !== 'string') return 'intermediate';
  const low = val.toLowerCase();
  if (low.includes('expert') || low.includes('master') || low.includes('senior')) return 'expert';
  if (low.includes('adv') || low.includes('profic')) return 'advanced';
  if (low.includes('beg') || low.includes('basic') || low.includes('novice')) return 'beginner';
  return 'intermediate';
}

function buildSectionOrderAndReports(
  content: Omit<ParsedResumeContent, 'sectionOrder'>,
  explicitOrder?: Array<Record<string, unknown>>
): { sectionOrder: ParsedSectionMetadata[]; reports: SectionParseReport[] } {
  const sectionOrder: ParsedSectionMetadata[] = [];
  const reports: SectionParseReport[] = [];

  if (Array.isArray(explicitOrder) && explicitOrder.length > 0) {
    explicitOrder.forEach((meta, idx) => {
      const type = asString(meta.type) as ParsedSectionMetadata['type'];
      const id = asString(meta.id) || type || genId('sec');
      const title = asString(meta.title) || type;
      const enabled = typeof meta.enabled === 'boolean' ? meta.enabled : true;
      const order = typeof meta.order === 'number' ? meta.order : idx;
      sectionOrder.push({ id, type, title, enabled, order });
    });
  } else {
    let order = 0;
    const addSection = (
      id: string,
      type: ParsedSectionMetadata['type'],
      title: string,
      count: number
    ) => {
      if (count <= 0) return;
      sectionOrder.push({ id, type, title, enabled: true, order: order++ });
    };
    addSection('summary', 'summary', 'Professional Summary', content.summary ? 1 : 0);
    addSection('experience', 'experience', 'Work Experience', content.experience.length);
    addSection('projects', 'projects', 'Projects', content.projects.length);
    addSection('skills', 'skills', 'Technical Skills', content.skills.length);
    addSection('education', 'education', 'Education', content.education.length);
    addSection('certifications', 'certifications', 'Certifications', content.certifications.length);
    addSection(
      'additional-info',
      'additional-info',
      'Additional Information',
      content.additionalInfo.length
    );
    content.customSections.forEach((cs) => {
      sectionOrder.push({
        id: cs.id,
        type: 'custom',
        title: cs.title || 'Custom Section',
        enabled: true,
        order: order++,
      });
    });
  }

  for (const meta of sectionOrder) {
    let itemCount = 0;
    let rawText = '';
    switch (meta.type) {
      case 'summary':
        itemCount = content.summary ? 1 : 0;
        rawText = content.summary;
        break;
      case 'experience':
        itemCount = content.experience.length;
        rawText = content.experience.map((e) => `${e.jobTitle} at ${e.company}`).join('\n');
        break;
      case 'education':
        itemCount = content.education.length;
        rawText = content.education.map((e) => `${e.degree} - ${e.institution}`).join('\n');
        break;
      case 'skills':
        itemCount = content.skills.length;
        rawText = content.skills.map((s) => s.name).join(', ');
        break;
      case 'projects':
        itemCount = content.projects.length;
        rawText = content.projects.map((p) => p.name).join('\n');
        break;
      case 'certifications':
        itemCount = content.certifications.length;
        rawText = content.certifications.map((c) => c.name).join('\n');
        break;
      case 'additional-info':
        itemCount = content.additionalInfo.length;
        rawText = content.additionalInfo.map((a) => `${a.title}: ${a.content.join(', ')}`).join('\n');
        break;
      case 'custom': {
        const cs = content.customSections.find((c) => c.id === meta.id || c.title === meta.title);
        itemCount = cs ? 1 : 0;
        rawText = cs?.content || '';
        break;
      }
    }

    if (itemCount > 0) {
      reports.push({
        sectionId: meta.id,
        detectedHeading: meta.title,
        mappedType: meta.type,
        confidence: 'high',
        matchReason: 'json-direct',
        itemCount,
        rawText,
      });
    }
  }

  return { sectionOrder, reports };
}

function mapFrontendResumeObject(resume: Record<string, unknown>): {
  title: string;
  templateId: string;
  content: ParsedResumeContent;
  reports: SectionParseReport[];
} {
  const pi = (resume.personalInfo || {}) as Record<string, unknown>;
  const personalInfo: ParsedPersonalInfo = {
    fullName: asString(pi.fullName),
    title: asString(pi.title),
    email: asString(pi.email),
    phone: asString(pi.phone),
    location: asString(pi.location),
    linkedin: asString(pi.linkedin) || undefined,
    github: asString(pi.github) || undefined,
    portfolio: asString(pi.portfolio) || undefined,
    website: asString(pi.website) || undefined,
  };

  let summary = '';
  const experience: ParsedWorkExperience[] = [];
  const education: ParsedEducation[] = [];
  const skills: ParsedSkill[] = [];
  const projects: ParsedProject[] = [];
  const certifications: ParsedCertification[] = [];
  const additionalInfo: ParsedAdditionalInfoItem[] = [];
  const customSections: ParsedCustomSection[] = [];
  const explicitOrder: Array<Record<string, unknown>> = [];

  const sections = Array.isArray(resume.sections) ? (resume.sections as Record<string, unknown>[]) : [];
  sections.forEach((sec, idx) => {
    const type = asString(sec.type);
    const secContent = (sec.content || {}) as Record<string, unknown>;
    const secId = asString(sec.id) || genId('sec');
    const secTitle = asString(sec.title) || type;

    explicitOrder.push({
      id: secId,
      type,
      title: secTitle,
      enabled: typeof sec.enabled === 'boolean' ? sec.enabled : true,
      order: typeof sec.order === 'number' ? sec.order : idx,
    });

    switch (type) {
      case 'summary':
        summary = asString(secContent.summary);
        break;
      case 'experience': {
        const list = Array.isArray(secContent.experiences) ? secContent.experiences : [];
        for (const item of list as Record<string, unknown>[]) {
          experience.push({
            id: asString(item.id) || genId('exp'),
            jobTitle: asString(item.jobTitle || item.position),
            company: asString(item.company),
            location: asString(item.location),
            startDate: normalizeJsonDate(item.startDate),
            endDate: item.current ? undefined : normalizeJsonDate(item.endDate) || undefined,
            current: Boolean(item.current),
            description: asString(item.description),
            achievements: asStringArray(item.achievements || item.highlights),
          });
        }
        break;
      }
      case 'education': {
        const list = Array.isArray(secContent.education) ? secContent.education : [];
        for (const item of list as Record<string, unknown>[]) {
          education.push({
            id: asString(item.id) || genId('edu'),
            degree: asString(item.degree),
            institution: asString(item.institution),
            location: asString(item.location),
            startDate: normalizeJsonDate(item.startDate),
            endDate: normalizeJsonDate(item.endDate) || undefined,
            gpa: asString(item.gpa) || undefined,
            coursework: asStringArray(item.coursework),
          });
        }
        break;
      }
      case 'skills': {
        const list = Array.isArray(secContent.skills) ? secContent.skills : [];
        for (const item of list as Record<string, unknown>[]) {
          const name = asString(item.name);
          if (!name) continue;
          skills.push({
            id: asString(item.id) || genId('sk'),
            name,
            category: asString(item.category) || 'General',
            level: normalizeLevel(item.level),
          });
        }
        break;
      }
      case 'projects': {
        const list = Array.isArray(secContent.projects) ? secContent.projects : [];
        for (const item of list as Record<string, unknown>[]) {
          projects.push({
            id: asString(item.id) || genId('proj'),
            name: asString(item.name || item.title),
            description: asString(item.description),
            techStack: asStringArray(item.techStack || item.technologies),
            startDate: normalizeJsonDate(item.startDate),
            endDate: item.current ? undefined : normalizeJsonDate(item.endDate) || undefined,
            current: Boolean(item.current),
            url: asString(item.url || item.liveUrl) || undefined,
            githubUrl: asString(item.githubUrl || item.github) || undefined,
            achievements: asStringArray(item.achievements),
          });
        }
        break;
      }
      case 'certifications': {
        const list = Array.isArray(secContent.certifications) ? secContent.certifications : [];
        for (const item of list as Record<string, unknown>[]) {
          certifications.push({
            id: asString(item.id) || genId('cert'),
            name: asString(item.name),
            issuer: asString(item.issuer),
            issueDate: normalizeJsonDate(item.issueDate || item.date),
            expiryDate: normalizeJsonDate(item.expiryDate) || undefined,
            credentialId: asString(item.credentialId) || undefined,
            url: asString(item.url) || undefined,
          });
        }
        break;
      }
      case 'additional-info': {
        const list = Array.isArray(secContent.additionalInfo) ? secContent.additionalInfo : [];
        for (const item of list as Record<string, unknown>[]) {
          additionalInfo.push({
            id: asString(item.id) || genId('add'),
            title: asString(item.title),
            content: asStringArray(item.content),
          });
        }
        break;
      }
      case 'custom': {
        const cs = (secContent.custom || {}) as Record<string, unknown>;
        customSections.push({
          id: asString(cs.id) || secId,
          title: asString(cs.title) || secTitle,
          content: asString(cs.content),
          order: typeof sec.order === 'number' ? sec.order : idx,
        });
        break;
      }
    }
  });

  const base = {
    personalInfo,
    summary,
    experience,
    education,
    skills,
    projects,
    certifications,
    additionalInfo,
    customSections,
  };
  const { sectionOrder, reports } = buildSectionOrderAndReports(base, explicitOrder);
  const title = personalInfo.fullName
    ? `${personalInfo.fullName} - Imported Resume`
    : 'Imported Resume';

  return {
    title,
    templateId: asString(resume.template) || 'professional',
    content: { ...base, sectionOrder },
    reports,
  };
}

function mapBackendContentObject(
  contentObj: Record<string, unknown>,
  fallbackTitle?: string,
  fallbackTemplateId?: string
): {
  title: string;
  templateId: string;
  content: ParsedResumeContent;
  reports: SectionParseReport[];
} {
  const pi = (contentObj.personalInfo || {}) as Record<string, unknown>;
  const personalInfo: ParsedPersonalInfo = {
    fullName: asString(pi.fullName),
    title: asString(pi.title),
    email: asString(pi.email),
    phone: asString(pi.phone),
    location: asString(pi.location),
    linkedin: asString(pi.linkedin) || undefined,
    github: asString(pi.github) || undefined,
    portfolio: asString(pi.portfolio) || undefined,
    website: asString(pi.website) || undefined,
  };

  const experience: ParsedWorkExperience[] = (
    Array.isArray(contentObj.experience) ? contentObj.experience : []
  ).map((item: Record<string, unknown>) => ({
    id: asString(item.id) || genId('exp'),
    jobTitle: asString(item.jobTitle || item.position),
    company: asString(item.company),
    location: asString(item.location),
    startDate: normalizeJsonDate(item.startDate),
    endDate: item.current ? undefined : normalizeJsonDate(item.endDate) || undefined,
    current: Boolean(item.current),
    description: asString(item.description),
    achievements: asStringArray(item.achievements || item.highlights),
  }));

  const education: ParsedEducation[] = (
    Array.isArray(contentObj.education) ? contentObj.education : []
  ).map((item: Record<string, unknown>) => ({
    id: asString(item.id) || genId('edu'),
    degree: [asString(item.degree), asString(item.field)].filter(Boolean).join(' in '),
    institution: asString(item.institution),
    location: asString(item.location),
    startDate: normalizeJsonDate(item.startDate),
    endDate: normalizeJsonDate(item.endDate) || undefined,
    gpa: asString(item.gpa) || undefined,
    coursework: asStringArray(item.coursework),
  }));

  const skills: ParsedSkill[] = (Array.isArray(contentObj.skills) ? contentObj.skills : [])
    .map((item: Record<string, unknown>) => ({
      id: asString(item.id) || genId('sk'),
      name: asString(item.name),
      category: asString(item.category) || 'General',
      level: normalizeLevel(item.level),
    }))
    .filter((s) => Boolean(s.name));

  const projects: ParsedProject[] = (Array.isArray(contentObj.projects) ? contentObj.projects : []).map(
    (item: Record<string, unknown>) => ({
      id: asString(item.id) || genId('proj'),
      name: asString(item.name || item.title),
      description: asString(item.description),
      techStack: asStringArray(item.techStack || item.technologies),
      startDate: normalizeJsonDate(item.startDate),
      endDate: item.current ? undefined : normalizeJsonDate(item.endDate) || undefined,
      current: Boolean(item.current),
      url: asString(item.url || item.liveUrl) || undefined,
      githubUrl: asString(item.githubUrl || item.github) || undefined,
      achievements: asStringArray(item.achievements),
    })
  );

  const certifications: ParsedCertification[] = (
    Array.isArray(contentObj.certifications) ? contentObj.certifications : []
  ).map((item: Record<string, unknown>) => ({
    id: asString(item.id) || genId('cert'),
    name: asString(item.name),
    issuer: asString(item.issuer),
    issueDate: normalizeJsonDate(item.issueDate || item.date),
    expiryDate: normalizeJsonDate(item.expiryDate) || undefined,
    credentialId: asString(item.credentialId) || undefined,
    url: asString(item.url) || undefined,
  }));

  const additionalInfo: ParsedAdditionalInfoItem[] = (
    Array.isArray(contentObj.additionalInfo) ? contentObj.additionalInfo : []
  ).map((item: Record<string, unknown>) => ({
    id: asString(item.id) || genId('add'),
    title: asString(item.title),
    content: asStringArray(item.content),
  }));

  const customSections: ParsedCustomSection[] = (
    Array.isArray(contentObj.customSections) ? contentObj.customSections : []
  ).map((item: Record<string, unknown>, idx: number) => ({
    id: asString(item.id) || genId('cust'),
    title: asString(item.title) || 'Custom Section',
    content: asString(item.content),
    order: typeof item.order === 'number' ? item.order : idx,
  }));

  const base = {
    personalInfo,
    summary: asString(contentObj.summary),
    experience,
    education,
    skills,
    projects,
    certifications,
    additionalInfo,
    customSections,
  };

  const explicitOrder = Array.isArray(contentObj.sectionOrder)
    ? (contentObj.sectionOrder as Array<Record<string, unknown>>)
    : undefined;
  const { sectionOrder, reports } = buildSectionOrderAndReports(base, explicitOrder);

  return {
    title:
      fallbackTitle ||
      (personalInfo.fullName ? `${personalInfo.fullName} - Imported Resume` : 'Imported Resume'),
    templateId: fallbackTemplateId || 'professional',
    content: { ...base, sectionOrder },
    reports,
  };
}

function mapJsonResumeStandard(data: Record<string, unknown>): {
  title: string;
  templateId: string;
  content: ParsedResumeContent;
  reports: SectionParseReport[];
} {
  const basics = (data.basics || {}) as Record<string, unknown>;
  const loc = (basics.location || {}) as Record<string, unknown>;
  const profiles = Array.isArray(basics.profiles)
    ? (basics.profiles as Record<string, unknown>[])
    : [];

  let linkedin: string | undefined;
  let github: string | undefined;
  for (const p of profiles) {
    const net = asString(p.network).toLowerCase();
    const url = asString(p.url);
    if (!url) continue;
    if (net.includes('linkedin') || url.includes('linkedin.com')) linkedin = url;
    else if (net.includes('github') || url.includes('github.com')) github = url;
  }

  const locationStr = [asString(loc.city), asString(loc.region), asString(loc.countryCode)]
    .filter(Boolean)
    .join(', ');

  const personalInfo: ParsedPersonalInfo = {
    fullName: asString(basics.name),
    title: asString(basics.label),
    email: asString(basics.email),
    phone: asString(basics.phone),
    location: locationStr,
    linkedin,
    github,
    portfolio: asString(basics.url || basics.website) || undefined,
  };

  const experience: ParsedWorkExperience[] = (Array.isArray(data.work) ? data.work : []).map(
    (w: Record<string, unknown>) => ({
      id: genId('exp'),
      jobTitle: asString(w.position),
      company: asString(w.name || w.company),
      location: asString(w.location),
      startDate: normalizeJsonDate(w.startDate),
      endDate: normalizeJsonDate(w.endDate) || undefined,
      current: !w.endDate,
      description: asString(w.summary),
      achievements: asStringArray(w.highlights),
    })
  );

  const education: ParsedEducation[] = (Array.isArray(data.education) ? data.education : []).map(
    (e: Record<string, unknown>) => ({
      id: genId('edu'),
      degree: [asString(e.studyType), asString(e.area)].filter(Boolean).join(' in '),
      institution: asString(e.institution),
      location: asString(e.location),
      startDate: normalizeJsonDate(e.startDate),
      endDate: normalizeJsonDate(e.endDate) || undefined,
      gpa: asString(e.score || e.gpa) || undefined,
      coursework: asStringArray(e.courses),
    })
  );

  const skills: ParsedSkill[] = [];
  if (Array.isArray(data.skills)) {
    for (const s of data.skills as Record<string, unknown>[]) {
      const cat = asString(s.name) || 'General';
      const keywords = asStringArray(s.keywords);
      const level = normalizeLevel(s.level);
      if (keywords.length > 0) {
        for (const kw of keywords) {
          skills.push({ id: genId('sk'), name: kw, category: cat, level });
        }
      } else if (cat) {
        skills.push({ id: genId('sk'), name: cat, category: 'General', level });
      }
    }
  }

  const projects: ParsedProject[] = (Array.isArray(data.projects) ? data.projects : []).map(
    (p: Record<string, unknown>) => {
      const url = asString(p.url);
      const isGh = url.toLowerCase().includes('github.com');
      return {
        id: genId('proj'),
        name: asString(p.name),
        description: asString(p.description),
        techStack: asStringArray(p.keywords || p.roles),
        startDate: normalizeJsonDate(p.startDate),
        endDate: normalizeJsonDate(p.endDate) || undefined,
        current: !p.endDate && Boolean(p.startDate),
        url: isGh ? undefined : url || undefined,
        githubUrl: isGh ? url : undefined,
        achievements: asStringArray(p.highlights),
      };
    }
  );

  const certifications: ParsedCertification[] = (
    Array.isArray(data.certificates) ? data.certificates : []
  ).map((c: Record<string, unknown>) => ({
    id: genId('cert'),
    name: asString(c.name),
    issuer: asString(c.issuer),
    issueDate: normalizeJsonDate(c.date),
    url: asString(c.url) || undefined,
  }));

  const additionalInfo: ParsedAdditionalInfoItem[] = [];
  if (Array.isArray(data.languages) && data.languages.length > 0) {
    additionalInfo.push({
      id: genId('add'),
      title: 'Languages',
      content: (data.languages as Record<string, unknown>[])
        .map((l) => [asString(l.language), asString(l.fluency) ? `(${asString(l.fluency)})` : ''].filter(Boolean).join(' '))
        .filter(Boolean),
    });
  }
  if (Array.isArray(data.awards) && data.awards.length > 0) {
    additionalInfo.push({
      id: genId('add'),
      title: 'Awards',
      content: (data.awards as Record<string, unknown>[])
        .map((a) => [asString(a.title), asString(a.awarder)].filter(Boolean).join(' - '))
        .filter(Boolean),
    });
  }
  if (Array.isArray(data.interests) && data.interests.length > 0) {
    additionalInfo.push({
      id: genId('add'),
      title: 'Interests',
      content: (data.interests as Record<string, unknown>[])
        .map((i) => asString(i.name))
        .filter(Boolean),
    });
  }

  const base = {
    personalInfo,
    summary: asString(basics.summary),
    experience,
    education,
    skills,
    projects,
    certifications,
    additionalInfo,
    customSections: [],
  };
  const { sectionOrder, reports } = buildSectionOrderAndReports(base);

  return {
    title: personalInfo.fullName
      ? `${personalInfo.fullName} - Imported Resume`
      : 'Imported Resume',
    templateId: 'professional',
    content: { ...base, sectionOrder },
    reports,
  };
}

/**
 * Lossless JSON resume extractor supporting:
 * 1. Frontend ResumeExport v1.0.0 ({ metadata, resume: { personalInfo, sections, ... } })
 * 2. Backend ExportedResume v1.0 ({ version, resume: { title, templateId, content } })
 * 3. Direct ResumeContent ({ personalInfo, experience, ... })
 * 4. Standard JSON Resume (jsonresume.org: { basics, work, education, skills, ... })
 */
export function extractJsonResume(rawJson: string, fileName: string): ParseResumeResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Invalid JSON file: could not parse JSON syntax');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid JSON resume: expected a JSON object');
  }

  const obj = parsed as Record<string, unknown>;
  let mapped: {
    title: string;
    templateId: string;
    content: ParsedResumeContent;
    reports: SectionParseReport[];
  };

  if (obj.resume && typeof obj.resume === 'object') {
    const resumeObj = obj.resume as Record<string, unknown>;
    if (Array.isArray(resumeObj.sections)) {
      mapped = mapFrontendResumeObject(resumeObj);
    } else if (resumeObj.content && typeof resumeObj.content === 'object') {
      mapped = mapBackendContentObject(
        resumeObj.content as Record<string, unknown>,
        asString(resumeObj.title) || undefined,
        asString(resumeObj.templateId) || undefined
      );
    } else {
      throw new Error('Unrecognized resume JSON structure inside "resume" key');
    }
  } else if (obj.basics && typeof obj.basics === 'object') {
    mapped = mapJsonResumeStandard(obj);
  } else if (Array.isArray(obj.sections) && obj.personalInfo) {
    mapped = mapFrontendResumeObject(obj);
  } else if (obj.personalInfo || obj.experience || obj.education || obj.skills) {
    mapped = mapBackendContentObject(obj);
  } else {
    throw new Error(
      'Unsupported JSON format. Expected ResumeBuilder export JSON or JSON Resume (jsonresume.org) format.'
    );
  }

  const warnings: string[] = [];
  if (!mapped.content.personalInfo.fullName) {
    warnings.push('No full name found in JSON file.');
  }
  if (!mapped.content.personalInfo.email) {
    warnings.push('No email address found in JSON file.');
  }

  return {
    suggestedTitle: mapped.title,
    suggestedTemplateId: mapped.templateId,
    content: mapped.content,
    meta: {
      fileName,
      fileType: 'json',
      pageCount: 1,
      layoutType: 'single-column',
      overallConfidence: 100,
      sectionReports: mapped.reports,
      warnings,
      unmappedLines: [],
      aiEnhanced: false,
    },
  };
}
