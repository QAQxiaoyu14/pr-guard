import type { AnalysisResult, Finding, RiskLevel, Severity } from './types.js';
import { code, pluralize, truncate } from './utils/text.js';
import { CONFIG_DOCS_URL, PROJECT_URL, VERSION } from './version.js';

export interface RenderOptions {
  /** Hidden marker used to find the comment again on the next run. */
  marker?: string;
  footer?: boolean;
  /** Maximum number of findings shown before the rest is summarised. */
  maxFindings?: number;
}

const RISK_ICON: Record<RiskLevel, string> = { low: '🟢', medium: '🟡', high: '🔴' };
const SEVERITY_ICON: Record<Severity, string> = { error: '❌', warn: '⚠️', info: 'ℹ️' };

function engineLabel(engine: string): string {
  return engine === 'rules' ? 'rules only (no model key)' : `model ${engine}`;
}

function renderFinding(finding: Finding): string {
  const icon = SEVERITY_ICON[finding.severity];
  const files = finding.files !== undefined && finding.files.length > 0
    ? ` — ${finding.files.slice(0, 3).map((file) => code(file)).join(', ')}${finding.files.length > 3 ? ', …' : ''}`
    : '';
  const detail = finding.detail !== undefined ? ` ${finding.detail}` : '';
  return `- ${icon} **${finding.title}**${detail}${files}`;
}

/**
 * Renders the single sticky comment.
 *
 * Design constraints, in order: one comment, scannable in five seconds, details
 * collapsed, never longer than a screen. Findings are capped and the rest is
 * summarised rather than dumped.
 */
export function renderComment(result: AnalysisResult, options: RenderOptions = {}): string {
  const marker = options.marker ?? '<!-- pr-guard:report -->';
  const maxFindings = options.maxFindings ?? 6;
  const lines: string[] = [marker, '### 🛡️ pr-guard', ''];

  lines.push(`**${truncate(result.summary, 300)}**`, '');

  const meta: string[] = [
    result.labels.map((label) => code(label)).join(' '),
    `${RISK_ICON[result.risk]} risk **${result.risk}**`,
    `${pluralize(result.stats.files, 'file')} · +${result.stats.additions}/-${result.stats.deletions}`,
  ].filter((part) => part.trim() !== '');
  lines.push(meta.join(' · '), '');

  if (result.reviewFocus.length > 0) {
    lines.push('**Review focus**');
    for (const item of result.reviewFocus.slice(0, 5)) lines.push(`- ${truncate(item, 200)}`);
    lines.push('');
  }

  if (result.findings.length === 0) {
    lines.push('✅ No flags — description, size and diff look reasonable.', '');
  } else {
    const shown = result.findings.slice(0, maxFindings);
    const hidden = result.findings.length - shown.length;
    const errors = result.findings.filter((finding) => finding.severity === 'error').length;
    const warns = result.findings.filter((finding) => finding.severity === 'warn').length;
    const summaryBits = [
      errors > 0 ? `${errors} blocking` : '',
      warns > 0 ? `${warns} warning${warns === 1 ? '' : 's'}` : '',
      result.findings.length - errors - warns === 1 ? '1 note' : result.findings.length - errors - warns > 0 ? `${result.findings.length - errors - warns} notes` : '',
    ].filter((bit) => bit !== '');

    lines.push(
      `<details><summary>${errors > 0 ? '❌' : '⚠️'} ${pluralize(result.findings.length, 'flag')} — ${summaryBits.join(', ')}</summary>`,
      '',
    );
    for (const finding of shown) lines.push(renderFinding(finding));
    if (hidden > 0) lines.push(`- … ${hidden} more, see the workflow log`);
    lines.push('', '</details>', '');
  }

  if (options.footer !== false) {
    lines.push(
      `<sub>[pr-guard](${PROJECT_URL}) v${VERSION} · ${engineLabel(result.engine)} · [configure](${CONFIG_DOCS_URL})</sub>`,
    );
  }

  const body = lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  return body.length > 60_000 ? `${body.slice(0, 59_000)}\n\n_comment truncated_` : body;
}

/** One-line summary for `$GITHUB_STEP_SUMMARY` and terminal output. */
export function renderOneLine(result: AnalysisResult): string {
  const flags = `${result.findings.length} flag${result.findings.length === 1 ? '' : 's'}`;
  return `${result.labels.join(' ')} · risk ${result.risk} · ${flags} · ${truncate(result.summary, 120)}`;
}
