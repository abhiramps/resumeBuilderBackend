import { prisma } from '../../utils/prisma';
import { logger } from '../../utils/logger';
import { AppError, GatewayTimeoutError, QuotaExceededError } from '../../utils/errors';
import { Prisma } from '@prisma/client';
import {
  AtsAnalysisResult,
  AtsAnalyzeRequest,
  AtsCategoryId,
  AtsCategoryScore,
  AtsKeywordReport,
  AtsPayloadItem,
  AtsSuggestion,
  AtsSuggestionPriority,
  AtsTargetField,
} from '../../types/ats.types';
import { LlmJsonClient, createAtsLlmClient } from '../ai/llm-client';
import { AiAtsQuotaService } from './ats-quota.service';
import { ATS_SYSTEM_PROMPT, buildAtsUserPrompt, serializeResumeForPrompt } from './ats-prompt';

const MAX_SUGGESTIONS = 8;
const MAX_REWRITE_CHARS = 600;
const RULE_WEIGHT = 0.4;
const AI_WEIGHT = 0.6;

const CATEGORY_LABELS: Record<AtsCategoryId, string> = {
  impact: 'Impact & metrics',
  clarity: 'Clarity & wording',
  relevance: 'Relevance',
  keywords: 'Keywords',
  structure: 'Structure',
};
const CATEGORY_IDS = Object.keys(CATEGORY_LABELS) as AtsCategoryId[];
const PRIORITIES: AtsSuggestionPriority[] = ['high', 'medium', 'low'];

/* ------------------------------------------------------------------ */
/* Pure helpers (exported for unit tests)                              */
/* ------------------------------------------------------------------ */

const clampScore = (n: unknown): number | null => {
  const v = typeof n === 'string' ? parseFloat(n) : (n as number);
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.max(0, Math.min(100, Math.round(v)));
};

const asString = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.trim().slice(0, max) : '';

const collapse = (s: string): string => s.replace(/\s+/g, ' ').trim();

const stripBullet = (s: string): string => s.replace(/^[\s•◦▪■●○\-*–—]+/, '').trim();

/** Synonym groups: any member matches any other member. */
const ALIAS_GROUPS: string[][] = [
  ['javascript', 'js', 'ecmascript'],
  ['typescript', 'ts'],
  ['kubernetes', 'k8s'],
  ['postgresql', 'postgres', 'psql'],
  ['node.js', 'nodejs', 'node'],
  ['react', 'react.js', 'reactjs'],
  ['vue', 'vue.js', 'vuejs'],
  ['angular', 'angularjs'],
  ['amazon web services', 'aws'],
  ['google cloud platform', 'gcp', 'google cloud'],
  ['continuous integration', 'ci/cd', 'ci', 'cicd'],
  ['machine learning', 'ml'],
  ['artificial intelligence', 'ai'],
  ['natural language processing', 'nlp'],
  ['rest api', 'restful api', 'rest apis', 'restful apis', 'rest'],
  ['mongodb', 'mongo'],
  ['c#', 'csharp'],
  ['c++', 'cpp'],
  ['user experience', 'ux'],
  ['user interface', 'ui'],
  ['search engine optimization', 'seo'],
  ['project management', 'project manager'],
];

const aliasLookup = new Map<string, string[]>();
for (const group of ALIAS_GROUPS) {
  for (const term of group) aliasLookup.set(term, group);
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

export function normalizeForMatch(text: string): string {
  return ` ${text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')} `;
}

/** Whole-word match that is safe for terms like "c++", "c#", "node.js". */
export function containsTerm(normalizedText: string, term: string): boolean {
  const t = term.toLowerCase().trim();
  if (!t) return false;
  const variants = new Set<string>([t]);
  if (t.length > 3 && !t.endsWith('s')) variants.add(`${t}s`);
  if (t.length > 3 && t.endsWith('s')) variants.add(t.slice(0, -1));
  for (const v of variants) {
    const re = new RegExp(`(^|[^a-z0-9+#])${escapeRegExp(v)}(?![a-z0-9+#])`, 'i');
    if (re.test(normalizedText)) return true;
  }
  return false;
}

export interface JobKeywordInput {
  keyword: string;
  aliases: string[];
  importance: AtsSuggestionPriority;
  hint?: string;
}

export function parseJobKeywords(raw: unknown): JobKeywordInput[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: JobKeywordInput[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const keyword = asString(e.keyword, 60);
    if (!keyword || seen.has(keyword.toLowerCase())) continue;
    seen.add(keyword.toLowerCase());
    const aliases = Array.isArray(e.aliases)
      ? (e.aliases as unknown[])
          .map((a) => asString(a, 60))
          .filter(Boolean)
          .slice(0, 6)
      : [];
    const importance = PRIORITIES.includes(e.importance as AtsSuggestionPriority)
      ? (e.importance as AtsSuggestionPriority)
      : 'medium';
    const hint = asString(e.hint, 200) || undefined;
    out.push({ keyword, aliases, importance, hint });
    if (out.length >= 25) break;
  }
  return out;
}

/**
 * Deterministically decides which JD keywords appear in the resume.
 * The model only proposes keywords; presence is never taken from the model.
 */
export function verifyKeywords(resumeText: string, keywords: JobKeywordInput[]): AtsKeywordReport {
  const text = normalizeForMatch(resumeText);
  const matched: string[] = [];
  const missing: AtsKeywordReport['missing'] = [];
  const weight = { high: 3, medium: 2, low: 1 } as const;
  let total = 0;
  let got = 0;

  for (const k of keywords) {
    const candidates = new Set<string>([k.keyword, ...k.aliases]);
    for (const c of [...candidates]) {
      (aliasLookup.get(c.toLowerCase()) || []).forEach((a) => candidates.add(a));
    }
    const found = [...candidates].some((c) => containsTerm(text, c));
    total += weight[k.importance];
    if (found) {
      got += weight[k.importance];
      matched.push(k.keyword);
    } else {
      missing.push({ keyword: k.keyword, importance: k.importance, hint: k.hint });
    }
  }

  const order = { high: 0, medium: 1, low: 2 } as const;
  missing.sort((a, b) => order[a.importance] - order[b.importance]);
  return {
    matchScore: total === 0 ? 0 : Math.round((got / total) * 100),
    matched,
    missing,
  };
}

export function resumeToPlainText(resume: AtsAnalyzeRequest['resume']): string {
  const p = resume.personalInfo;
  const parts: string[] = [p.fullName, p.title, p.location, p.email].filter((x): x is string =>
    Boolean(x)
  );
  for (const s of resume.sections) {
    parts.push(s.title);
    for (const item of s.items) {
      parts.push(
        [
          item.heading,
          item.subheading,
          item.description,
          ...(item.bullets || []),
          ...(item.tags || []),
        ]
          .filter(Boolean)
          .join(' ')
      );
    }
  }
  return parts.join('\n');
}

interface TargetIndex {
  get(sectionId: string, itemId: string | undefined): AtsPayloadItem | undefined;
  sectionType(sectionId: string): string | undefined;
}

function buildTargetIndex(resume: AtsAnalyzeRequest['resume']): TargetIndex {
  const sections = new Map(resume.sections.map((s) => [s.id, s]));
  return {
    get(sectionId, itemId) {
      const section = sections.get(sectionId);
      if (!section) return undefined;
      if (!itemId) return section.type === 'summary' ? section.items[0] : undefined;
      return section.items.find((i) => i.id === itemId);
    },
    sectionType: (sectionId) => sections.get(sectionId)?.type,
  };
}

const PLACEHOLDER_RE = /\[[^\]\n]{1,40}\]/;
const NUMBER_RE = /\d[\d,.]*/g;

const numbersIn = (s: string): string[] =>
  (s.match(NUMBER_RE) || []).map((n) => n.replace(/[,.]+$/, ''));

/** True when `rewrite` introduces a number that is not in `original` (possible invented metric). */
export function introducesNewNumbers(original: string, rewrite: string): boolean {
  const cleaned = rewrite.replace(new RegExp(PLACEHOLDER_RE.source, 'g'), ' ');
  const known = new Set(numbersIn(original));
  return numbersIn(cleaned).some((n) => !known.has(n));
}

export function sanitizeSuggestions(
  raw: unknown,
  resume: AtsAnalyzeRequest['resume']
): AtsSuggestion[] {
  if (!Array.isArray(raw)) return [];
  const index = buildTargetIndex(resume);
  const out: AtsSuggestion[] = [];
  const usedTargets = new Set<string>();

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const title = asString(e.title, 140);
    const detail = asString(e.detail, 600);
    if (!title) continue;

    const priority = PRIORITIES.includes(e.priority as AtsSuggestionPriority)
      ? (e.priority as AtsSuggestionPriority)
      : 'medium';
    const category = CATEGORY_IDS.includes(e.category as AtsCategoryId)
      ? (e.category as string)
      : 'clarity';

    const suggestion: AtsSuggestion = {
      id: '',
      priority,
      category,
      title,
      detail: detail || title,
      applicable: false,
    };

    const t = e.target as Record<string, unknown> | undefined;
    const rewriteRaw = stripBullet(asString(e.rewrite, MAX_REWRITE_CHARS + 50));
    const originalRaw = asString(e.original, 2000);

    if (t && typeof t === 'object' && rewriteRaw) {
      const field = t.field as AtsTargetField;
      const sectionId = asString(t.sectionId, 100);
      const itemId = asString(t.itemId, 100) || undefined;
      const item = ['summary', 'description', 'bullet'].includes(field)
        ? index.get(sectionId, itemId)
        : undefined;

      let actual: string | undefined;
      let bulletIndex: number | undefined;
      if (item) {
        if (field === 'bullet') {
          const bi =
            typeof t.bulletIndex === 'number' ? t.bulletIndex : parseInt(String(t.bulletIndex), 10);
          if (Number.isInteger(bi) && bi >= 0) {
            actual = item.bullets?.[bi];
            bulletIndex = bi;
          }
        } else {
          actual = item.description;
        }
      }

      const targetKey = `${sectionId}:${item?.id}:${field}:${bulletIndex ?? ''}`;
      const originalMatches =
        actual !== undefined && originalRaw !== '' && collapse(originalRaw) === collapse(actual);
      const rewriteOk =
        rewriteRaw.length <= MAX_REWRITE_CHARS &&
        collapse(rewriteRaw) !== collapse(actual || '') &&
        !introducesNewNumbers(actual || '', rewriteRaw);

      if (item && actual && originalMatches && rewriteOk && !usedTargets.has(targetKey)) {
        usedTargets.add(targetKey);
        suggestion.target = {
          sectionId,
          itemId: item.id,
          field,
          ...(bulletIndex !== undefined ? { bulletIndex } : {}),
        };
        suggestion.original = actual;
        suggestion.rewrite = rewriteRaw;
        suggestion.needsInput = PLACEHOLDER_RE.test(rewriteRaw);
        suggestion.applicable = true;
      }
    }

    out.push(suggestion);
    if (out.length >= MAX_SUGGESTIONS) break;
  }

  const rank = { high: 0, medium: 1, low: 2 } as const;
  out.sort((a, b) => rank[a.priority] - rank[b.priority]);
  out.forEach((s, i) => (s.id = `sug-${i + 1}`));
  return out;
}

export function normalizeCategories(
  raw: unknown,
  keywordScore: number | undefined
): AtsCategoryScore[] {
  const byId = new Map<AtsCategoryId, AtsCategoryScore>();
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      const id = e.id as AtsCategoryId;
      const score = clampScore(e.score);
      if (!CATEGORY_IDS.includes(id) || score === null || byId.has(id)) continue;
      byId.set(id, {
        id,
        label: CATEGORY_LABELS[id],
        score,
        summary: asString(e.summary, 240),
      });
    }
  }
  // With a job description the keyword score is computed in code, never by the model.
  if (keywordScore !== undefined) {
    byId.set('keywords', {
      id: 'keywords',
      label: CATEGORY_LABELS.keywords,
      score: keywordScore,
      summary: 'Share of job-description keywords found in your resume (weighted by importance).',
    });
  }
  return CATEGORY_IDS.filter((id) => byId.has(id)).map((id) => byId.get(id)!);
}

export function blendScore(aiScore: number, ruleScore?: number): number {
  if (ruleScore === undefined) return aiScore;
  return Math.round(RULE_WEIGHT * ruleScore + AI_WEIGHT * aiScore);
}

/* ------------------------------------------------------------------ */
/* Service                                                             */
/* ------------------------------------------------------------------ */

export interface AtsAnalyzerDeps {
  llm?: LlmJsonClient;
  quota?: AiAtsQuotaService;
}

export class AtsAnalyzerService {
  private readonly quota: AiAtsQuotaService;
  private readonly injectedLlm?: LlmJsonClient;

  constructor(deps: AtsAnalyzerDeps = {}) {
    this.quota = deps.quota ?? new AiAtsQuotaService();
    this.injectedLlm = deps.llm;
  }

  async analyze(input: AtsAnalyzeRequest, userId: string): Promise<AtsAnalysisResult> {
    const llm = this.injectedLlm ?? createAtsLlmClient();
    if (!llm.isEnabled()) {
      throw new AppError(503, 'AI analysis is not available right now', 'AI_UNAVAILABLE');
    }

    const quota = await this.quota.getQuota(userId);
    if (quota.limit !== -1 && quota.remaining <= 0) {
      const now = new Date();
      const resetsAt = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)
      ).toISOString();
      throw new QuotaExceededError(
        429,
        `You've used all ${quota.limit} AI ATS checks included for this month. Rule-based checks still update live, or upgrade your plan for more AI checks.`,
        'AI_QUOTA_EXCEEDED',
        {
          resource: 'ai_ats_checks',
          used: quota.used,
          limit: quota.limit,
          remaining: 0,
          plan: 'current',
          resetsAt,
          upgradeUrl: '/pricing',
          quota,
        }
      );
    }

    const jobDescription = input.jobDescription?.trim() || undefined;
    const { text: promptResume, truncated } = serializeResumeForPrompt(input.resume);
    const userPrompt = buildAtsUserPrompt(promptResume, jobDescription);

    const started = Date.now();
    let aiRaw: Record<string, unknown>;
    try {
      aiRaw = await llm.completeJson({
        system: ATS_SYSTEM_PROMPT,
        user: userPrompt,
        maxTokens: 2000,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const isParseError = /json|parse/i.test(message) && !/HTTP|abort|timeout/i.test(message);
      if (isParseError && Date.now() - started < 10_000) {
        try {
          aiRaw = await llm.completeJson({
            system: ATS_SYSTEM_PROMPT,
            user: `${userPrompt}\n\nIMPORTANT: your previous reply was not valid JSON. Reply with ONLY the JSON object.`,
            maxTokens: 2000,
          });
        } catch (retryErr) {
          logger.warn('ATS AI retry failed', {
            provider: llm.provider,
            model: llm.model,
            elapsedMs: Date.now() - started,
            error: String(retryErr),
          });
          throw new AppError(503, 'AI analysis failed. Please try again.', 'AI_UNAVAILABLE');
        }
      } else {
        logger.warn('ATS AI call failed', {
          provider: llm.provider,
          model: llm.model,
          elapsedMs: Date.now() - started,
          error: message,
        });
        if (/abort|timeout|timed out/i.test(message)) {
          throw new GatewayTimeoutError(
            'AI analysis timed out. Please try again in a moment.',
            'AI_TIMEOUT'
          );
        }
        throw new AppError(503, 'AI analysis failed. Please try again.', 'AI_UNAVAILABLE');
      }
    }

    const result = this.buildResult(aiRaw, input, jobDescription, truncated, llm);
    result.meta.aiQuota = await this.quota.recordUsage(userId);

    if (input.resumeId) {
      await this.persist(input.resumeId, userId, result);
    }
    return result;
  }

  private buildResult(
    aiRaw: Record<string, unknown>,
    input: AtsAnalyzeRequest,
    jobDescription: string | undefined,
    truncated: boolean,
    llm: LlmJsonClient
  ): AtsAnalysisResult {
    let keywords: AtsKeywordReport | undefined;
    if (jobDescription) {
      const parsed = parseJobKeywords(aiRaw.jobKeywords);
      if (parsed.length > 0) {
        keywords = verifyKeywords(resumeToPlainText(input.resume), parsed);
      }
    }

    const categories = normalizeCategories(aiRaw.categories, keywords?.matchScore);
    let aiScore = clampScore(aiRaw.aiScore);
    if (aiScore === null && categories.length > 0) {
      aiScore = Math.round(categories.reduce((s, c) => s + c.score, 0) / categories.length);
    }
    if (aiScore === null) {
      throw new AppError(
        503,
        'AI returned an unusable analysis. Please try again.',
        'AI_UNAVAILABLE'
      );
    }

    const strengths = Array.isArray(aiRaw.strengths)
      ? (aiRaw.strengths as unknown[])
          .map((s) => asString(s, 200))
          .filter(Boolean)
          .slice(0, 5)
      : [];

    const ruleScore = clampScore(input.ruleScore) ?? undefined;

    return {
      overallScore: blendScore(aiScore, ruleScore),
      ruleScore,
      aiScore,
      verdict: asString(aiRaw.verdict, 400),
      categories,
      strengths,
      suggestions: sanitizeSuggestions(aiRaw.suggestions, input.resume),
      keywords,
      meta: {
        provider: llm.provider,
        model: llm.model,
        generatedAt: new Date().toISOString(),
        jobDescriptionUsed: Boolean(jobDescription),
        truncated,
        aiQuota: { used: 0, limit: 0, remaining: 0 },
      },
    };
  }

  /** Stores the score on the user's own resume using the existing ATS columns. Non-fatal. */
  private async persist(
    resumeId: string,
    userId: string,
    result: AtsAnalysisResult
  ): Promise<void> {
    try {
      const owned = await prisma.resume.findFirst({
        where: { id: resumeId, userId, deletedAt: null },
        select: { id: true },
      });
      if (!owned) return;
      await prisma.resume.update({
        where: { id: resumeId },
        data: {
          atsScore: result.overallScore,
          atsIssues: result.suggestions.slice(0, 5).map((s) => ({
            title: s.title,
            priority: s.priority,
            category: s.category,
          })) as unknown as Prisma.InputJsonValue,
          lastAtsCheckAt: new Date(),
        },
      });
    } catch (err) {
      logger.warn('Failed to persist ATS score', {
        resumeId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
