import { logger } from '../../utils/logger';
import { extractJsonFromLlmText } from '../parser/ai-normalizer';

export type LlmProvider = 'none' | 'cloudflare' | 'openai-compatible';

export interface LlmJsonRequest {
  system: string;
  user: string;
  maxTokens?: number;
}

export interface LlmJsonClient {
  readonly provider: LlmProvider;
  readonly model: string;
  isEnabled(): boolean;
  completeJson(request: LlmJsonRequest): Promise<Record<string, unknown>>;
}

const DEFAULT_CF_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';
const DEFAULT_TIMEOUT_MS = 22_000;

function getAtsTimeoutMs(): number {
  const parsed = parseInt(process.env.AI_ATS_TIMEOUT_MS || '', 10);
  if (!Number.isNaN(parsed) && parsed >= 3000 && parsed <= 27_000) return parsed;
  return DEFAULT_TIMEOUT_MS;
}

class NoopLlmClient implements LlmJsonClient {
  readonly provider: LlmProvider = 'none';
  readonly model = '';
  isEnabled(): boolean {
    return false;
  }
  async completeJson(): Promise<Record<string, unknown>> {
    throw new Error('AI provider is not configured');
  }
}

class CloudflareLlmClient implements LlmJsonClient {
  readonly provider: LlmProvider = 'cloudflare';

  constructor(
    private readonly accountId: string,
    private readonly apiToken: string,
    readonly model: string,
    private readonly timeoutMs: number
  ) {}

  isEnabled(): boolean {
    return Boolean(this.accountId && this.apiToken);
  }

  async completeJson(req: LlmJsonRequest): Promise<Record<string, unknown>> {
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
      this.accountId
    )}/ai/run/${this.model}`;

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user },
        ],
        temperature: 0.2,
        max_tokens: req.maxTokens ?? 3000,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Cloudflare Workers AI HTTP ${response.status}: ${errText.slice(0, 200)}`);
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
      throw new Error(
        `Cloudflare Workers AI failed: ${payload.errors?.[0]?.message || 'unknown error'}`
      );
    }

    const raw = payload.result?.response ?? payload.result?.choices?.[0]?.message?.content;
    if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
    return extractJsonFromLlmText(typeof raw === 'string' ? raw : '');
  }
}

class OpenAiCompatibleLlmClient implements LlmJsonClient {
  readonly provider: LlmProvider = 'openai-compatible';
  private readonly baseUrl: string;

  constructor(
    baseUrl: string,
    private readonly apiKey: string,
    readonly model: string,
    private readonly timeoutMs: number
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  isEnabled(): boolean {
    return Boolean(this.baseUrl && this.model);
  }

  async completeJson(req: LlmJsonRequest): Promise<Record<string, unknown>> {
    const endpoint = this.baseUrl.endsWith('/chat/completions')
      ? this.baseUrl
      : `${this.baseUrl}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user },
        ],
        temperature: 0.2,
        max_tokens: req.maxTokens ?? 3000,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`OpenAI-compatible AI HTTP ${response.status}: ${errText.slice(0, 200)}`);
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) throw new Error('OpenAI-compatible AI returned empty content');
    return extractJsonFromLlmText(content);
  }
}

/**
 * Builds the JSON chat client used by the ATS analyzer.
 * Reuses the AI_IMPORT_* provider config; AI_ATS_MODEL optionally overrides the model
 * so critique/rewrite quality can be tuned without affecting resume import.
 */
export function createAtsLlmClient(): LlmJsonClient {
  const provider = (process.env.AI_IMPORT_PROVIDER || 'none').trim().toLowerCase();
  const atsModel = (process.env.AI_ATS_MODEL || '').trim();
  const timeoutMs = getAtsTimeoutMs();

  if (provider === 'cloudflare') {
    const accountId = (process.env.CF_ACCOUNT_ID || '').trim();
    const apiToken = (process.env.CF_API_TOKEN || '').trim();
    const model = atsModel || (process.env.AI_IMPORT_MODEL || '').trim() || DEFAULT_CF_MODEL;
    if (!accountId || !apiToken) {
      logger.warn('ATS AI: cloudflare provider configured without CF_ACCOUNT_ID/CF_API_TOKEN');
      return new NoopLlmClient();
    }
    return new CloudflareLlmClient(accountId, apiToken, model, timeoutMs);
  }

  if (provider === 'openai-compatible') {
    const baseUrl = (process.env.AI_IMPORT_BASE_URL || '').trim();
    const apiKey = (process.env.AI_IMPORT_API_KEY || '').trim();
    const model = atsModel || (process.env.AI_IMPORT_MODEL || '').trim();
    if (!baseUrl || !model) {
      logger.warn('ATS AI: openai-compatible provider configured without base URL or model');
      return new NoopLlmClient();
    }
    return new OpenAiCompatibleLlmClient(baseUrl, apiKey, model, timeoutMs);
  }

  return new NoopLlmClient();
}
