import { describe, expect, it } from 'vitest';
import { classify, sizeFor } from '../src/analyze/classify.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { diffOf, filePatch, makeConfig, makePr } from './helpers.js';

const readmePatch = `diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1,2 +1,3 @@
 # widget
+Install with npm i widget.
`;

const workflowPatch = `diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml
--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
@@ -1,2 +1,3 @@
 name: ci
+on: push
`;

describe('sizeFor', () => {
  it('maps changed lines to the documented buckets', () => {
    const config = DEFAULT_CONFIG;
    expect(sizeFor(0, config)).toBe('XS');
    expect(sizeFor(10, config)).toBe('XS');
    expect(sizeFor(11, config)).toBe('S');
    expect(sizeFor(50, config)).toBe('S');
    expect(sizeFor(51, config)).toBe('M');
    expect(sizeFor(250, config)).toBe('M');
    expect(sizeFor(251, config)).toBe('L');
    expect(sizeFor(1000, config)).toBe('L');
    expect(sizeFor(1001, config)).toBe('XL');
  });

  it('honours custom thresholds', () => {
    const config = makeConfig({ sizing: { xs: 1, s: 2, m: 3, l: 4 } });
    expect(sizeFor(2, config)).toBe('S');
    expect(sizeFor(9, config)).toBe('XL');
  });
});

describe('classify', () => {
  it('labels a docs-only change as docs', () => {
    const result = classify(diffOf(readmePatch), makePr({ title: 'Fix typo in README' }), DEFAULT_CONFIG);
    expect(result.category).toBe('docs');
    expect(result.strongSignal).toBe(true);
  });

  it('labels a tooling-only change as chore', () => {
    const result = classify(diffOf(workflowPatch), makePr({ title: 'Update CI' }), DEFAULT_CONFIG);
    expect(result.category).toBe('chore');
  });

  it('prefers the code category when docs and code are both touched', () => {
    const patch = `${filePatch('src/cache.ts', ['export const ttl = 60;'])}${readmePatch.replace(/^diff --git.*$/m, 'diff --git a/README.md b/README.md')}`;
    const result = classify(diffOf(patch), makePr({ title: 'Add cache ttl' }), DEFAULT_CONFIG);
    expect(result.category).toBe('feature');
  });

  it('detects bug fixes from the title', () => {
    const result = classify(
      diffOf(filePatch('src/http.ts', ['  return retry(url);'])),
      makePr({ title: 'Fix crash when the server returns 502' }),
      DEFAULT_CONFIG,
    );
    expect(result.category).toBe('bug');
    expect(result.reasons.join(' ')).toContain('defect');
  });

  it('detects bug reports from the body even with a vague title', () => {
    const result = classify(
      diffOf(filePatch('src/http.ts', ['  return retry(url);'])),
      makePr({ title: 'Handle 502 responses', body: 'Fixes #99. Steps to reproduce: send a 502.' }),
      DEFAULT_CONFIG,
    );
    expect(result.category).toBe('bug');
  });

  it('treats refactors as chore', () => {
    const result = classify(
      diffOf(filePatch('src/util.ts', ['export const noop = () => {};'])),
      makePr({ title: 'Refactor helpers for readability' }),
      DEFAULT_CONFIG,
    );
    expect(result.category).toBe('chore');
  });

  it('flags low-confidence defaults', () => {
    const result = classify(
      diffOf(filePatch('src/util.ts', ['export const noop = () => {};'])),
      makePr({ title: 'Stuff' }),
      DEFAULT_CONFIG,
    );
    expect(result.category).toBe('feature');
    expect(result.strongSignal).toBe(false);
    expect(result.reasons.at(-1)).toContain('defaulted');
  });

  it('classifies a test-only PR as chore', () => {
    const result = classify(
      diffOf(filePatch('tests/util.test.ts', ['  expect(1).toBe(1);'])),
      makePr({ title: 'Add coverage' }),
      DEFAULT_CONFIG,
    );
    expect(result.category).toBe('chore');
  });
});
