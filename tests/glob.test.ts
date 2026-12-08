import { describe, expect, it } from 'vitest';
import { matchesAny, normalizePath, topLevelArea } from '../src/utils/glob.js';

describe('matchesAny', () => {
  it('matches everything below a directory pattern', () => {
    expect(matchesAny('src/a/b.ts', ['src/**'])).toBe(true);
    expect(matchesAny('vendor/pkg/x.go', ['vendor'])).toBe(true);
    expect(matchesAny('vendor/pkg/x.go', ['vendor/**'])).toBe(true);
  });

  it('matches nested node_modules anywhere in the tree', () => {
    expect(matchesAny('packages/app/node_modules/x/index.js', ['**/node_modules/**'])).toBe(true);
  });

  it('treats a bare filename as a file pattern, not a directory', () => {
    expect(matchesAny('changes.snap', ['*.snap'])).toBe(true);
    expect(matchesAny('tests/changes.snap', ['*.snap'])).toBe(false);
  });

  it('handles several patterns and misses', () => {
    expect(matchesAny('docs/x.md', ['src/**', 'docs/**'])).toBe(true);
    expect(matchesAny('src/x.ts', ['docs/**'])).toBe(false);
    expect(matchesAny('src/x.ts', [])).toBe(false);
  });

  it('normalises windows separators and leading ./', () => {
    expect(matchesAny('src\\a\\b.ts', ['src/**'])).toBe(true);
    expect(matchesAny('./src/a.ts', ['src/**'])).toBe(true);
    expect(normalizePath('/src/a.ts')).toBe('src/a.ts');
  });
});

describe('topLevelArea', () => {
  it('returns the first directory, or "." for root files', () => {
    expect(topLevelArea('src/utils/a.ts')).toBe('src');
    expect(topLevelArea('README.md')).toBe('.');
  });
});
