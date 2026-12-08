import { describe, expect, it } from 'vitest';
import { renderComment, renderOneLine } from '../src/render.js';
import type { AnalysisResult, Finding } from '../src/types.js';

function result(overrides: Partial<AnalysisResult> = {}): AnalysisResult {
  return {
    category: 'bug',
    size: 'S',
    labels: ['bug', 'size:S'],
    risk: 'medium',
    summary: 'Adds a retry loop to the HTTP client and covers the 5xx path with tests.',
    reviewFocus: ['Start with `src/http.ts` (+40/-2).', 'Tests touched: `tests/http.test.ts`.'],
    findings: [],
    reasons: ['title mentions a defect'],
    stats: { files: 3, additions: 86, deletions: 12, changedLines: 98, testFiles: 1, sourceFiles: 1, docFiles: 1 },
    engine: 'rules',
    warnings: [],
    ...overrides,
  };
}

const finding = (overrides: Partial<Finding> = {}): Finding => ({
  id: 'quality/no-linked-issue',
  severity: 'info',
  title: 'No linked issue',
  detail: 'Ask for `Fixes #123`.',
  ...overrides,
});

describe('renderComment', () => {
  it('starts with the marker so the comment can be found again', () => {
    expect(renderComment(result()).startsWith('<!-- pr-guard:report -->')).toBe(true);
  });

  it('shows labels, risk and scope on one line', () => {
    const body = renderComment(result());
    expect(body).toContain('`bug` `size:S`');
    expect(body).toContain('risk **medium**');
    expect(body).toContain('3 files · +86/-12');
  });

  it('collapses findings into a details block', () => {
    const body = renderComment(result({ findings: [finding({ severity: 'warn', title: 'Empty description' })] }));
    expect(body).toContain('<details><summary>');
    expect(body).toContain('Empty description');
    expect(body).toContain('</details>');
  });

  it('caps the number of findings and reports the rest', () => {
    const findings = Array.from({ length: 9 }, (_, index) => finding({ id: `x/${index}`, title: `Flag ${index}` }));
    const body = renderComment(result({ findings }), { maxFindings: 4 });
    expect(body).toContain('Flag 3');
    expect(body).not.toContain('Flag 4');
    expect(body).toContain('5 more');
  });

  it('celebrates a clean PR instead of showing an empty section', () => {
    expect(renderComment(result())).toContain('No flags');
  });

  it('marks blocking findings with a red icon', () => {
    const body = renderComment(result({ findings: [finding({ severity: 'error', title: 'Secret committed' })] }));
    expect(body).toContain('❌');
    expect(body).toContain('1 blocking');
  });

  it('labels the engine and hides the footer when asked', () => {
    expect(renderComment(result({ engine: 'openai:gpt-4o-mini' }))).toContain('model openai:gpt-4o-mini');
    expect(renderComment(result(), { footer: false })).not.toContain('<sub>');
  });

  it('uses a custom marker when configured', () => {
    expect(renderComment(result(), { marker: '<!-- custom -->' }).startsWith('<!-- custom -->')).toBe(true);
  });

  it('escapes nothing but keeps output under the GitHub limit', () => {
    const longSummary = 'x'.repeat(5000);
    const body = renderComment(result({ summary: longSummary }));
    expect(body).toContain('**');
    expect(body.length).toBeLessThan(60_000);
  });
});

describe('renderOneLine', () => {
  it('is a single line', () => {
    const line = renderOneLine(result());
    expect(line.includes('\n')).toBe(false);
    expect(line).toContain('risk medium');
  });
});
