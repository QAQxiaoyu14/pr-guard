import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXIT_POLICY, EXIT_RUNTIME, EXIT_USAGE, runAnalyze } from '../src/commands/analyze.js';
import type { AnalysisResult } from '../src/types.js';

const tempDirs: string[] = [];

async function tempPatch(content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'pr-guard-cli-'));
  tempDirs.push(dir);
  const path = join(dir, 'change.patch');
  await writeFile(path, content);
  return path;
}

function captureOutput(): { stdout: string[]; stderr: string[]; restore: () => void } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  });
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderr.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  });
  return {
    stdout,
    stderr,
    restore: () => {
      outSpy.mockRestore();
      errSpy.mockRestore();
    },
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('pr-guard analyze', () => {
  it('prints parseable JSON for a local patch', async () => {
    const capture = captureOutput();
    const code = await runAnalyze({
      diff: 'examples/sample.patch',
      title: 'Add retry with backoff to getJson',
      body: 'Closes #31. Retries 429/5xx three times.',
      json: true,
      linkCheck: false,
    });
    capture.restore();

    expect(code).toBe(0);
    const result = JSON.parse(capture.stdout.join('')) as AnalysisResult;
    expect(result.labels).toEqual(['feature', 'size:S']);
    expect(result.engine).toBe('rules');
    expect(result.stats.files).toBe(3);
    expect(result.findings).toEqual([]);
  });

  it('prints a human report by default', async () => {
    const capture = captureOutput();
    const code = await runAnalyze({ diff: 'examples/sample.patch', linkCheck: false });
    capture.restore();

    const text = capture.stdout.join('');
    expect(code).toBe(0);
    expect(text).toContain('pr-guard v');
    expect(text).toContain('Summary');
    expect(text).toContain('Review focus');
  });

  it('exits 1 when fail-on is reached', async () => {
    const patch = await tempPatch(`diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,1 +1,2 @@
 export const a = 1;
+export const token = "ghp_1a2b3c4d5e6f7g8h9i0j1k2l3m4n5o6p7q8r";
`);
    const capture = captureOutput();
    const code = await runAnalyze({ diff: patch, failOn: 'error', json: true, linkCheck: false });
    capture.restore();

    expect(code).toBe(EXIT_POLICY);
    const result = JSON.parse(capture.stdout.join('')) as AnalysisResult;
    expect(result.findings.some((finding) => finding.id === 'security/secret/github-token')).toBe(true);
  });

  it('stays at 0 with fail-on none', async () => {
    const patch = await tempPatch(`diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,1 +1,2 @@
 export const a = 1;
+export const token = "ghp_1a2b3c4d5e6f7g8h9i0j1k2l3m4n5o6p7q8r";
`);
    const capture = captureOutput();
    const code = await runAnalyze({ diff: patch, json: true, linkCheck: false });
    capture.restore();
    expect(code).toBe(0);
  });

  it('rejects a missing diff path at runtime', async () => {
    const capture = captureOutput();
    const code = await runAnalyze({ diff: '/nonexistent/change.patch' });
    capture.restore();
    expect(code).toBe(EXIT_RUNTIME);
    expect(capture.stderr.join('')).toContain('pr-guard:');
  });

  it('explains how to run without arguments', async () => {
    const capture = captureOutput();
    const code = await runAnalyze({});
    capture.restore();
    expect(code).toBe(EXIT_USAGE);
    expect(capture.stderr.join('')).toContain('--diff <path>');
  });

  it('rejects an unknown provider', async () => {
    const capture = captureOutput();
    const code = await runAnalyze({ diff: 'examples/sample.patch', provider: 'gemini' });
    capture.restore();
    expect(code).toBe(EXIT_USAGE);
    expect(capture.stderr.join('')).toContain('unknown provider');
  });

  it('rejects an invalid fail-on level', async () => {
    const capture = captureOutput();
    const code = await runAnalyze({ diff: 'examples/sample.patch', failOn: 'always' });
    capture.restore();
    expect(code).toBe(EXIT_USAGE);
  });

  it('honours an explicit config file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pr-guard-cfg-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'custom.yml');
    await writeFile(configPath, 'labels:\n  sizePrefix: diff\n');
    const capture = captureOutput();
    const code = await runAnalyze({ diff: 'examples/sample.patch', config: configPath, json: true, linkCheck: false });
    capture.restore();

    const result = JSON.parse(capture.stdout.join('')) as AnalysisResult;
    expect(code).toBe(0);
    expect(result.labels).toContain('diff:S');
  });
});
