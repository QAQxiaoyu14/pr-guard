import type {
  AnalysisResult,
  AnalyzeOptions,
  Category,
  Finding,
  RiskLevel,
  Severity,
} from './types.js';
import { classify } from './analyze/classify.js';
import { checkQuality } from './analyze/quality.js';
import { checkSecurity } from './analyze/security.js';
import { buildRuleSummary } from './analyze/summary.js';
import { isDocFile, isTestFile } from './analyze/paths.js';
import { reviewWithModel } from './providers/review.js';
import { excludeFiles } from './diff.js';
import { matchesAny } from './utils/glob.js';

const SEVERITY_RANK: Record<Severity, number> = { error: 0, warn: 1, info: 2 };

export function buildLabels(
  category: Category,
  size: string,
  config: AnalyzeOptions['config'],
): string[] {
  const labels: string[] = [];
  if (config.labels.category) labels.push(category);
  if (config.labels.size) labels.push(`${config.labels.sizePrefix}:${size}`);
  const extra = config.labels.map[category] ?? [];
  for (const label of extra) {
    if (!labels.includes(label)) labels.push(label);
  }
  return labels;
}

export function computeRisk(findings: Finding[], size: string): RiskLevel {
  const errors = findings.filter((finding) => finding.severity === 'error').length;
  const warns = findings.filter((finding) => finding.severity === 'warn').length;
  const sizeBonus = size === 'XL' ? 2 : size === 'L' ? 1 : 0;
  const score = errors * 3 + warns + sizeBonus;
  if (score >= 4) return 'high';
  if (score >= 1) return 'medium';
  return 'low';
}

function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => {
    const bySeverity = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    return bySeverity !== 0 ? bySeverity : a.id.localeCompare(b.id);
  });
}

/**
 * Analyses a pull request and returns everything the comment, the action
 * outputs and the JSON CLI output need. Pure with respect to GitHub: it only
 * touches the network for the model call and the optional link check.
 */
export async function analyzePullRequest(options: AnalyzeOptions): Promise<AnalysisResult> {
  const { config, pullRequest, fetchImpl, skipLinkCheck = false, measureFileSize, logger } = options;
  const diff = excludeFiles(options.diff, (path) => matchesAny(path, config.exclude));
  const warnings: string[] = [];

  if (diff.isEmpty) {
    const findings = sortFindings(
      checkQuality(diff, pullRequest, config).findings.filter(
        (finding) => finding.id === 'quality/empty-description',
      ),
    );
    return {
      category: 'chore',
      size: 'XS',
      labels: buildLabels('chore', 'XS', config),
      risk: computeRisk(findings, 'XS'),
      summary: 'No reviewable file changes after applying the ignore list.',
      reviewFocus: [],
      findings,
      reasons: ['no reviewable files after applying `exclude`'],
      stats: { files: 0, additions: 0, deletions: 0, changedLines: 0, testFiles: 0, sourceFiles: 0, docFiles: 0 },
      engine: 'rules',
      warnings: ['diff is empty or fully matched by `exclude`'],
    };
  }

  const classification = classify(diff, pullRequest, config);
  const quality = checkQuality(diff, pullRequest, config);

  const securityPromise = checkSecurity(diff, config, {
    ...(fetchImpl !== undefined ? { fetchImpl } : {}),
    ...(measureFileSize !== undefined ? { measureFileSize } : {}),
    skipLinkCheck,
    ...(logger !== undefined ? { logger } : {}),
  });

  const ruleSummary = buildRuleSummary(diff, pullRequest, classification);
  let summary = ruleSummary.summary;
  let reviewFocus = ruleSummary.reviewFocus;
  let engine = 'rules';

  const modelPromise =
    config.model.provider === 'rules'
      ? Promise.resolve(null)
      : reviewWithModel({
          pullRequest,
          diff,
          config: config.model,
          ...(fetchImpl !== undefined ? { fetchImpl } : {}),
        });

  const [security, modelResult] = await Promise.all([securityPromise, modelPromise]);

  if (modelResult !== null) {
    if (modelResult.ok && modelResult.review !== undefined) {
      engine = modelResult.engine;
      summary = modelResult.review.summary;
      const riskBullets = modelResult.review.risks.map((risk) => `Risk: ${risk}`);
      reviewFocus = [...modelResult.review.reviewFocus, ...riskBullets].slice(0, 5);
      if (reviewFocus.length === 0) reviewFocus = ruleSummary.reviewFocus;
    } else {
      warnings.push(`model fallback: ${modelResult.error ?? 'unknown error'}`);
      logger?.(`pr-guard: falling back to rules (${modelResult.error ?? 'unknown error'})`);
    }
  }

  const findings = sortFindings([...quality.findings, ...security.findings]);
  const labels = buildLabels(classification.category, classification.size, config);

  const stats = {
    files: diff.files.length,
    additions: diff.additions,
    deletions: diff.deletions,
    changedLines: diff.changedLines,
    testFiles: diff.files.filter((file) => isTestFile(file.path)).length,
    sourceFiles: diff.files.filter(
      (file) => !isTestFile(file.path) && !isDocFile(file.path) && !file.binary,
    ).length,
    docFiles: diff.files.filter((file) => isDocFile(file.path) && !isTestFile(file.path)).length,
  };

  const result: AnalysisResult = {
    category: classification.category,
    size: classification.size,
    labels,
    risk: computeRisk(findings, classification.size),
    summary,
    reviewFocus,
    findings,
    reasons: classification.reasons,
    stats,
    engine,
    warnings,
  };

  if (security.linkCheckRan) {
    result.deadLinks = security.deadLinks;
  }
  return result;
}
