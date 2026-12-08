import { analyzePullRequest } from '../analyze.js';
import { parseGitHubFiles, parseUnifiedDiff } from '../diff.js';
import { renderComment, renderOneLine } from '../render.js';
import { GitHubClient, parseRepoSlug } from '../github.js';
import { isProviderName } from '../providers/index.js';
import { resolveConfig, withApiKeyFromEnv } from '../config.js';
import { readStdin, readTextFile } from '../utils/fs.js';
import type { AnalysisResult, AnalyzeOptions, PrGuardConfig, ProviderName, PullRequestInput } from '../types.js';
import { VERSION } from '../version.js';

/**
 * `pr-guard analyze` implementation.
 *
 * Kept out of `cli.ts` so tests can call it without Commander parsing the test
 * runner's argv.
 */

export const EXIT_OK = 0;
export const EXIT_POLICY = 1;
export const EXIT_USAGE = 2;
export const EXIT_RUNTIME = 3;

const COLOR = process.stdout.isTTY === true && process.env['NO_COLOR'] === undefined;
const paint = (code: number, text: string): string => (COLOR ? `\u001B[${code}m${text}\u001B[0m` : text);
const bold = (text: string): string => paint(1, text);
const dim = (text: string): string => paint(2, text);
const red = (text: string): string => paint(31, text);
const yellow = (text: string): string => paint(33, text);
const green = (text: string): string => paint(32, text);

export interface AnalyzeFlags {
  repo?: string;
  pr?: string;
  diff?: string;
  title?: string;
  body?: string;
  bodyFile?: string;
  provider?: string;
  model?: string;
  baseUrl?: string;
  config?: string;
  failOn?: string;
  maxDiffChars?: string;
  json?: boolean;
  comment?: boolean;
  label?: boolean;
  dryRun?: boolean;
  linkCheck?: boolean;
  quiet?: boolean;
  llm?: boolean;
}

function tokenFromEnv(): string | undefined {
  const token = process.env['PR_GUARD_TOKEN'] ?? process.env['GITHUB_TOKEN'] ?? process.env['GH_TOKEN'];
  return token === undefined || token.trim() === '' ? undefined : token.trim();
}

async function loadBody(flags: AnalyzeFlags): Promise<string> {
  if (flags.bodyFile !== undefined) return readTextFile(flags.bodyFile);
  return flags.body ?? '';
}

function severityBadge(severity: 'error' | 'warn' | 'info'): string {
  if (severity === 'error') return red('FAIL');
  if (severity === 'warn') return yellow('WARN');
  return dim('NOTE');
}

export function printHuman(result: AnalysisResult, flags: AnalyzeFlags): void {
  if (flags.quiet === true) {
    process.stdout.write(`${renderOneLine(result)}\n`);
    return;
  }

  const out: string[] = [];
  out.push(`${bold('pr-guard')} ${dim(`v${VERSION}`)}`);
  out.push('');
  out.push(`  ${bold('Summary')}  ${result.summary}`);
  out.push(`  ${bold('Labels')}   ${result.labels.join(' ')}`);
  out.push(`  ${bold('Risk')}     ${result.risk}${result.risk === 'high' ? red(' (review carefully)') : ''}`);
  out.push(`  ${bold('Scope')}    ${result.stats.files} file(s), +${result.stats.additions}/-${result.stats.deletions}`);
  out.push(`  ${bold('Engine')}   ${result.engine}`);

  if (result.reviewFocus.length > 0) {
    out.push('', `  ${bold('Review focus')}`);
    for (const item of result.reviewFocus) out.push(`    - ${item}`);
  }

  if (result.findings.length === 0) {
    out.push('', `  ${green('No flags.')}`);
  } else {
    out.push('', `  ${bold('Flags')}`);
    for (const finding of result.findings) {
      out.push(`    ${severityBadge(finding.severity)} ${finding.title}`);
      if (finding.detail !== undefined) out.push(`           ${dim(finding.detail)}`);
      if (finding.files !== undefined && finding.files.length > 0) {
        out.push(`           ${dim(finding.files.slice(0, 4).join(', '))}`);
      }
    }
  }

  for (const warning of result.warnings) out.push('', `  ${yellow('warning:')} ${warning}`);

  process.stdout.write(`${out.join('\n')}\n`);
}

export function exitForPolicy(result: AnalysisResult, failOn: PrGuardConfig['failOn']): number {
  if (failOn === 'none') return EXIT_OK;
  const blocking =
    failOn === 'error'
      ? result.findings.filter((finding) => finding.severity === 'error')
      : result.findings.filter((finding) => finding.severity !== 'info');
  return blocking.length > 0 ? EXIT_POLICY : EXIT_OK;
}

export async function runAnalyze(flags: AnalyzeFlags): Promise<number> {
  const env = process.env;

  let provider: ProviderName | undefined;
  if (flags.llm === false) {
    provider = 'rules';
  } else if (flags.provider !== undefined) {
    const value = flags.provider.trim().toLowerCase();
    if (!isProviderName(value)) {
      process.stderr.write(`pr-guard: unknown provider "${flags.provider}" (rules|openai|deepseek|grok|ollama)\n`);
      return EXIT_USAGE;
    }
    provider = value;
  }

  const failOn = flags.failOn as PrGuardConfig['failOn'] | undefined;
  if (failOn !== undefined && !['none', 'warn', 'error'].includes(failOn)) {
    process.stderr.write('pr-guard: --fail-on must be none, warn or error\n');
    return EXIT_USAGE;
  }

  let config: PrGuardConfig;
  try {
    config = await resolveConfig({
      ...(flags.config !== undefined ? { path: flags.config } : {}),
      ...(failOn !== undefined ? { overrides: { failOn } } : {}),
      model: {
        ...(provider !== undefined ? { provider } : {}),
        ...(flags.model !== undefined ? { model: flags.model } : {}),
        ...(flags.baseUrl !== undefined ? { baseUrl: flags.baseUrl } : {}),
      },
    });
    if (flags.maxDiffChars !== undefined) {
      const parsed = Number(flags.maxDiffChars);
      if (!Number.isFinite(parsed) || parsed < 2000) {
        process.stderr.write('pr-guard: --max-diff-chars must be a number >= 2000\n');
        return EXIT_USAGE;
      }
      config = { ...config, model: { ...config.model, maxDiffChars: parsed } };
    }
    config = withApiKeyFromEnv(config, env);
  } catch (error) {
    process.stderr.write(`pr-guard: ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT_USAGE;
  }

  const wantsGitHub = flags.diff === undefined;
  const token = tokenFromEnv();
  let client: GitHubClient | undefined;
  let pullRequest: PullRequestInput;
  let diff;

  try {
    if (wantsGitHub) {
      if (flags.repo === undefined || flags.pr === undefined) {
        process.stderr.write('pr-guard: provide --diff <path> or both --repo <owner/name> and --pr <number>\n');
        return EXIT_USAGE;
      }
      if (token === undefined) {
        process.stderr.write('pr-guard: GITHUB_TOKEN (or GH_TOKEN) is required to read a pull request\n');
        return EXIT_USAGE;
      }
      const { owner, repo } = parseRepoSlug(flags.repo);
      const number = Number(flags.pr);
      if (!Number.isInteger(number) || number <= 0) {
        process.stderr.write('pr-guard: --pr must be a positive number\n');
        return EXIT_USAGE;
      }
      client = new GitHubClient({ token, userAgent: `pr-guard-cli/${VERSION}` });
      const pr = await client.getPullRequest(owner, repo, number);
      const files = await client.listPullRequestFiles(owner, repo, number);
      diff = parseGitHubFiles(files);
      pullRequest = {
        owner,
        repo,
        number,
        title: pr.title,
        body: pr.body ?? '',
        author: pr.user?.login ?? 'unknown',
        headSha: pr.head.sha,
        url: pr.html_url,
      };
    } else {
      const path = flags.diff ?? '';
      const raw = path === '-' ? await readStdin() : await readTextFile(path);
      if (raw.trim() === '') {
        process.stderr.write(`pr-guard: no diff content found in ${path === '-' ? 'stdin' : path}\n`);
        return EXIT_USAGE;
      }
      diff = parseUnifiedDiff(raw);
      pullRequest = {
        owner: 'local',
        repo: 'local',
        number: flags.pr !== undefined ? Number(flags.pr) : 0,
        title: flags.title ?? 'Local diff',
        body: await loadBody(flags),
        author: env['USER'] ?? env['USERNAME'] ?? 'local',
        headSha: 'local',
        url: '',
      };
    }
  } catch (error) {
    process.stderr.write(`pr-guard: ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT_RUNTIME;
  }

  const options: AnalyzeOptions = {
    pullRequest,
    diff,
    config,
    ...(flags.linkCheck === false ? { skipLinkCheck: true } : {}),
  };
  if (client !== undefined && config.security.largeFiles && wantsGitHub) {
    const activeClient = client;
    const { owner, repo } = pullRequest;
    options.measureFileSize = (path) => activeClient.getFileSize(owner, repo, path, pullRequest.headSha);
  }

  let result: AnalysisResult;
  try {
    result = await analyzePullRequest(options);
  } catch (error) {
    process.stderr.write(`pr-guard: analysis failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT_RUNTIME;
  }

  if (flags.json === true) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    printHuman(result, flags);
  }

  if (flags.comment === true) {
    if (client === undefined) {
      process.stderr.write('pr-guard: --comment needs --repo and --pr\n');
      return EXIT_USAGE;
    }
    const { owner, repo, number } = pullRequest;
    const body = renderComment(result, { marker: config.comment.marker, footer: config.comment.footer });
    if (flags.dryRun === true) {
      process.stderr.write(`pr-guard: dry run, comment not posted\n\n${body}\n`);
    } else {
      const posted = await client.upsertComment(owner, repo, number, body, config.comment.marker);
      process.stderr.write(`pr-guard: comment ${posted.created ? 'created' : 'updated'} ${posted.url ?? ''}\n`);
    }
  }

  if (flags.label === true) {
    if (client === undefined) {
      process.stderr.write('pr-guard: --label needs --repo and --pr\n');
      return EXIT_USAGE;
    }
    if (flags.dryRun === true) {
      process.stderr.write(`pr-guard: dry run, labels not applied (${result.labels.join(', ')})\n`);
    } else {
      await client.addLabels(pullRequest.owner, pullRequest.repo, pullRequest.number, result.labels);
      process.stderr.write(`pr-guard: labels applied (${result.labels.join(', ')})\n`);
    }
  }

  return exitForPolicy(result, config.failOn);
}
