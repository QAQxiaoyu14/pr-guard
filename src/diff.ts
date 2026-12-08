import type { DiffFile, FileStatus, ParsedDiff } from './types.js';
import { isBinaryPath } from './analyze/paths.js';
import { normalizePath } from './utils/glob.js';

/**
 * Unified-diff parser.
 *
 * Two inputs are supported:
 *  - a raw `git diff` / `.patch` file (`parseUnifiedDiff`), which is what the CLI
 *    and the "paste a diff" workflow use;
 *  - the `files` array of the GitHub REST API (`parseGitHubFiles`), which ships
 *    per-file patches without the `diff --git` header.
 *
 * The parser never guesses: a line that cannot be attributed to a hunk is
 * ignored, and binary or over-large patches are marked instead of being parsed.
 */

const GIT_HEADER = 'diff --git ';
const FILE_HEADER_OLD = '--- ';
const FILE_HEADER_NEW = '+++ ';

function unquote(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith('"') || !trimmed.endsWith('"') || trimmed.length < 2) return trimmed;
  return trimmed
    .slice(1, -1)
    .replace(/\\(["\\])/g, '$1')
    .replace(/\\t/g, '\t');
}

/** `diff --git a/src/a.ts b/src/b.ts` → `src/b.ts`. */
function pathFromGitHeader(line: string): string | null {
  const rest = line.slice(GIT_HEADER.length).trim();
  if (rest.startsWith('"')) {
    const close = rest.indexOf('"', 1);
    if (close === -1) return null;
    return normalizePath(unquote(rest.slice(0, close + 1)).replace(/^[ab]\//, ''));
  }
  const marker = rest.lastIndexOf(' b/');
  if (marker > 0) return normalizePath(unquote(rest.slice(marker + 3)));
  const match = /^(?:a\/)?.+? (?:b\/)?(.+)$/.exec(rest);
  return match?.[1] ? normalizePath(unquote(match[1])) : null;
}

/** `+++ b/src/a.ts` → `src/a.ts`; `/dev/null` → null. */
function pathFromFileHeader(line: string, prefix: string): string | null {
  // Plain `diff -u` appends a timestamp after a tab: `+++ b/x  2024-01-01 10:00`.
  const withoutTimestamp = line.slice(prefix.length).split('\t')[0] ?? '';
  const value = unquote(withoutTimestamp);
  if (value === '/dev/null') return null;
  return normalizePath(value.replace(/^[ab]\//, ''));
}

function emptyFile(path: string): DiffFile {
  return {
    path,
    status: 'modified',
    additions: 0,
    deletions: 0,
    binary: false,
    patch: '',
    addedLines: [],
  };
}

export function parseUnifiedDiff(text: string): ParsedDiff {
  const files: DiffFile[] = [];
  const lines = text.split('\n');
  let current: DiffFile | null = null;
  let inHunk = false;

  const flush = (): void => {
    if (current !== null && current.path !== '') files.push(current);
    current = null;
    inHunk = false;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index] ?? '';
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const next = (lines[index + 1] ?? '').replace(/\r$/, '');

    if (line.startsWith(GIT_HEADER)) {
      flush();
      current = emptyFile(pathFromGitHeader(line) ?? '');
      continue;
    }

    // A `---`/`+++` pair is either the header of the current file (git diffs put
    // it after `diff --git`) or the start of a new file (plain `diff -u`).
    if (line.startsWith(FILE_HEADER_OLD) && next.startsWith(FILE_HEADER_NEW)) {
      const oldPath = pathFromFileHeader(line, FILE_HEADER_OLD);
      const newPath = pathFromFileHeader(next, FILE_HEADER_NEW);
      const isHeaderOfCurrent = current !== null && current.patch === '';
      if (!isHeaderOfCurrent) {
        flush();
        current = emptyFile(newPath ?? '');
      }
      const file = current;
      if (file !== null) {
        if (newPath !== null) file.path = newPath;
        else if (oldPath !== null) file.path = oldPath;
        if (oldPath === null) {
          file.status = 'added';
        } else if (newPath === null) {
          file.status = 'deleted';
        } else if (file.path !== '' && oldPath !== file.path) {
          file.previousPath = oldPath;
          file.status = 'renamed';
        }
      }
      index += 1;
      continue;
    }

    const file = current;
    if (file === null) continue;

    if (line.startsWith('new file mode')) {
      file.status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode')) {
      file.status = 'deleted';
      continue;
    }
    if (line.startsWith('rename from ')) {
      file.previousPath = normalizePath(unquote(line.slice('rename from '.length)));
      file.status = 'renamed';
      continue;
    }
    if (line.startsWith('rename to ')) {
      file.path = normalizePath(unquote(line.slice('rename to '.length)));
      file.status = 'renamed';
      continue;
    }
    if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      file.binary = true;
      inHunk = false;
      continue;
    }

    if (line.startsWith('@@')) {
      inHunk = true;
      file.patch += `${line}\n`;
      continue;
    }

    if (!inHunk) continue;

    file.patch += `${line}\n`;
    const marker = line.charAt(0);
    if (marker === '+') {
      file.additions += 1;
      file.addedLines.push(line.slice(1));
    } else if (marker === '-') {
      file.deletions += 1;
    }
  }

  flush();
  return summarize(files);
}

export interface GitHubFileInput {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
}

function mapStatus(status: string, previous?: string): FileStatus {
  switch (status) {
    case 'added':
    case 'copied':
      return 'added';
    case 'removed':
      return 'deleted';
    case 'renamed':
      return previous === undefined ? 'modified' : 'renamed';
    default:
      return 'modified';
  }
}

/** Builds the internal diff model from `GET /repos/{owner}/{repo}/pulls/{n}/files`. */
export function parseGitHubFiles(input: readonly GitHubFileInput[]): ParsedDiff {
  const files: DiffFile[] = input.map((file) => {
    const patch = file.patch ?? '';
    const addedLines: string[] = [];
    let additions = 0;
    let deletions = 0;
    for (const line of patch.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) {
        additions += 1;
        addedLines.push(line.slice(1));
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        deletions += 1;
      }
    }
    const result: DiffFile = {
      path: normalizePath(file.filename),
      status: mapStatus(file.status, file.previous_filename),
      // GitHub omits `patch` for binaries *and* for diffs over 3k lines, so the
      // extension check keeps huge text patches from being labelled binary.
      additions: additions > 0 ? additions : file.additions,
      deletions: deletions > 0 ? deletions : file.deletions,
      binary: patch === '' && isBinaryPath(file.filename),
      patch,
      addedLines,
    };
    if (file.previous_filename !== undefined) {
      result.previousPath = normalizePath(file.previous_filename);
    }
    return result;
  });
  return summarize(files);
}

export function summarize(files: DiffFile[]): ParsedDiff {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return {
    files,
    additions,
    deletions,
    changedLines: additions + deletions,
    isEmpty: files.length === 0,
  };
}

/** Drops files matching the ignore list, keeping the aggregate stats consistent. */
export function excludeFiles(diff: ParsedDiff, isExcluded: (path: string) => boolean): ParsedDiff {
  const files = diff.files.filter((file) => !isExcluded(file.path));
  if (files.length === diff.files.length) return diff;
  return summarize(files);
}
