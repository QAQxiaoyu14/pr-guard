import { readFile } from 'node:fs/promises';
import { parse as parseYaml } from 'yaml';
import type { DeepPartial, PrGuardConfig, ProviderName } from './types.js';
import { fileExists } from './utils/fs.js';
import { isProviderName, PROVIDERS } from './providers/index.js';

export const DEFAULT_CONFIG: PrGuardConfig = {
  model: {
    provider: 'rules',
    model: '',
    maxDiffChars: 24_000,
    temperature: 0.1,
    timeoutMs: 60_000,
    maxOutputTokens: 700,
  },
  sizing: { xs: 10, s: 50, m: 250, l: 1000 },
  labels: { category: true, size: true, sizePrefix: 'size', map: {} },
  comment: { enabled: true, marker: '<!-- pr-guard:report -->', footer: true },
  quality: {
    emptyBodyChars: 20,
    largeFileLines: 800,
    requireTestsAbove: 100,
    maxAreas: 3,
    aiSlopThreshold: 60,
  },
  security: {
    secrets: true,
    largeFiles: true,
    maxFileBytes: 1_000_000,
    binaryFiles: true,
    deadLinks: true,
    maxLinks: 12,
    linkTimeoutMs: 5000,
  },
  exclude: [
    '**/node_modules/**',
    '**/dist/**',
    '**/build/**',
    '**/coverage/**',
    '**/*.min.js',
    '**/*.min.css',
    '**/*.snap',
    '**/package-lock.json',
    '**/pnpm-lock.yaml',
    '**/yarn.lock',
  ],
  failOn: 'none',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const TOP_LEVEL_KEYS = [
  'model', 'sizing', 'labels', 'comment', 'quality', 'security', 'exclude', 'failOn',
] as const;

const SECTION_KEYS: Record<string, readonly string[]> = {
  model: ['provider', 'model', 'baseUrl', 'apiKey', 'maxDiffChars', 'temperature', 'timeoutMs', 'maxOutputTokens'],
  sizing: ['xs', 's', 'm', 'l'],
  labels: ['category', 'size', 'sizePrefix', 'map'],
  comment: ['enabled', 'marker', 'footer'],
  quality: ['emptyBodyChars', 'largeFileLines', 'requireTestsAbove', 'maxAreas', 'aiSlopThreshold'],
  security: ['secrets', 'largeFiles', 'maxFileBytes', 'binaryFiles', 'deadLinks', 'maxLinks', 'linkTimeoutMs'],
};

function mergeNode(base: unknown, patch: unknown, path: string, section: string): unknown {
  if (patch === undefined) return base;
  if (isPlainObject(base) && isPlainObject(patch)) {
    // `labels.map` is free-form: its keys are label names, not config keys.
    const allowed = section === 'labels' && path !== 'labels' ? null : (SECTION_KEYS[section] ?? []);
    const result: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(patch)) {
      if (allowed !== null && !allowed.includes(key)) {
        throw new Error(`unknown configuration key "${path}.${key}"`);
      }
      result[key] = mergeNode(base[key], value, `${path}.${key}`, section);
    }
    return result;
  }
  if (Array.isArray(base)) {
    if (!Array.isArray(patch)) throw new Error(`"${path}" must be a list`);
    return patch.map((item) => String(item));
  }
  if (base === undefined) return patch;
  if (typeof base !== typeof patch) {
    throw new Error(`"${path}" must be a ${typeof base}, received ${typeof patch}`);
  }
  return patch;
}

/** Deep-merges a user config over the defaults, rejecting unknown or ill-typed keys. */
export function mergeConfig(base: PrGuardConfig, patch: DeepPartial<PrGuardConfig> | unknown): PrGuardConfig {
  if (patch === undefined || patch === null) return base;
  if (!isPlainObject(patch)) throw new Error('configuration must be a mapping');
  for (const key of Object.keys(patch)) {
    if (!(TOP_LEVEL_KEYS as readonly string[]).includes(key)) {
      throw new Error(`unknown configuration section "${key}"`);
    }
  }
  const result: Record<string, unknown> = { ...base };
  for (const [section, value] of Object.entries(patch)) {
    result[section] = mergeNode((base as unknown as Record<string, unknown>)[section], value, section, section);
  }
  return result as unknown as PrGuardConfig;
}

export function validateConfig(config: PrGuardConfig): string[] {
  const errors: string[] = [];
  const { sizing, quality, security, labels, model, failOn } = config;

  if (!['none', 'warn', 'error'].includes(failOn)) {
    errors.push(`fail-on must be one of none|warn|error, received "${failOn}"`);
  }
  if (!isProviderName(model.provider)) {
    errors.push(`model.provider must be one of rules|${Object.keys(PROVIDERS).join('|')}, received "${model.provider}"`);
  }
  if (model.provider !== 'rules' && model.model.trim() === '') {
    errors.push('model.model is required when a provider is set');
  }
  if (!(sizing.xs < sizing.s && sizing.s < sizing.m && sizing.m < sizing.l)) {
    errors.push('sizing thresholds must be strictly increasing (xs < s < m < l)');
  }
  if (quality.aiSlopThreshold < 0 || quality.aiSlopThreshold > 100) {
    errors.push('quality.ai-slop-threshold must be between 0 and 100');
  }
  if (quality.maxAreas < 1) errors.push('quality.max-areas must be at least 1');
  if (security.maxFileBytes <= 0) errors.push('security.max-file-bytes must be positive');
  if (security.maxLinks < 0) errors.push('security.max-links cannot be negative');
  if (labels.sizePrefix.endsWith(':')) errors.push('labels.size-prefix must not end with ":"');
  return errors;
}

const CONFIG_FILENAMES = ['.pr-guard.yml', '.pr-guard.yaml', 'pr-guard.yml', 'pr-guard.yaml'];

/** Looks for a config file in `cwd`, in the documented order. */
export function findConfigFile(cwd: string): string | null {
  for (const name of CONFIG_FILENAMES) {
    const candidate = `${cwd}/${name}`;
    if (fileExists(candidate)) return candidate;
  }
  return null;
}

export async function loadConfigFile(path: string): Promise<DeepPartial<PrGuardConfig>> {
  const raw = await readFile(path, 'utf8');
  let parsed: unknown;
  try {
    parsed = parseYaml(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot parse ${path}: ${message}`);
  }
  if (parsed === null || parsed === undefined) return {};
  if (!isPlainObject(parsed)) throw new Error(`${path} must contain a mapping at the top level`);
  return parsed as DeepPartial<PrGuardConfig>;
}

export interface ResolveConfigOptions {
  /** Explicit path to a config file; disables auto-discovery. */
  path?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Values coming from action inputs or CLI flags, applied last. */
  overrides?: DeepPartial<PrGuardConfig>;
  /** Model selection from inputs/flags, applied before `overrides`. */
  model?: { provider?: ProviderName; model?: string; baseUrl?: string; apiKey?: string };
}

export async function resolveConfig(options: ResolveConfigOptions = {}): Promise<PrGuardConfig> {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  let config = DEFAULT_CONFIG;

  const explicitPath = options.path;
  const discovered = explicitPath ?? findConfigFile(cwd);
  if (discovered !== null) {
    const fileConfig = await loadConfigFile(discovered);
    config = mergeConfig(config, fileConfig);
  }

  const providerFromEnv = env['PR_GUARD_PROVIDER']?.trim();
  if (providerFromEnv !== undefined && providerFromEnv !== '' && isProviderName(providerFromEnv)) {
    config = mergeConfig(config, { model: { provider: providerFromEnv } });
  }

  if (options.model !== undefined) {
    const patch: DeepPartial<PrGuardConfig>['model'] = {};
    if (options.model.provider !== undefined) patch.provider = options.model.provider;
    if (options.model.model !== undefined) patch.model = options.model.model;
    if (options.model.baseUrl !== undefined) patch.baseUrl = options.model.baseUrl;
    if (options.model.apiKey !== undefined) patch.apiKey = options.model.apiKey;
    config = mergeConfig(config, { model: patch });
  }

  if (options.overrides !== undefined) {
    config = mergeConfig(config, options.overrides);
  }

  config = fillProviderDefaults(config);

  const errors = validateConfig(config);
  if (errors.length > 0) throw new Error(`invalid configuration:\n  - ${errors.join('\n  - ')}`);
  return config;
}

/**
 * A provider without an explicit model uses that provider's documented default,
 * so `provider: ollama` alone is a valid configuration.
 */
export function fillProviderDefaults(config: PrGuardConfig): PrGuardConfig {
  if (config.model.provider === 'rules') return config;
  const defaults = PROVIDERS[config.model.provider];
  const model = config.model.model.trim() === '' ? defaults.model : config.model.model;
  const baseUrl = config.model.baseUrl ?? defaults.baseUrl;
  return { ...config, model: { ...config.model, model, baseUrl } };
}

/** Fills in the API key from the environment when the provider needs one. */
export function withApiKeyFromEnv(config: PrGuardConfig, env: NodeJS.ProcessEnv): PrGuardConfig {
  if (config.model.provider === 'rules') return config;
  if (config.model.apiKey !== undefined && config.model.apiKey !== '') return config;
  const defaults = PROVIDERS[config.model.provider];
  const key =
    (defaults.apiKeyEnv !== undefined ? env[defaults.apiKeyEnv]?.trim() : undefined) ??
    (config.model.provider === 'grok' ? env['XAI_API_KEY']?.trim() : undefined);
  if (key === undefined || key === '') return config;
  return { ...config, model: { ...config.model, apiKey: key } };
}
