import { describe, expect, it, vi } from 'vitest';
import { analyzePullRequest } from '../src/analyze.js';
import { DEFAULT_CONFIG, mergeConfig } from '../src/config.js';
import { diffOf, filePatch, makePr } from './helpers.js';

const SECRET_PATCH = filePatch('src/config.ts', [
  'export const token = "ghp_1a2b3c4d5e6f7g8h9i0j1k2l3m4n5o6p7q8r";',
]);

describe('analyzePullRequest', () => {
  it('runs the whole pipeline without a model key', async () => {
    const result = await analyzePullRequest({
      pullRequest: makePr({ title: 'Fix crash on empty config', body: '' }),
      diff: diffOf(SECRET_PATCH),
      config: DEFAULT_CONFIG,
      skipLinkCheck: true,
    });

    expect(result.engine).toBe('rules');
    expect(result.labels).toEqual(['bug', 'size:XS']);
    expect(result.risk).toBe('high'); // one secret (error) + empty description (warn)
    expect(result.findings.map((finding) => finding.id)).toContain('security/secret/github-token');
    expect(result.findings.map((finding) => finding.id)).toContain('quality/empty-description');
    expect(result.summary.length).toBeGreaterThan(10);
    expect(result.stats.files).toBe(1);
    expect(result.reasons[0]).toContain('defect');
  });

  it('labels docs-only changes and keeps the risk low', async () => {
    const patch = `diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1,2 +1,3 @@
 # widget
+Install it.
`;
    const result = await analyzePullRequest({
      pullRequest: makePr({ title: 'Fix typo in README', body: 'Closes #3. Small typo fix.' }),
      diff: diffOf(patch),
      config: DEFAULT_CONFIG,
      skipLinkCheck: true,
    });
    expect(result.labels).toEqual(['docs', 'size:XS']);
    expect(result.risk).toBe('low');
  });

  it('applies the exclude list before analysing', async () => {
    const patch = [
      filePatch('dist/bundle.js', ['console.log(1);', 'console.log(2);']),
      filePatch('src/a.ts', ['const a = 1;']),
    ].join('\n');
    const result = await analyzePullRequest({
      pullRequest: makePr({ body: 'Update. Closes #1.' }),
      diff: diffOf(patch),
      config: DEFAULT_CONFIG,
      skipLinkCheck: true,
    });
    expect(result.stats.files).toBe(1);
    expect(result.stats.additions).toBe(1);
  });

  it('handles an empty diff without calling the model', async () => {
    const fetchImpl = vi.fn();
    const result = await analyzePullRequest({
      pullRequest: makePr({ body: '' }),
      diff: diffOf(''),
      config: mergeConfig(DEFAULT_CONFIG, { model: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-x' } }),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipLinkCheck: true,
    });
    expect(result.stats.files).toBe(0);
    expect(result.engine).toBe('rules');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.labels).toEqual(['chore', 'size:XS']);
  });

  it('uses the model summary when the call succeeds', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '{"summary":"Adds an env token to the config module.","review_focus":["src/config.ts: token is hard-coded"],"risks":["secret is committed"],"category":"feature","confidence":0.9}',
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const result = await analyzePullRequest({
      pullRequest: makePr({ body: 'Adds config. Closes #4.' }),
      diff: diffOf(filePatch('src/config.ts', ['export const a = 1;'])),
      config: mergeConfig(DEFAULT_CONFIG, {
        model: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-test' },
      }),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipLinkCheck: true,
    });

    expect(result.engine).toBe('openai:gpt-4o-mini');
    expect(result.summary).toBe('Adds an env token to the config module.');
    expect(result.reviewFocus).toContain('Risk: secret is committed');
    expect(result.warnings).toEqual([]);
  });

  it('degrades to rules with a warning when the model fails', async () => {
    const fetchImpl = vi.fn(async () => new Response('boom', { status: 500 }));
    const result = await analyzePullRequest({
      pullRequest: makePr({ body: 'Update. Closes #4.' }),
      diff: diffOf(filePatch('src/a.ts', ['const a = 1;'])),
      config: mergeConfig(DEFAULT_CONFIG, {
        model: { provider: 'deepseek', model: 'deepseek-chat', apiKey: 'bad' },
      }),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      skipLinkCheck: true,
    });
    expect(result.engine).toBe('rules');
    expect(result.warnings[0]).toContain('model fallback');
    expect(result.findings.length).toBeGreaterThan(0);
  });

  it('escalates risk with size and findings', async () => {
    const lines = Array.from({ length: 1200 }, (_, index) => `export const v${index} = ${index};`);
    const result = await analyzePullRequest({
      pullRequest: makePr({ title: 'Rewrite everything', body: '' }),
      diff: diffOf(filePatch('src/big.ts', lines)),
      config: DEFAULT_CONFIG,
      skipLinkCheck: true,
    });
    expect(result.size).toBe('XL');
    expect(result.risk).toBe('high');
  });
});
