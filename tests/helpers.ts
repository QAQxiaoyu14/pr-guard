import { expect } from 'vitest';
import { parseUnifiedDiff } from '../src/diff.js';
import { DEFAULT_CONFIG, mergeConfig } from '../src/config.js';
import type { DeepPartial, ParsedDiff, PrGuardConfig, PullRequestInput } from '../src/types.js';

export function makePr(overrides: Partial<PullRequestInput> = {}): PullRequestInput {
  return {
    owner: 'acme',
    repo: 'widget',
    number: 42,
    title: 'Fix retry loop in HTTP client',
    body: 'Closes #12. The client gave up after the first 500.',
    author: 'octocat',
    headSha: 'abc123',
    url: 'https://github.com/acme/widget/pull/42',
    ...overrides,
  };
}

export function makeConfig(overrides: DeepPartial<PrGuardConfig> = {}): PrGuardConfig {
  return mergeConfig(DEFAULT_CONFIG, overrides);
}

export function diffOf(patch: string): ParsedDiff {
  return parseUnifiedDiff(patch);
}

/** Builds a single-file patch with `body` as the added lines. */
export function filePatch(path: string, body: string[], context = 'export const x = 1;'): string {
  return [
    `diff --git a/${path} b/${path}`,
    'index 1111111..2222222 100644',
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,1 +1,${body.length + 1} @@`,
    ` ${context}`,
    ...body.map((line) => `+${line}`),
  ].join('\n');
}

export function expectArray(value: unknown): unknown[] {
  expect(Array.isArray(value)).toBe(true);
  return value as unknown[];
}
