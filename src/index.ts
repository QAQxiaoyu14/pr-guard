import { readFileSync } from 'node:fs';
import * as core from '@actions/core';
import { analyzePullRequest } from './analyze.js';
import { parseGitHubFiles } from './diff.js';
import { renderComment, renderOneLine } from './render.js';
import { GitHubClient, parseRepoSlug } from './github.js';
import type { AnalysisResult, AnalyzeOptions, DeepPartial, PrGuardConfig, ProviderName } from './types.js';
import { isProviderName } from './providers/index.js';
import { resolveConfig, withApiKeyFromEnv } from './config.js';
import { isCiFile } from './analyze/paths.js';

/** GitHub Action entry point. Runs on `pull_request` / `pull_request_target`. */

interface EventPayload {
  pull_request?: { number?: number };
  issue?: { number?: number };
  repository?: { full_name?: string };
}

function readEventPayload(): EventPayload {
  const path = process.env['GITHUB_EVENT_PATH'];
  if (path === undefined || path === '') return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as EventPayload;
  } catch {
    return {};
  }
}

function booleanInput(name: string, fallback: boolean): boolean {
  const raw = core.getInput(name).trim().toLowerCase();
  if (raw === '') return fallback;
  return raw === 'true' || raw === 'yes' || raw === '1' || raw === 'on';
}

async function run(): Promise<void> {
  const eventName = process.env['GITHUB_EVENT_NAME'] ?? '';
  if (eventName !== 'pull_request' && eventName !== 'pull_request_target') {
    core.info(`pr-guard: skipping, event "${eventName}" is not a pull request event`);
    return;
  }

  const payload = readEventPayload();
  const repository = process.env['GITHUB_REPOSITORY'] ?? payload.repository?.full_name ?? '';
  if (repository === '') {
    core.setFailed('pr-guard: GITHUB_REPOSITORY is not set');
    return;
  }

  const number = payload.pull_request?.number ?? payload.issue?.number ?? Number(core.getInput('pr-number'));
  if (!Number.isInteger(number) || number <= 0) {
    core.setFailed('pr-guard: cannot determine the pull request number from the event payload');
    return;
  }

  const { owner, repo } = parseRepoSlug(repository);
  const token = core.getInput('github-token').trim() || process.env['GITHUB_TOKEN'] || '';
  if (token === '') {
    core.setFailed('pr-guard: a github-token is required to read the pull request and post the report');
    return;
  }

  const providerInput = core.getInput('provider').trim();
  let provider: ProviderName | undefined;
  if (providerInput !== '') {
    if (!isProviderName(providerInput)) {
      core.setFailed(`pr-guard: unknown provider "${providerInput}" (rules|openai|deepseek|grok|ollama)`);
      return;
    }
    provider = providerInput;
  }

  const modelInput = core.getInput('model').trim();
  const baseUrlInput = core.getInput('base-url').trim();
  const apiKeyInput = core.getInput('api-key').trim();
  const failOnInput = core.getInput('fail-on').trim();
  const maxDiffCharsInput = Number(core.getInput('max-diff-chars').trim());
  const commentEnabled = booleanInput('comment', true);
  const labelsEnabled = booleanInput('labels', true);
  const dryRun = booleanInput('dry-run', false);

  const overrides: DeepPartial<PrGuardConfig> = {
    comment: { enabled: commentEnabled },
    labels: { category: labelsEnabled, size: labelsEnabled },
  };
  if (failOnInput === 'none' || failOnInput === 'warn' || failOnInput === 'error') {
    overrides.failOn = failOnInput;
  }
  if (Number.isFinite(maxDiffCharsInput) && maxDiffCharsInput >= 2000) {
    overrides.model = { maxDiffChars: maxDiffCharsInput };
  }

  let config: PrGuardConfig;
  try {
    config = await resolveConfig({
      ...(core.getInput('config-path').trim() !== '' ? { path: core.getInput('config-path').trim() } : {}),
      overrides,
      model: {
        ...(provider !== undefined ? { provider } : {}),
        ...(modelInput !== '' ? { model: modelInput } : {}),
        ...(baseUrlInput !== '' ? { baseUrl: baseUrlInput } : {}),
        ...(apiKeyInput !== '' ? { apiKey: apiKeyInput } : {}),
      },
    });
    config = withApiKeyFromEnv(config, process.env);
  } catch (error) {
    core.setFailed(`pr-guard: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  const client = new GitHubClient({
    token,
    userAgent: `pr-guard-action/${process.env['GITHUB_ACTION_REF'] ?? '0'}`,
  });

  const pullRequest = await client.getPullRequest(owner, repo, number);
  const files = await client.listPullRequestFiles(owner, repo, number);
  const diff = parseGitHubFiles(files);

  const analyzeOptions: AnalyzeOptions = {
    pullRequest: {
      owner,
      repo,
      number,
      title: pullRequest.title,
      body: pullRequest.body ?? '',
      author: pullRequest.user?.login ?? 'unknown',
      headSha: pullRequest.head.sha,
      url: pullRequest.html_url,
    },
    diff,
    config,
    logger: (message) => core.info(message),
  };

  if (config.security.largeFiles) {
    analyzeOptions.measureFileSize = (path) => client.getFileSize(owner, repo, path, pullRequest.head.sha);
  }

  const result: AnalysisResult = await analyzePullRequest(analyzeOptions);

  for (const warning of result.warnings) core.warning(warning);
  core.info(renderOneLine(result));

  const body = renderComment(result, {
    marker: config.comment.marker,
    footer: config.comment.footer,
  });

  if (config.comment.enabled && !dryRun) {
    try {
      const comment = await client.upsertComment(owner, repo, number, body, config.comment.marker);
      core.setOutput('comment-url', comment.url ?? '');
      core.info(`pr-guard: report ${comment.created ? 'created' : 'updated'}`);
    } catch (error) {
      // A fork PR on `pull_request` gets a read-only token: analyse, warn, keep going.
      core.warning(
        `pr-guard: could not post the comment (${error instanceof Error ? error.message : String(error)}). ` +
          'For pull requests from forks, GITHUB_TOKEN is read-only — run the workflow on `pull_request_target`.',
      );
    }
  } else if (dryRun) {
    core.info(`pr-guard: dry run, comment not posted\n\n${body}`);
  }

  if ((config.labels.category || config.labels.size) && !dryRun) {
    try {
      await client.addLabels(owner, repo, number, result.labels);
      core.info(`pr-guard: labels ${result.labels.join(', ')}`);
    } catch (error) {
      core.warning(`pr-guard: could not apply labels (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  core.setOutput('labels', result.labels.join(','));
  core.setOutput('category', result.category);
  core.setOutput('size', result.size);
  core.setOutput('risk', result.risk);
  core.setOutput('summary', result.summary);
  core.setOutput('flags', String(result.findings.length));
  core.setOutput('blocking', String(result.findings.filter((finding) => finding.severity === 'error').length));

  await core.summary
    .addHeading('pr-guard', 3)
    .addRaw(`**${result.summary}**\n\n`)
    .addRaw(
      `Labels: \`${result.labels.join('` `')}\` · risk: **${result.risk}** · ${result.stats.files} file(s), +${result.stats.additions}/-${result.stats.deletions}\n\n`,
    )
    .addList(result.findings.slice(0, 8).map((finding) => `${finding.severity}: ${finding.title}`))
    .write();

  // CI-affecting PRs deserve a louder log line, since the comment is easy to miss.
  if (diff.files.some((file) => isCiFile(file.path))) {
    core.notice('pr-guard: this PR touches workflow files');
  }

  if (config.failOn !== 'none') {
    const blocking =
      config.failOn === 'error'
        ? result.findings.filter((finding) => finding.severity === 'error')
        : result.findings.filter((finding) => finding.severity !== 'info');
    if (blocking.length > 0) {
      core.setFailed(
        `pr-guard: ${blocking.length} finding(s) at or above the "${config.failOn}" threshold — ${blocking[0]?.title ?? ''}`,
      );
    }
  }
}

run().catch((error: unknown) => {
  core.setFailed(`pr-guard crashed: ${error instanceof Error ? error.message : String(error)}`);
});
