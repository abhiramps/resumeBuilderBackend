import { ParsedDocument, ParseResumeResponse } from '../../types/parser.types';

export type AiImportProvider = 'none' | 'cloudflare' | 'openai-compatible';

export interface AiResumeEnhancer {
  readonly provider: AiImportProvider;
  isEnabled(): boolean;
  enhance(
    document: ParsedDocument,
    deterministicResult: ParseResumeResponse
  ): Promise<ParseResumeResponse>;
}

/**
 * Phase 1 No-Op AI Enhancer.
 * Keeps the resume import pipeline 100% deterministic with zero external AI calls,
 * while establishing the clean pluggable seam for Phase 2 (Cloudflare Workers AI,
 * self-hosted Ollama / llama.cpp, Hugging Face Space, or Groq fallback).
 */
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

export function createAiResumeEnhancer(): AiResumeEnhancer {
  // Phase 2 will read process.env.AI_IMPORT_PROVIDER ('cloudflare' | 'openai-compatible')
  return new NoopAiResumeEnhancer();
}
