import type { DiffFile, ParsedDiff, PullRequestInput } from '../types.js';
import { areaOf, isDocFile, isTestFile } from './paths.js';
import { code, pluralize, truncate } from '../utils/text.js';
import type { Classification } from './classify.js';

export interface RuleSummary {
  summary: string;
  reviewFocus: string[];
}

function delta(file: DiffFile): string {
  return `+${file.additions}/-${file.deletions}`;
}

function churn(file: DiffFile): number {
  return file.additions + file.deletions;
}

function describeFile(file: DiffFile): string {
  switch (file.status) {
    case 'added':
      return `adds ${code(file.path)} (${delta(file)})`;
    case 'deleted':
      return `removes ${code(file.path)}`;
    case 'renamed':
      return `renames ${code(file.previousPath ?? '')} to ${code(file.path)}`;
    default:
      return `updates ${code(file.path)} (${delta(file)})`;
  }
}

/** Source files first, then tests, then docs, each ordered by churn. */
function rankFiles(files: DiffFile[]): DiffFile[] {
  const weight = (file: DiffFile): number => {
    if (isTestFile(file.path)) return 1;
    if (isDocFile(file.path)) return 2;
    return 0;
  };
  return [...files].sort((a, b) => weight(a) - weight(b) || churn(b) - churn(a));
}

function joinClauses(clauses: string[], max: number): string {
  const shown = clauses.slice(0, max);
  if (shown.length === 1) return shown[0] ?? '';
  return `${shown.slice(0, -1).join(', ')} and ${shown.at(-1) ?? ''}`;
}

/**
 * A deterministic summary built from the diff alone.
 *
 * This is what runs when no API key is configured, so it deliberately describes
 * only what is observable: which files moved, how many lines, in which areas.
 * It never guesses *why* the change exists — that is the model's job.
 */
export function buildRuleSummary(
  diff: ParsedDiff,
  pullRequest: PullRequestInput,
  classification: Classification,
): RuleSummary {
  const files = diff.files;

  if (files.length === 0) {
    return { summary: 'No file changes to review.', reviewFocus: [] };
  }

  const tests = files.filter((file) => isTestFile(file.path));
  const docs = files.filter((file) => isDocFile(file.path) && !isTestFile(file.path));
  const codeFiles = files.filter((file) => !isTestFile(file.path) && !isDocFile(file.path));

  const ranked = rankFiles(files);
  const described = joinClauses(ranked.map(describeFile), 3);
  const others = files.length - Math.min(3, files.length);
  const tail = others > 0 ? `, plus ${pluralize(others, 'other file')}` : '';

  let summary: string;
  if (classification.category === 'docs') {
    summary = `Documentation-only change: ${described}${tail}.`;
  } else if (codeFiles.length === 0 && tests.length > 0) {
    summary = `Test-only change: ${described}${tail}.`;
  } else if (codeFiles.length === 0) {
    summary = `Maintenance change: ${described}${tail}.`;
  } else {
    const lead = described.charAt(0).toUpperCase() + described.slice(1);
    const areas = [...new Set(codeFiles.map((file) => areaOf(file.path)))].filter((area) => area !== 'root');
    summary = areas.length > 1 ? `${lead}${tail}. Spread across ${areas.length} areas.` : `${lead}${tail}.`;
  }

  const reviewFocus: string[] = [];
  const largest = [...files].filter((file) => !file.binary).sort((a, b) => churn(b) - churn(a))[0];
  if (largest !== undefined) {
    reviewFocus.push(`Start with ${code(largest.path)} (${delta(largest)}).`);
  }
  reviewFocus.push(
    tests.length > 0
      ? `Tests: ${tests.slice(0, 3).map((file) => code(file.path)).join(', ')}.`
      : 'No test file is part of this PR.',
  );
  if (docs.length > 0 && classification.category !== 'docs') {
    reviewFocus.push(`Docs: ${docs.slice(0, 2).map((file) => code(file.path)).join(', ')}.`);
  }
  if (pullRequest.body.trim() === '') {
    reviewFocus.push('Description is empty — intent has to be inferred from the diff.');
  }

  return {
    summary: truncate(summary.replace(/\s+/g, ' ').replace(/\.\./g, '.'), 300),
    reviewFocus: reviewFocus.slice(0, 4),
  };
}
