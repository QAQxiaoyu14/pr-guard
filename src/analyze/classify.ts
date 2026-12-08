import type { Category, ParsedDiff, PrGuardConfig, PullRequestInput, SizeLabel } from '../types.js';
import { areaOf, isChoreFile, isDocFile, isTestFile } from './paths.js';
import { truncate } from '../utils/text.js';

export interface Classification {
  category: Category;
  size: SizeLabel;
  /** False when no keyword matched and the category is just the default. */
  strongSignal: boolean;
  /** Short human-readable explanations, surfaced in `--json` output. */
  reasons: string[];
}

const BUG_TITLE = /\b(fix|fixes|fixed|bug|bugfix|hotfix|crash|regression|broken|panic|segfault|incorrect|wrong|leak|deadlock)\b/i;
const BUG_BODY = /\b(bug|regression|crash(es|ed)?|stack ?trace|traceback|steps to reproduce|expected (behaviou?r|result)|actual (behaviou?r|result)|not working|doesn'?t work)\b/i;
const FEATURE_TITLE = /\b(add|adds|added|implement|implements|support|supports|feature|introduce|introduces|allow|enable|new|initial)\b/i;
const CHORE_TITLE = /\b(refactor|refactoring|cleanup|clean up|chore|bump|upgrade|deps|dependencies|format|formatting|lint|typo|rename|move|remove dead code)\b/i;

export function sizeFor(changedLines: number, config: PrGuardConfig): SizeLabel {
  const { xs, s, m, l } = config.sizing;
  if (changedLines <= xs) return 'XS';
  if (changedLines <= s) return 'S';
  if (changedLines <= m) return 'M';
  if (changedLines <= l) return 'L';
  return 'XL';
}

/**
 * Rule-based categorisation.
 *
 * Order matters: docs/chore only apply when no behaviour-changing file is
 * touched, because a PR that updates `README.md` *and* `src/` is a code PR.
 */
export function classify(
  diff: ParsedDiff,
  pullRequest: PullRequestInput,
  config: PrGuardConfig,
): Classification {
  const reasons: string[] = [];
  const title = pullRequest.title.trim();
  const body = truncate(pullRequest.body, 4000);

  const files = diff.files;
  const docFiles = files.filter((file) => isDocFile(file.path) && !isTestFile(file.path));
  const testFiles = files.filter((file) => isTestFile(file.path));
  const choreFiles = files.filter((file) => isChoreFile(file.path) && !isTestFile(file.path));
  const codeFiles = files.filter(
    (file) => !isTestFile(file.path) && !isDocFile(file.path) && !isChoreFile(file.path),
  );

  const size = sizeFor(diff.changedLines, config);

  const bugTitle = BUG_TITLE.test(title);
  const bugBody = BUG_BODY.test(body);
  const featureTitle = FEATURE_TITLE.test(title);
  const choreTitle = CHORE_TITLE.test(title) && !featureTitle;

  if (codeFiles.length === 0) {
    if (docFiles.length > 0 && docFiles.length >= choreFiles.length) {
      reasons.push(`only documentation files changed (${docFiles.length})`);
      return { category: 'docs', size, strongSignal: true, reasons };
    }
    if (testFiles.length > 0 && docFiles.length === 0 && choreFiles.length === 0) {
      reasons.push('only test files changed');
      return { category: 'chore', size, strongSignal: true, reasons };
    }
    reasons.push('no source files changed');
    return { category: 'chore', size, strongSignal: true, reasons };
  }

  if (bugTitle || bugBody) {
    reasons.push(bugTitle ? 'title mentions a defect' : 'description references a defect report');
    reasons.push(`${codeFiles.length} source file(s) changed`);
    return { category: 'bug', size, strongSignal: bugTitle, reasons };
  }
  if (choreTitle && codeFiles.length > 0) {
    reasons.push('title suggests maintenance work');
    return { category: 'chore', size, strongSignal: true, reasons };
  }
  if (featureTitle) {
    reasons.push('title suggests new functionality');
    const added = codeFiles.filter((file) => file.status === 'added');
    if (added.length > 0) reasons.push(`${added.length} new source file(s)`);
    return { category: 'feature', size, strongSignal: true, reasons };
  }

  const addedSource = codeFiles.filter((file) => file.status === 'added').length;
  if (addedSource > 0) {
    reasons.push(`${addedSource} new source file(s)`);
    return { category: 'feature', size, strongSignal: true, reasons };
  }

  reasons.push('no keyword in title; defaulted to feature');
  return { category: 'feature', size, strongSignal: false, reasons };
}

/** Coarse grouping used by the unrelated-files check and the summary. */
export function groupByArea(diff: ParsedDiff): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const file of diff.files) {
    const area = areaOf(file.path);
    const bucket = groups.get(area);
    if (bucket === undefined) groups.set(area, [file.path]);
    else bucket.push(file.path);
  }
  return groups;
}

/** `1 file, +3/-1` — used by the comment header. */
export function describeScope(diff: ParsedDiff): string {
  const count = diff.files.length;
  return `${count} file${count === 1 ? '' : 's'}, +${diff.additions}/-${diff.deletions}`;
}
