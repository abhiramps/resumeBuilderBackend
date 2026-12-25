import { createAtsLlmClient } from '../../src/services/ai/llm-client';

const ENV_KEYS = [
  'AI_IMPORT_PROVIDER',
  'AI_IMPORT_MODEL',
  'AI_IMPORT_BASE_URL',
  'AI_IMPORT_API_KEY',
  'AI_ATS_MODEL',
  'CF_ACCOUNT_ID',
  'CF_API_TOKEN',
];

describe('createAtsLlmClient', () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    ENV_KEYS.forEach((k) => {
      saved[k] = process.env[k];
      delete process.env[k];
    });
  });
  afterEach(() => {
    ENV_KEYS.forEach((k) => {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    });
    jest.restoreAllMocks();
  });

  it('is disabled when no provider is configured or config is incomplete', () => {
    expect(createAtsLlmClient().isEnabled()).toBe(false);
    process.env.AI_IMPORT_PROVIDER = 'openai-compatible';
    expect(createAtsLlmClient().isEnabled()).toBe(false);
    process.env.AI_IMPORT_PROVIDER = 'cloudflare';
    expect(createAtsLlmClient().isEnabled()).toBe(false);
  });

  it('prefers AI_ATS_MODEL over AI_IMPORT_MODEL and parses JSON from fenced text', async () => {
    process.env.AI_IMPORT_PROVIDER = 'openai-compatible';
    process.env.AI_IMPORT_BASE_URL = 'https://api.example.com/v1/';
    process.env.AI_IMPORT_MODEL = 'small-model';
    process.env.AI_ATS_MODEL = 'big-model';

    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '```json\n{"aiScore": 70}\n```' } }] }),
    } as Response);

    const client = createAtsLlmClient();
    expect(client.isEnabled()).toBe(true);
    expect(client.model).toBe('big-model');
    await expect(client.completeJson({ system: 's', user: 'u' })).resolves.toEqual({ aiScore: 70 });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example.com/v1/chat/completions');
    expect(JSON.parse((init as RequestInit).body as string).model).toBe('big-model');
  });

  it('calls Cloudflare Workers AI and accepts object responses', async () => {
    process.env.AI_IMPORT_PROVIDER = 'cloudflare';
    process.env.CF_ACCOUNT_ID = 'acc';
    process.env.CF_API_TOKEN = 'tok';

    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, result: { response: { aiScore: 55 } } }),
    } as Response);

    const client = createAtsLlmClient();
    expect(client.provider).toBe('cloudflare');
    await expect(client.completeJson({ system: 's', user: 'u' })).resolves.toEqual({ aiScore: 55 });
  });

  it('surfaces HTTP failures', async () => {
    process.env.AI_IMPORT_PROVIDER = 'openai-compatible';
    process.env.AI_IMPORT_BASE_URL = 'https://api.example.com/v1';
    process.env.AI_IMPORT_MODEL = 'm';
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => 'rate limited',
    } as Response);
    await expect(createAtsLlmClient().completeJson({ system: 's', user: 'u' })).rejects.toThrow(
      /HTTP 429/
    );
  });
});
