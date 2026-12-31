import { AiQuotaInfo } from './parser.types';

export type AtsSuggestionPriority = 'high' | 'medium' | 'low';
export type AtsTargetField = 'summary' | 'description' | 'bullet';
export type AtsCategoryId = 'impact' | 'clarity' | 'relevance' | 'keywords' | 'structure';

export interface AtsPayloadItem {
  id: string;
  heading?: string;
  subheading?: string;
  dates?: string;
  description?: string;
  bullets?: string[];
  tags?: string[];
}

export interface AtsPayloadSection {
  id: string;
  type: string;
  title: string;
  items: AtsPayloadItem[];
}

export interface AtsPayloadPersonalInfo {
  fullName?: string;
  title?: string;
  email?: string;
  phone?: string;
  location?: string;
  linkedin?: string;
  github?: string;
  portfolio?: string;
  website?: string;
}

export interface AtsAnalyzeRequest {
  resumeId?: string;
  jobDescription?: string;
  ruleScore?: number;
  resume: {
    personalInfo: AtsPayloadPersonalInfo;
    sections: AtsPayloadSection[];
  };
}

export interface AtsSuggestionTarget {
  sectionId: string;
  itemId?: string;
  field: AtsTargetField;
  bulletIndex?: number;
}

export interface AtsSuggestion {
  id: string;
  priority: AtsSuggestionPriority;
  category: string;
  title: string;
  detail: string;
  target?: AtsSuggestionTarget;
  original?: string;
  rewrite?: string;
  needsInput?: boolean;
  applicable: boolean;
}

export interface AtsCategoryScore {
  id: AtsCategoryId;
  label: string;
  score: number;
  summary: string;
}

export interface AtsKeywordReport {
  matchScore: number;
  matched: string[];
  missing: Array<{ keyword: string; importance: AtsSuggestionPriority; hint?: string }>;
}

export interface AtsAnalysisResult {
  overallScore: number;
  ruleScore?: number;
  aiScore: number;
  verdict: string;
  categories: AtsCategoryScore[];
  strengths: string[];
  suggestions: AtsSuggestion[];
  keywords?: AtsKeywordReport;
  meta: {
    provider: string;
    model: string;
    generatedAt: string;
    jobDescriptionUsed: boolean;
    truncated: boolean;
    aiQuota: AiQuotaInfo;
  };
}
