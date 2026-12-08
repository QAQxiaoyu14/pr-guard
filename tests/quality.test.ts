import { describe, expect, it } from 'vitest';
import { checkQuality, scoreAiSlop } from '../src/analyze/quality.js';
import { diffOf, filePatch, makeConfig, makePr } from './helpers.js';
import { DEFAULT_CONFIG } from '../src/config.js';

const ids = (findings: { id: string }[]): string[] => findings.map((finding) => finding.id);

describe('checkQuality', () => {
  it('flags an empty description', () => {
    const report = checkQuality(
      diffOf(filePatch('src/a.ts', ['const a = 1;'])),
      makePr({ body: '' }),
      DEFAULT_CONFIG,
    );
    expect(ids(report.findings)).toContain('quality/empty-description');
  });

  it('ignores a body that only contains the issue template', () => {
    const body = '<!-- thank you for contributing -->\n\n### What\n\n_No response_\n';
    const report = checkQuality(
      diffOf(filePatch('src/a.ts', ['const a = 1;'])),
      makePr({ body }),
      DEFAULT_CONFIG,
    );
    expect(ids(report.findings)).toContain('quality/empty-description');
  });

  it('does not flag a real description', () => {
    const report = checkQuality(
      diffOf(filePatch('src/a.ts', ['const a = 1;'])),
      makePr({ body: 'Adds a retry helper and documents it. Closes #7.' }),
      DEFAULT_CONFIG,
    );
    expect(ids(report.findings)).not.toContain('quality/empty-description');
    expect(ids(report.findings)).not.toContain('quality/no-linked-issue');
  });

  it('flags a large change without tests', () => {
    const lines = Array.from({ length: 120 }, (_, index) => `export const v${index} = ${index};`);
    const report = checkQuality(
      diffOf(filePatch('src/big.ts', lines)),
      makePr({ body: 'Rewrite the config loader. Closes #3.' }),
      DEFAULT_CONFIG,
    );
    expect(ids(report.findings)).toContain('quality/no-tests');
  });

  it('does not flag a large change that ships tests', () => {
    const lines = Array.from({ length: 120 }, (_, index) => `export const v${index} = ${index};`);
    const patch = `${filePatch('src/big.ts', lines)}\n${filePatch('tests/big.test.ts', ['  expect(true).toBe(true);']).replace('src/big.ts', 'tests/big.test.ts')}`;
    const report = checkQuality(
      diffOf(patch),
      makePr({ body: 'Rewrite the config loader with coverage. Closes #3.' }),
      DEFAULT_CONFIG,
    );
    expect(ids(report.findings)).not.toContain('quality/no-tests');
  });

  it('flags unrelated areas', () => {
    const patch = [
      filePatch('src/api/a.ts', ['export const a = 1;']),
      filePatch('src/cli/b.ts', ['export const b = 1;']),
      filePatch('src/db/c.ts', ['export const c = 1;']),
      filePatch('scripts/d.ts', ['export const d = 1;']),
      filePatch('infra/e.ts', ['export const e = 1;']),
    ].join('\n');
    const report = checkQuality(diffOf(patch), makePr({ body: 'Mixed changes. Closes #5.' }), DEFAULT_CONFIG);
    expect(ids(report.findings)).toContain('quality/unrelated-files');
  });

  it('flags scratch files', () => {
    const report = checkQuality(
      diffOf(filePatch('scratch/debug.log', ['debug output'])),
      makePr({ body: 'temp file' }),
      DEFAULT_CONFIG,
    );
    expect(ids(report.findings)).toContain('quality/scratch-files');
  });

  it('flags removed tests', () => {
    const patch = `diff --git a/tests/a.test.ts b/tests/a.test.ts
deleted file mode 100644
index 1111111..0000000
--- a/tests/a.test.ts
+++ /dev/null
@@ -1,3 +0,0 @@
-test('a', () => {});
-test('b', () => {});
-test('c', () => {});
`;
    const report = checkQuality(diffOf(patch), makePr({ body: 'Cleanup. Closes #1.' }), DEFAULT_CONFIG);
    expect(ids(report.findings)).toContain('quality/tests-removed');
  });

  it('flags whitespace-only changes', () => {
    const report = checkQuality(
      diffOf(filePatch('src/a.ts', ['   ', '  '])),
      makePr({ body: 'Reformat. Closes #2.' }),
      DEFAULT_CONFIG,
    );
    expect(ids(report.findings)).toContain('quality/whitespace-only');
  });
});

describe('scoreAiSlop', () => {
  const slopBody = [
    'This PR provides a comprehensive and robust solution that leverages best practices.',
    'It streamlines the codebase with a seamless, cutting-edge, holistic approach.',
    'I have meticulously utilized a myriad of improvements to facilitate better DX.',
    '- ✅ Improved everything',
    '- ✅ Enhanced performance',
    '- ✅ Added tests',
    '- ✅ Fixed bugs',
    '- ✅ Updated docs',
    '- ✅ Better errors',
    '- ✅ Cleaner code',
    '- ✅ More robust',
    '- ✅ Seamless UX',
    '- ✅ Faster builds',
    'As an AI language model, I am confident this is a testament to excellence.',
  ].join('\n');

  it('scores a buzzword-heavy AI-looking description high', () => {
    const diff = diffOf(filePatch('src/x.ts', ['const a = 1;']));
    const score = scoreAiSlop(diff, makePr({ title: 'Improve the code', body: slopBody }));
    expect(score.score).toBeGreaterThanOrEqual(60);
    expect(score.signals.length).toBeGreaterThan(2);
  });

  it('keeps a normal description low', () => {
    const diff = diffOf(filePatch('src/http.ts', ['  return retry(get, 3);']));
    const score = scoreAiSlop(
      diff,
      makePr({
        title: 'Retry GET requests three times',
        body: 'Retries idempotent GETs on 5xx. Closes #12. Tests in tests/http.test.ts.',
      }),
    );
    expect(score.score).toBeLessThan(30);
  });

  it('notices claims of tests that are not there', () => {
    const diff = diffOf(filePatch('src/http.ts', ['  return 1;']));
    const score = scoreAiSlop(
      diff,
      makePr({ title: 'Update HTTP', body: 'Added tests and updated the docs for the retry path.' }),
    );
    expect(score.signals.join(' ')).toContain('claims tests');
  });

  it('is capped at 100', () => {
    const diff = diffOf(filePatch('src/http.ts', ['  return 1;']));
    const score = scoreAiSlop(diff, makePr({ title: 'Improve the docs', body: slopBody.repeat(3) }));
    expect(score.score).toBeLessThanOrEqual(100);
  });

  it('adds an ai-slop finding above the threshold', () => {
    const config = makeConfig({ quality: { aiSlopThreshold: 40 } });
    const report = checkQuality(
      diffOf(filePatch('src/x.ts', ['const a = 1;'])),
      makePr({ title: 'Improve the code', body: slopBody }),
      config,
    );
    expect(ids(report.findings)).toContain('quality/ai-slop');
  });
});
