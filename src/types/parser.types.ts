export type SupportedImportFileType = 'pdf' | 'docx' | 'txt' | 'json';

export type LayoutType = 'single-column' | 'two-column' | 'mixed';

export type CanonicalSectionType =
  | 'summary'
  | 'experience'
  | 'projects'
  | 'skills'
  | 'education'
  | 'certifications'
  | 'additional-info'
  | 'custom';

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export type SectionMatchReason =
  | 'exact-heading'
  | 'fuzzy-heading'
  | 'content-inferred'
  | 'positional'
  | 'custom-fallback'
  | 'json-direct';

export interface RawTextItem {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontName: string;
  isBold: boolean;
  isItalic: boolean;
  isAllCaps: boolean;
  page: number;
  hyperlink?: string;
}

export interface DocumentLine {
  text: string;
  items: RawTextItem[];
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  maxFontSize: number;
  isBold: boolean;
  isItalic: boolean;
  isAllCaps: boolean;
  isBullet: boolean;
  indent: number;
  gapAbove: number;
  column: number; // 0 = full-width/left, 1 = right column
  links: string[];
}

export interface ParsedDocument {
  lines: DocumentLine[];
  pageCount: number;
  layoutType: LayoutType;
  isScannedPdf: boolean;
  rawText: string;
  hyperlinks: string[];
}

export interface ClassifiedSectionBlock {
  sectionId: string;
  detectedHeading: string;
  mappedType: CanonicalSectionType;
  confidence: ConfidenceLevel;
  matchReason: SectionMatchReason;
  lines: DocumentLine[];
  rawText: string;
  order: number;
}

export interface SectionParseReport {
  sectionId: string;
  detectedHeading: string;
  mappedType: CanonicalSectionType;
  confidence: ConfidenceLevel;
  matchReason: SectionMatchReason;
  itemCount: number;
  rawText: string;
}

export interface ParsedPersonalInfo {
  fullName: string;
  title: string;
  email: string;
  phone: string;
  location: string;
  linkedin?: string;
  github?: string;
  portfolio?: string;
  website?: string;
}

export interface ParsedWorkExperience {
  id: string;
  jobTitle: string;
  company: string;
  location: string;
  startDate: string;
  endDate?: string;
  current: boolean;
  description: string;
  achievements: string[];
}

export interface ParsedEducation {
  id: string;
  degree: string;
  institution: string;
  location: string;
  startDate: string;
  endDate?: string;
  gpa?: string;
  coursework?: string[];
}

export interface ParsedSkill {
  id: string;
  name: string;
  category: string;
  level: 'beginner' | 'intermediate' | 'advanced' | 'expert';
}

export interface ParsedProject {
  id: string;
  name: string;
  description: string;
  techStack: string[];
  startDate: string;
  endDate?: string;
  current: boolean;
  url?: string;
  githubUrl?: string;
  achievements: string[];
}

export interface ParsedCertification {
  id: string;
  name: string;
  issuer: string;
  issueDate: string;
  expiryDate?: string;
  credentialId?: string;
  url?: string;
}

export interface ParsedAdditionalInfoItem {
  id: string;
  title: string;
  content: string[];
}

export interface ParsedCustomSection {
  id: string;
  title: string;
  content: string;
  order?: number;
}

export interface ParsedSectionMetadata {
  id: string;
  type: CanonicalSectionType;
  title: string;
  enabled: boolean;
  order: number;
}

export interface ParsedResumeContent {
  personalInfo: ParsedPersonalInfo;
  summary: string;
  experience: ParsedWorkExperience[];
  education: ParsedEducation[];
  skills: ParsedSkill[];
  projects: ParsedProject[];
  certifications: ParsedCertification[];
  additionalInfo: ParsedAdditionalInfoItem[];
  customSections: ParsedCustomSection[];
  sectionOrder: ParsedSectionMetadata[];
}

export interface AiQuotaInfo {
  used: number;
  limit: number; // -1 means unlimited
  remaining: number; // -1 means unlimited
}

export type AiFallbackReason = 'quota_exceeded' | 'ai_error';

export interface ParseResumeMeta {
  fileName: string;
  fileType: SupportedImportFileType;
  pageCount: number;
  layoutType: LayoutType;
  overallConfidence: number; // 0..100
  sectionReports: SectionParseReport[];
  warnings: string[];
  unmappedLines: string[];
  aiEnhanced: boolean;
  aiAvailable?: boolean;
  aiProvider?: string;
  aiQuota?: AiQuotaInfo;
  aiFallbackReason?: AiFallbackReason;
}

export interface ParseResumeResponse {
  suggestedTitle: string;
  suggestedTemplateId: string;
  content: ParsedResumeContent;
  meta: ParseResumeMeta;
}

export interface ParseResumeInput {
  fileName?: string;
  mimeType?: string;
  contentBase64?: string;
  rawText?: string;
  forceAi?: boolean;
  skipAi?: boolean;
}
