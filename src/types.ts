/**
 * Shared domain types for pr-guard.
 *
 * Everything the analyser produces is derived from two inputs: the pull request
 * metadata and its unified diff. No type here is allowed to carry data that is
 * not observable from those two sources.
 */

export type Category = 'bug' | 'feature' | 'docs' | 'chore';

export type SizeLabel = 'XS' | 'S' | 'M' | 'L' | 'XL';

export type RiskLevel = 'low' | 'medium' | 'high';

export type Severity = 'info' | 'warn' | 'error';

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export type ProviderName = 'rules' | 'openai' | 'deepseek' | 'grok' | 'ollama';

export interface DiffFile {
  /** Path after the change (the old path for deleted files). */
  path: string;
  /** Populated only for renames. */
  previousPath?: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  binary: boolean;
  /** Unified-diff hunk body for this file, headers stripped. */
  patch: string;
  /** Added lines with the leading `+` removed. Used by the security scanner. */
  addedLines: string[];
}

export interface ParsedDiff {
  files: DiffFile[];
  additions: number;
  deletions: number;
  changedLines: number;
  isEmpty: boolean;
}

export interface PullRequestInput {
  owner: string;
  repo: string;
  number: number;
  title: string;
  body: string;
  author: string;
  headSha: string;
  url: string;
}

export interface Finding {
  /** Stable machine-readable id, e.g. `quality/no-linked-issue`. */
  id: string;
  severity: Severity;
  /** One line, shown in the collapsed section of the comment. */
  title: string;
  /** Optional supporting detail, kept short on purpose. */
  detail?: string;
  files?: string[];
}

export interface DeadLink {
  url: string;
  file: string;
  status: number | null;
  reason?: string;
}

export interface AnalysisStats {
  files: number;
  additions: number;
  deletions: number;
  changedLines: number;
  testFiles: number;
  sourceFiles: number;
  docFiles: number;
}

export interface AnalysisResult {
  category: Category;
  size: SizeLabel;
  labels: string[];
  risk: RiskLevel;
  /** One-sentence description of what the PR does. */
  summary: string;
  /** Up to four short review pointers. */
  reviewFocus: string[];
  findings: Finding[];
  /** Why the category was chosen — kept for `--json` and debugging. */
  reasons: string[];
  stats: AnalysisStats;
  /** `rules` when no model was used, otherwise `provider:model`. */
  engine: string;
  /** Link-check results, present only when the check actually ran. */
  deadLinks?: DeadLink[];
  /** Non-fatal problems (e.g. the model call failed and rules took over). */
  warnings: string[];
}

export interface LabelConfig {
  category: boolean;
  size: boolean;
  /** Prefix applied to size labels, e.g. `size` → `size:M`. */
  sizePrefix: string;
  /** Extra label names to add when a category matches. */
  map: Partial<Record<Category, string[]>>;
}

export interface SizingConfig {
  /** Upper bound of changed lines (additions + deletions) for each bucket. */
  xs: number;
  s: number;
  m: number;
  l: number;
}

export interface QualityConfig {
  /** Body length (after template stripping) below which the PR counts as empty. */
  emptyBodyChars: number;
  /** Added+removed lines in one file that make it "large". */
  largeFileLines: number;
  /** Code lines changed above which tests are expected. */
  requireTestsAbove: number;
  /** Distinct top-level areas above which a PR looks unfocused. */
  maxAreas: number;
  /** ai-slop score (0-100) that triggers a flag. */
  aiSlopThreshold: number;
}

export interface SecurityConfig {
  secrets: boolean;
  largeFiles: boolean;
  maxFileBytes: number;
  binaryFiles: boolean;
  deadLinks: boolean;
  maxLinks: number;
  linkTimeoutMs: number;
}

export interface ModelConfig {
  provider: ProviderName;
  model: string;
  baseUrl?: string;
  apiKey?: string;
  maxDiffChars: number;
  temperature: number;
  timeoutMs: number;
  maxOutputTokens: number;
}

export interface CommentConfig {
  enabled: boolean;
  /** Hidden marker used to find and update the previous comment. */
  marker: string;
  /** Show the "how to disable" footer. */
  footer: boolean;
}

export interface PrGuardConfig {
  model: ModelConfig;
  sizing: SizingConfig;
  labels: LabelConfig;
  comment: CommentConfig;
  quality: QualityConfig;
  security: SecurityConfig;
  /** Glob patterns of files to ignore completely. */
  exclude: string[];
  /** Threshold for the process exit code / action failure. */
  failOn: 'none' | 'warn' | 'error';
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

export interface AnalyzeOptions {
  pullRequest: PullRequestInput;
  diff: ParsedDiff;
  config: PrGuardConfig;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Skip the dead-link network check (e.g. offline CLI runs). */
  skipLinkCheck?: boolean;
  /** Measures the real size of a file on the head commit; used by the large-file check. */
  measureFileSize?: (path: string) => Promise<number | null>;
  logger?: (message: string) => void;
}
