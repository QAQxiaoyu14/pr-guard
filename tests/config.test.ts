import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  findConfigFile,
  loadConfigFile,
  mergeConfig,
  resolveConfig,
  validateConfig,
  withApiKeyFromEnv,
} from '../src/config.js';
import { VERSION } from '../src/version.js';

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'pr-guard-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('DEFAULT_CONFIG', () => {
  it('is valid and rules-only by default', () => {
    expect(validateConfig(DEFAULT_CONFIG)).toEqual([]);
    expect(DEFAULT_CONFIG.model.provider).toBe('rules');
    expect(DEFAULT_CONFIG.failOn).toBe('none');
  });

  it('matches the version in package.json', async () => {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(pkg.version).toBe(VERSION);
  });
});

describe('mergeConfig', () => {
  it('deep-merges nested sections', () => {
    const merged = mergeConfig(DEFAULT_CONFIG, { sizing: { m: 300 }, quality: { maxAreas: 5 } });
    expect(merged.sizing.m).toBe(300);
    expect(merged.sizing.xs).toBe(DEFAULT_CONFIG.sizing.xs);
    expect(merged.quality.maxAreas).toBe(5);
    expect(merged.quality.aiSlopThreshold).toBe(DEFAULT_CONFIG.quality.aiSlopThreshold);
  });

  it('replaces lists instead of concatenating', () => {
    const merged = mergeConfig(DEFAULT_CONFIG, { exclude: ['vendor/**'] });
    expect(merged.exclude).toEqual(['vendor/**']);
  });

  it('rejects unknown sections and keys', () => {
    expect(() => mergeConfig(DEFAULT_CONFIG, { nope: {} } as never)).toThrow(/unknown configuration section/);
    expect(() => mergeConfig(DEFAULT_CONFIG, { sizing: { xl: 10 } } as never)).toThrow(/unknown configuration key/);
  });

  it('rejects wrong types', () => {
    expect(() => mergeConfig(DEFAULT_CONFIG, { quality: { maxAreas: '3' } } as never)).toThrow(/must be a number/);
  });

  it('allows free-form label maps', () => {
    const merged = mergeConfig(DEFAULT_CONFIG, { labels: { map: { bug: ['needs-repro'] } } });
    expect(merged.labels.map.bug).toEqual(['needs-repro']);
  });
});

describe('validateConfig', () => {
  it('catches non-increasing size thresholds', () => {
    const broken = mergeConfig(DEFAULT_CONFIG, { sizing: { xs: 100, s: 50 } });
    expect(validateConfig(broken).join(' ')).toContain('strictly increasing');
  });

  it('catches an unknown fail-on level', () => {
    const broken = mergeConfig(DEFAULT_CONFIG, { failOn: 'always' } as never);
    expect(validateConfig(broken).join(' ')).toContain('fail-on');
  });

  it('requires a model when a provider is set', () => {
    const broken = mergeConfig(DEFAULT_CONFIG, { model: { provider: 'openai', model: '' } });
    expect(validateConfig(broken).join(' ')).toContain('model.model is required');
  });
});

describe('config files', () => {
  it('finds .pr-guard.yml in the working directory', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, '.pr-guard.yml'), 'failOn: error\n');
    expect(findConfigFile(dir)).toBe(join(dir, '.pr-guard.yml'));
    expect(findConfigFile(tmpdir())).toBeNull();
  });

  it('loads YAML and merges it over the defaults', async () => {
    const dir = await tempDir();
    const path = join(dir, 'conf.yml');
    await writeFile(
      path,
      ['model:', '  provider: deepseek', '  model: deepseek-chat', 'labels:', '  sizePrefix: diff', 'exclude:', '  - "**/*.lock"'].join('\n'),
    );
    const config = await resolveConfig({ path, cwd: dir, env: {} });
    expect(config.model.provider).toBe('deepseek');
    expect(config.labels.sizePrefix).toBe('diff');
    expect(config.exclude).toEqual(['**/*.lock']);
    expect(config.quality.emptyBodyChars).toBe(DEFAULT_CONFIG.quality.emptyBodyChars);
  });

  it('reports the file name when the YAML is broken', async () => {
    const dir = await tempDir();
    const path = join(dir, 'bad.yml');
    await writeFile(path, 'model: [oops\n');
    await expect(loadConfigFile(path)).rejects.toThrow(/cannot parse/);
  });

  it('rejects a config path that does not exist', async () => {
    await expect(resolveConfig({ path: '/nonexistent/pr-guard.yml', env: {} })).rejects.toThrow();
  });

  it('applies the environment provider over the file', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, '.pr-guard.yml'), 'model:\n  provider: rules\n  model: ""\n');
    const config = await resolveConfig({ cwd: dir, env: { PR_GUARD_PROVIDER: 'ollama' } });
    expect(config.model.provider).toBe('ollama');
  });
});

describe('withApiKeyFromEnv', () => {
  it('picks the key for the configured provider', () => {
    const config = mergeConfig(DEFAULT_CONFIG, { model: { provider: 'openai', model: 'gpt-4o-mini' } });
    const withKey = withApiKeyFromEnv(config, { OPENAI_API_KEY: 'sk-test' });
    expect(withKey.model.apiKey).toBe('sk-test');
  });

  it('supports XAI_API_KEY for grok', () => {
    const config = mergeConfig(DEFAULT_CONFIG, { model: { provider: 'grok', model: 'grok-3-mini' } });
    expect(withApiKeyFromEnv(config, { XAI_API_KEY: 'xai-test' }).model.apiKey).toBe('xai-test');
  });

  it('does not add a key in rules mode', () => {
    expect(withApiKeyFromEnv(DEFAULT_CONFIG, { OPENAI_API_KEY: 'sk-test' }).model.apiKey).toBeUndefined();
  });
});
