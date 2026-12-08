import { minimatch } from 'minimatch';

/** Normalises a diff path so globs behave the same on every platform. */
export function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

const GLOB_OPTIONS = { dot: true } as const;

/**
 * Matches a repo-relative path against a list of globs.
 *
 * A pattern without wildcards (`vendor`) also matches everything below it, which
 * is what people expect when they write an ignore list by hand.
 */
export function matchesAny(path: string, patterns: readonly string[]): boolean {
  if (patterns.length === 0) return false;
  const normalized = normalizePath(path);
  return patterns.some((pattern) => {
    const candidate = normalizePath(pattern);
    if (candidate === '') return false;
    if (minimatch(normalized, candidate, GLOB_OPTIONS)) return true;
    const hasWildcard = /[*?[\]{}!+@]/.test(candidate);
    if (!hasWildcard) {
      return normalized === candidate || normalized.startsWith(`${candidate}/`);
    }
    return false;
  });
}

/** Extracts the top-level directory of a path (`src/utils/a.ts` → `src`). */
export function topLevelArea(path: string): string {
  const normalized = normalizePath(path);
  const slash = normalized.indexOf('/');
  return slash === -1 ? '.' : normalized.slice(0, slash);
}
