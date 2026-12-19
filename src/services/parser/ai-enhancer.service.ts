import { ParsedDocument, ParseResumeResponse } from '../../types/parser.types';
import { logger } from '../../utils/logger';
import { extractJsonFromLlmText, normalizeAndMergeAiResult } from './ai-normalizer';

export type AiImportProvider = 'none' | 'cloudflare' | 'openai-compatible';

export interface AiResumeEnhancer {
  readonly provider: AiImportProvider;
  isEnabled(): boolean;
  enhance(
    document: ParsedDocument,
    deterministicResult: ParseResumeResponse
  ): Promise<ParseResumeResponse>;
}

const MAX_PROMPT_CHARS = 12_000;
const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_CF_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';

const SYSTEM_PROMPT = `You are a strict, accurate resume-to-JSON extraction engine.
Rules:
1. Extract ONLY facts explicitly present in the provided resume text. NEVER invent dates, companies, degrees, metrics, or skills.
2. Output ONLY a single valid JSON object matching the exact schema below. Do not include markdown commentary or explanations.
3. Normalize all dates to "YYYY-MM" (use "YYYY-01" if only a year is given). If a role is ongoing ("Present"/"Current"), set "current": true and omit "endDate".
4. Preserve all bullet points under "achievements" as clean strings without leading bullet symbols.
5. Keep any unrecognized sections under "customSections" so zero information is lost.

Target JSON Schema:
{
  "personalInfo": {
    "fullName": "",
    "title": "",
    "email": "",
    "phone": "",
    "location": "",
    "linkedin": "",
    "github": "",
    "portfolio": ""
  },
  "summary": "",
  "experience": [
    {
      "jobTitle": "",
      "company": "",
      "location": "",
      "startDate": "YYYY-MM",
      "endDate": "YYYY-MM",
      "current": false,
      "description": "",
      "achievements": []
    }
  ],
  "education": [
    {
      "degree": "",
      "institution": "",
      "location": "",
      "startDate": "YYYY-MM",
      "endDate": "YYYY-MM",
      "gpa": "",
      "coursework": []
    }
  ],
  "skills": [
    { "name": "", "category": "", "level": "intermediate" }
  ],
  "projects": [
    {
      "name": "",
      "description": "",
      "techStack": [],
      "startDate": "YYYY-MM",
      "endDate": "YYYY-MM",
      "current": false,
      "url": "",
      "githubUrl": "",
      "achievements": []
    }
  ],
  "certifications": [
    { "name": "", "issuer": "", "issueDate": "YYYY-MM", "expiryDate": "", "credentialId": "", "url": "" }
  ],
  "additionalInfo": [
    { "title": "Languages", "content": [] }
  ],
  "customSections": [
    { "title": "", "content": "" }
  ]
}`;

function buildUserPrompt(document: ParsedDocument): string {
  const truncatedText =
    document.rawText.length > MAX_PROMPT_CHARS
      ? `${document.rawText.slice(0, MAX_PROMPT_CHARS)}\n...[truncated]`
      : document.rawText;

  const linksSection =
    document.hyperlinks.length > 0
      ? `\n\nEmbedded document hyperlinks:\n${document.hyperlinks.slice(0, 20).join('\n')}`
      : '';

  return `Extract the following resume into the target JSON schema:\n\n${truncatedText}${linksSection}`;
}

function getTimeoutMs(): number {
  const parsed = parseInt(process.env.AI_IMPORT_TIMEOUT_MS || '', 10);
  if (!Number.isNaN(parsed) && parsed >= 2000 && parsed <= 25_000) {
    return parsed;
  }
  return DEFAULT_TIMEOUT_MS;
}

class NoopAiResumeEnhancer implements AiResumeEnhancer {
  readonly provider: AiImportProvider = 'none';

  isEnabled(): boolean {
    return false;
  }

  async enhance(
    _document: ParsedDocument,
    deterministicResult: ParseResumeResponse
  ): Promise<ParseResumeResponse> {
    return deterministicResult;
  }
}

/**
 * Cloudflare Workers AI adapter (10,000 free Neurons/day on Workers Free tier).
 * Uses Node 24 native fetch — zero external SDK dependencies.
 */
export class CloudflareAiResumeEnhancer implements AiResumeEnhancer {
  readonly provider: AiImportProvider = 'cloudflare';
  private readonly accountId: string;
  private readonly apiToken: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  constructor(opts: {
    accountId: string;
    apiToken: string;
    model?: string;
    timeoutMs?: number;
  }) {
    this.accountId = opts.accountId;
    this.apiToken = opts.apiToken;
    this.model = opts.model || DEFAULT_CF_MODEL;
    this.timeoutMs = opts.timeoutMs || getTimeoutMs();
  }

  isEnabled(): boolean {
    return Boolean(this.accountId && this.apiToken);
  }

  async enhance(
    document: ParsedDocument,
    deterministicResult: ParseResumeResponse
  ): Promise<ParseResumeResponse> {
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
      this.accountId
    )}/ai/run/${this.model}`;

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: buildUserPrompt(document) },
        ],
        temperature: 0.1,
        max_tokens: 2500,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(
        `Cloudflare Workers AI HTTP ${response.status}: ${errText.slice(0, 200)}`
      );
    }

    const payload = (await response.json()) as {
      success?: boolean;
      result?: {
        response?: string | Record<string, unknown>;
        choices?: Array<{ message?: { content?: string } }>;
      };
      errors?: Array<{ message?: string }>;
    };

    if (payload.success === false) {
      const msg = payload.errors?.[0]?.message || 'Unknown Cloudflare Workers AI error';
      throw new Error(`Cloudflare Workers AI failed: ${msg}`);
    }

    const rawResponse =
      payload.result?.response ?? payload.result?.choices?.[0]?.message?.content;

    const aiJson =
      rawResponse && typeof rawResponse === 'object'
        ? (rawResponse as Record<string, unknown>)
        : extractJsonFromLlmText(typeof rawResponse === 'string' ? rawResponse : '');

    return normalizeAndMergeAiResult(
      aiJson,
      document,
      deterministicResult,
      `cloudflare:${this.model}`
    );
  }
}

/**
 * OpenAI-compatible Chat Completions adapter.
 * Works seamlessly with Groq free tier, self-hosted Ollama / llama.cpp on Oracle Cloud,
 * Hugging Face Docker Spaces (NuExtract / Qwen2.5), OpenRouter, or vLLM.
 */
export class OpenAiCompatibleResumeEnhancer implements AiResumeEnhancer {
  readonly provider: AiImportProvider = 'openai-compatible';
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  constructor(opts: {
    baseUrl: string;
    apiKey?: string;
    model: string;
    timeoutMs?: number;
  }) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.apiKey = opts.apiKey || '';
    this.model = opts.model;
    this.timeoutMs = opts.timeoutMs || getTimeoutMs();
  }

  isEnabled(): boolean {
    return Boolean(this.baseUrl && this.model);
  }

  async enhance(
    document: ParsedDocument,
    deterministicResult: ParseResumeResponse
  ): Promise<ParseResumeResponse> {
    const endpoint = this.baseUrl.endsWith('/chat/completions')
      ? this.baseUrl
      : `${this.baseUrl}/chat/completions`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: buildUserPrompt(document) },
        ],
        temperature: 0.1,
        max_tokens: 2500,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(
        `OpenAI-compatible AI HTTP ${response.status}: ${errText.slice(0, 200)}`
      );
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error('OpenAI-compatible AI returned empty choices content');
    }

    const aiJson = extractJsonFromLlmText(content);
    return normalizeAndMergeAiResult(
      aiJson,
      document,
      deterministicResult,
      `openai-compatible:${this.model}`
    );
  }
}

export function createAiResumeEnhancer(): AiResumeEnhancer {
  const provider = (process.env.AI_IMPORT_PROVIDER || 'none').trim().toLowerCase();

  if (provider === 'cloudflare') {
    const accountId = (process.env.CF_ACCOUNT_ID || '').trim();
    const apiToken = (process.env.CF_API_TOKEN || '').trim();
    const model = (process.env.AI_IMPORT_MODEL || '').trim() || DEFAULT_CF_MODEL;
    if (!accountId || !apiToken) {
      logger.warn(
        'AI_IMPORT_PROVIDER=cloudflare configured but CF_ACCOUNT_ID or CF_API_TOKEN is missing; falling back to deterministic parser.'
      );
      return new NoopAiResumeEnhancer();
    }
    return new CloudflareAiResumeEnhancer({ accountId, apiToken, model });
  }

  if (provider === 'openai-compatible') {
    const baseUrl = (process.env.AI_IMPORT_BASE_URL || '').trim();
    const apiKey = (process.env.AI_IMPORT_API_KEY || '').trim();
    const model = (process.env.AI_IMPORT_MODEL || '').trim();
    if (!baseUrl || !model) {
      logger.warn(
        'AI_IMPORT_PROVIDER=openai-compatible configured but AI_IMPORT_BASE_URL or AI_IMPORT_MODEL is missing; falling back to deterministic parser.'
      );
      return new NoopAiResumeEnhancer();
    }
    return new OpenAiCompatibleResumeEnhancer({ baseUrl, apiKey, model });
  }

  return new NoopAiResumeEnhancer();
}
