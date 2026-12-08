import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * The action metadata is the public contract of this repository: GitHub reads it,
 * the marketplace renders it, and a typo here breaks every consumer. These tests
 * fail before a broken action.yml reaches a release.
 */

interface ActionManifest {
  name: string;
  description: string;
  inputs: Record<string, { description?: string; default?: string }>;
  outputs: Record<string, { description?: string }>;
  runs: { using: string; main: string };
  branding?: { icon: string; color: string };
}

const manifest = parse(readFileSync('action.yml', 'utf8')) as ActionManifest;
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { name: string; version: string; bin: Record<string, string> };

describe('action.yml', () => {
  it('declares a Node runtime and an existing entry point', () => {
    expect(manifest.runs.using).toBe('node20');
    expect(existsSync(manifest.runs.main)).toBe(true);
  });

  it('is named like the package', () => {
    expect(manifest.name).toBe(pkg.name);
    expect(manifest.description.length).toBeGreaterThan(20);
  });

  it('documents every input', () => {
    const inputs = Object.entries(manifest.inputs);
    expect(inputs.length).toBeGreaterThanOrEqual(10);
    for (const [name, input] of inputs) {
      expect(input.description, `${name} needs a description`).toBeTruthy();
    }
    expect(Object.keys(manifest.inputs)).toContain('github-token');
    expect(manifest.inputs['fail-on']?.default).toBe('none');
  });

  it('exposes the outputs the action sets', () => {
    expect(Object.keys(manifest.outputs).sort()).toEqual(
      ['blocking', 'category', 'comment-url', 'flags', 'labels', 'risk', 'size', 'summary'].sort(),
    );
  });

  it('has marketplace branding', () => {
    expect(manifest.branding?.icon).toBeTruthy();
    expect(manifest.branding?.color).toBeTruthy();
  });
});

describe('package.json', () => {
  it('points the bin at a bundled file', () => {
    const bin = pkg.bin[pkg.name] ?? '';
    expect(bin).toBe('dist/cli.js');
    if (bin !== '') expect(existsSync(bin)).toBe(true);
  });

  it('is versioned with the changelog', () => {
    const changelog = readFileSync('CHANGELOG.md', 'utf8');
    expect(changelog).toContain(`## [${pkg.version}]`);
  });
});

describe('README', () => {
  it('shows the one-step install and the CLI path', () => {
    const readme = readFileSync('README.md', 'utf8');
    expect(readme).toContain('uses: QAQxiaoyu14/pr-guard@v');
    expect(readme).toContain('npx github:QAQxiaoyu14/pr-guard');
    expect(readme).toContain('## Support');
  });
});
