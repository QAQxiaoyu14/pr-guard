/**
 * Public programmatic API.
 *
 * `import { analyzePullRequest, parseUnifiedDiff } from 'pr-guard'` gives the
 * same pipeline the action and the CLI use — no duplication, no hidden state.
 */

export type {
  AnalysisResult,
  AnalysisStats,
  AnalyzeOptions,
  Category,
  CommentConfig,
  DeadLink,
  DiffFile,
  Finding,
  LabelConfig,
  ModelConfig,
  ParsedDiff,
  PrGuardConfig,
  ProviderName,
  PullRequestInput,
  QualityConfig,
  RiskLevel,
  SecurityConfig,
  Severity,
  SizeLabel,
  SizingConfig,
  DeepPartial,
} from './types.js';

export { analyzePullRequest, buildLabels, computeRisk } from './analyze.js';
export { classify, sizeFor } from './analyze/classify.js';
export { checkQuality } from './analyze/quality.js';
export { checkSecurity, extractLinks } from './analyze/security.js';
export { buildRuleSummary } from './analyze/summary.js';
export { buildUserPrompt, parseReview, reviewWithModel } from './providers/review.js';
export { PROVIDERS, chatCompletion, detectProvider, resolveModelConfig } from './providers/index.js';
export { parseUnifiedDiff, parseGitHubFiles, excludeFiles, summarize } from './diff.js';
export { renderComment, renderOneLine } from './render.js';
export {
  DEFAULT_CONFIG,
  findConfigFile,
  loadConfigFile,
  mergeConfig,
  resolveConfig,
  validateConfig,
  withApiKeyFromEnv,
} from './config.js';
export { GitHubClient, parseRepoSlug } from './github.js';
export { VERSION, PROJECT_URL } from './version.js';
