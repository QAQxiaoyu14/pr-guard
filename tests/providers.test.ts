import { describe, expect, it, vi } from 'vitest';
import { chatCompletion, detectProvider, resolveModelConfig } from '../src/providers/index.js';
import { buildUserPrompt, extractJson, parseReview, reviewWithModel } from '../src/providers/review.js';
import { DEFAULT_CONFIG, mergeConfig } from '../src/config.js';
import { diffOf, filePatch, makePr } from './helpers.js';

function completion(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function modelConfig(overrides: { provider?: 'openai' | 'ollama'; model?: string; apiKey?: string } = {}) {
  return mergeConfig(DEFAULT_CONFIG, {
    model: {
      provider: overrides.provider ?? 'openai',
      model: overrides.model ?? 'gpt-4o-mini',
      ...(overrides.apiKey !== undefined ? { apiKey: overrides.apiKey } : {}),
    },
  }).model;
}

describe('detectProvider', () => {
  it('defaults to rules without any key', () => {
    expect(detectProvider({})).toBe('rules');
  });

  it('picks the provider from the first available key', () => {
    expect(detectProvider({ OPENAI_API_KEY: 'sk-x' })).toBe('openai');
    expect(detectProvider({ DEEPSEEK_API_KEY: 'ds' })).toBe('deepseek');
    expect(detectProvider({ XAI_API_KEY: 'xai' })).toBe('grok');
  });

  it('honours an explicit provider', () => {
    expect(detectProvider({ PR_GUARD_PROVIDER: 'ollama', OPENAI_API_KEY: 'sk-x' })).toBe('ollama');
  });
});

describe('resolveModelConfig', () => {
  it('fills in defaults per provider', () => {
    const config = resolveModelConfig({}, { provider: 'deepseek' });
    expect(config.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(config.model).toBe('deepseek-chat');
  });

  it('keeps ollama keyless', () => {
    const config = resolveModelConfig({}, { provider: 'ollama' });
    expect(config.model).toBe('qwen2.5-coder:7b');
    expect(config.apiKey).toBeUndefined();
    expect(config.baseUrl).toBe('http://localhost:11434/v1');
  });
});

describe('chatCompletion', () => {
  it('posts an OpenAI-compatible request', async () => {
    const fetchImpl = vi.fn(async () => completion('hello'));
    const text = await chatCompletion({
      config: modelConfig({ apiKey: 'sk-test' }),
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(text).toBe('hello');

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer sk-test');
    const body = JSON.parse(String(init.body)) as { model: string; messages: unknown[]; stream: boolean };
    expect(body.model).toBe('gpt-4o-mini');
    expect(body.messages).toHaveLength(1);
    expect(body.stream).toBe(false);
  });

  it('omits the authorization header for keyless providers', async () => {
    const fetchImpl = vi.fn(async () => completion('local'));
    await chatCompletion({
      config: modelConfig({ provider: 'ollama', model: 'llama3.1' }),
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://localhost:11434/v1/chat/completions');
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it('explains authentication failures', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"error":{"message":"bad key"}}', { status: 401 }));
    await expect(
      chatCompletion({
        config: modelConfig({ apiKey: 'sk-wrong' }),
        messages: [{ role: 'user', content: 'hi' }],
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/authentication failed/);
  });

  it('reports an empty completion', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [] }), { status: 200 }));
    await expect(
      chatCompletion({
        config: modelConfig({ apiKey: 'sk-test' }),
        messages: [{ role: 'user', content: 'hi' }],
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/no text/);
  });
});

describe('parseReview', () => {
  it('accepts fenced JSON', () => {
    const review = parseReview('```json\n{"summary":"Adds retries.","review_focus":["src/http.ts"],"risks":[],"category":"feature","confidence":0.7}\n```');
    expect(review.summary).toBe('Adds retries.');
    expect(review.reviewFocus).toEqual(['src/http.ts']);
    expect(review.category).toBe('feature');
    expect(review.confidence).toBe(0.7);
  });

  it('tolerates trailing commas', () => {
    expect(extractJson('{"summary":"x",}')).toEqual({ summary: 'x' });
  });

  it('requires a summary', () => {
    expect(() => parseReview('{"review_focus":["a"]}')).toThrow(/summary/);
  });

  it('rejects a reply with no JSON', () => {
    expect(() => parseReview('I cannot help with that.')).toThrow(/no JSON/);
  });

  it('drops unknown categories', () => {
    const review = parseReview('{"summary":"x","category":"spam"}');
    expect(review.category).toBeUndefined();
  });
});

describe('buildUserPrompt', () => {
  it('lists files and truncates a large diff', () => {
    const lines = Array.from({ length: 200 }, (_, index) => `const v${index} = ${index};`);
    const diff = diffOf(filePatch('src/big.ts', lines));
    const prompt = buildUserPrompt(makePr(), diff, 500);
    expect(prompt).toContain('Files changed (1, +200/-0)');
    expect(prompt).toContain('truncated');
    expect(prompt.length).toBeLessThan(1600);
  });

  it('marks an empty description', () => {
    const prompt = buildUserPrompt(makePr({ body: '' }), diffOf(filePatch('a.ts', ['x'])), 1000);
    expect(prompt).toContain('(empty)');
  });
});

describe('reviewWithModel', () => {
  it('returns rules mode without calling the network', async () => {
    const fetchImpl = vi.fn();
    const outcome = await reviewWithModel({
      pullRequest: makePr(),
      diff: diffOf(filePatch('src/a.ts', ['const a = 1;'])),
      config: DEFAULT_CONFIG.model,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(outcome.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('parses a successful answer', async () => {
    const fetchImpl = vi.fn(async () =>
      completion('{"summary":"Adds retry logic.","review_focus":["src/http.ts"],"risks":["double requests"],"category":"bug","confidence":0.9}'),
    );
    const outcome = await reviewWithModel({
      pullRequest: makePr(),
      diff: diffOf(filePatch('src/http.ts', ['  return retry();'])),
      config: modelConfig({ apiKey: 'sk-test' }),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.engine).toBe('openai:gpt-4o-mini');
    expect(outcome.review?.risks).toEqual(['double requests']);
  });

  it('never throws on a malformed answer', async () => {
    const fetchImpl = vi.fn(async () => completion('sorry, no json here'));
    const outcome = await reviewWithModel({
      pullRequest: makePr(),
      diff: diffOf(filePatch('src/http.ts', ['  return retry();'])),
      config: modelConfig({ apiKey: 'sk-test' }),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toMatch(/no JSON/);
  });

  it('refuses to call a provider that needs a key when none is set', async () => {
    const fetchImpl = vi.fn();
    const outcome = await reviewWithModel({
      pullRequest: makePr(),
      diff: diffOf(filePatch('src/a.ts', ['x'])),
      config: modelConfig({ apiKey: undefined }),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain('OPENAI_API_KEY');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
