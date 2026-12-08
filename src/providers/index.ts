import type { ModelConfig, ProviderName } from '../types.js';
import { HttpError, request } from '../utils/http.js';
import { truncate } from '../utils/text.js';

/** OpenAI-compatible transport shared by every provider pr-guard supports. */

export interface ChatMessage {
  role: 'system' | 'user';
  content: string;
}

export interface ProviderDefaults {
  baseUrl: string;
  model: string;
  /** Environment variable that holds the key, when one is required. */
  apiKeyEnv?: string;
  requiresKey: boolean;
  docs: string;
}

export const PROVIDERS: Record<Exclude<ProviderName, 'rules'>, ProviderDefaults> = {
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKeyEnv: 'OPENAI_API_KEY',
    requiresKey: true,
    docs: 'https://platform.openai.com/api-keys',
  },
  deepseek: {
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    requiresKey: true,
    docs: 'https://platform.deepseek.com/api_keys',
  },
  grok: {
    baseUrl: 'https://api.x.ai/v1',
    model: 'grok-3-mini',
    apiKeyEnv: 'GROK_API_KEY',
    requiresKey: true,
    docs: 'https://console.x.ai',
  },
  ollama: {
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5-coder:7b',
    requiresKey: false,
    docs: 'https://ollama.com',
  },
};

export function isProviderName(value: string): value is ProviderName {
  return value === 'rules' || value in PROVIDERS;
}

/** Picks a provider from the environment, preferring an explicitly configured one. */
export function detectProvider(env: NodeJS.ProcessEnv): ProviderName {
  const explicit = env['PR_GUARD_PROVIDER']?.trim().toLowerCase();
  if (explicit !== undefined && explicit !== '' && isProviderName(explicit)) return explicit;

  if (env['OPENAI_API_KEY']?.trim()) return 'openai';
  if (env['DEEPSEEK_API_KEY']?.trim()) return 'deepseek';
  if (env['GROK_API_KEY']?.trim() || env['XAI_API_KEY']?.trim()) return 'grok';
  return 'rules';
}

export interface ModelOverrides {
  provider?: ProviderName;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
}

/** Builds a complete model config: defaults ← environment ← explicit overrides. */
export function resolveModelConfig(env: NodeJS.ProcessEnv, overrides: ModelOverrides = {}): ModelConfig {
  const provider = overrides.provider ?? detectProvider(env);
  const defaults = provider === 'rules' ? undefined : PROVIDERS[provider];
  const apiKey =
    overrides.apiKey ??
    (defaults?.apiKeyEnv !== undefined ? env[defaults.apiKeyEnv]?.trim() : undefined) ??
    env['XAI_API_KEY']?.trim();

  return {
    provider,
    model: overrides.model ?? defaults?.model ?? '',
    ...(overrides.baseUrl !== undefined ? { baseUrl: overrides.baseUrl } : defaults ? { baseUrl: defaults.baseUrl } : {}),
    ...(apiKey !== undefined && apiKey !== '' ? { apiKey } : {}),
    maxDiffChars: 24_000,
    temperature: 0.1,
    timeoutMs: 60_000,
    maxOutputTokens: 700,
  };
}

export interface CompletionOptions {
  config: ModelConfig;
  messages: ChatMessage[];
  fetchImpl?: typeof fetch;
}

interface ChatCompletionResponse {
  choices?: { message?: { content?: string } }[];
  error?: { message?: string };
}

export async function chatCompletion(options: CompletionOptions): Promise<string> {
  const { config, messages, fetchImpl = fetch } = options;
  if (config.provider === 'rules') throw new Error('no model provider configured');
  const defaults = PROVIDERS[config.provider];
  const baseUrl = (config.baseUrl ?? defaults.baseUrl).replace(/\/+$/, '');

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
  };
  if (config.apiKey !== undefined && config.apiKey !== '') {
    headers.authorization = `Bearer ${config.apiKey}`;
  }

  const body = JSON.stringify({
    model: config.model,
    messages,
    temperature: config.temperature,
    max_tokens: config.maxOutputTokens,
    stream: false,
  });

  let response;
  try {
    response = await request(fetchImpl, `${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body,
      timeoutMs: config.timeoutMs,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot reach ${config.provider} at ${baseUrl}: ${message}`);
  }

  if (!response.ok) {
    const snippet = truncate(response.text.replace(/\s+/g, ' ').trim(), 200);
    if (response.status === 401 || response.status === 403) {
      throw new HttpError(`authentication failed (${response.status}) — check your API key`, response.status, baseUrl);
    }
    if (response.status === 404) {
      throw new HttpError(
        `model "${config.model}" or endpoint ${baseUrl} not found — check --model / --base-url (${snippet})`,
        404,
        baseUrl,
      );
    }
    throw new HttpError(`${config.provider} returned ${response.status}: ${snippet}`, response.status, baseUrl);
  }

  let parsed: ChatCompletionResponse;
  try {
    parsed = JSON.parse(response.text) as ChatCompletionResponse;
  } catch {
    throw new Error(`${config.provider} returned non-JSON response`);
  }

  const content = parsed.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.trim() === '') {
    const reason = parsed.error?.message ?? 'empty completion';
    throw new Error(`${config.provider} returned no text (${truncate(reason, 120)})`);
  }
  return content;
}
