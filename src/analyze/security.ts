import type { DeadLink, DiffFile, Finding, ParsedDiff, PrGuardConfig } from '../types.js';
import { isBinaryPath, isCiFile } from './paths.js';
import { code, pluralize, shannonEntropy } from '../utils/text.js';
import { request } from '../utils/http.js';

export interface SecurityContext {
  fetchImpl?: typeof fetch;
  /** Measures the real file size on the head commit; `null` when unavailable. */
  measureFileSize?: (path: string) => Promise<number | null>;
  skipLinkCheck?: boolean;
  logger?: (message: string) => void;
}

export interface SecurityReport {
  findings: Finding[];
  deadLinks: DeadLink[];
  linkCheckRan: boolean;
}

interface SecretRule {
  id: string;
  label: string;
  pattern: RegExp;
  /** Index of the capture group holding the secret value; defaults to the whole match. */
  group?: number;
  minEntropy?: number;
}

const SECRET_RULES: SecretRule[] = [
  { id: 'private-key', label: 'private key block', pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { id: 'github-token', label: 'GitHub token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/ },
  { id: 'anthropic-key', label: 'Anthropic API key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { id: 'openai-key', label: 'OpenAI API key', pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}\b/ },
  { id: 'aws-access-key', label: 'AWS access key id', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: 'aws-secret-key', label: 'AWS secret access key', pattern: /aws_?(?:secret_?access_?key)\s*[:=]\s*['"]([A-Za-z0-9/+=]{40})['"]/i, group: 1 },
  { id: 'google-api-key', label: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'slack-token', label: 'Slack token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'stripe-key', label: 'Stripe live key', pattern: /\b[sr]k_live_[0-9A-Za-z]{20,}\b/ },
  {
    id: 'generic-credential',
    label: 'hard-coded credential',
    pattern: /(?:api[_-]?key|apikey|secret|token|password|passwd|pwd)\s*[:=]\s*['"]([A-Za-z0-9_\-./+=]{16,})['"]/i,
    group: 1,
    minEntropy: 3.2,
  },
  { id: 'jwt', label: 'JSON Web Token', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/ },
];

const PLACEHOLDER =
  /(\b(example|placeholder|dummy|sample|changeme|change_me|redacted|foobar|abcdef|123456)\b|your[_-]?|<[^>]+>|\$\{|process\.env|xxxx)/i;

const MAX_SCANNED_LINES = 40_000;

function redact(value: string): string {
  if (value.length <= 8) return '***';
  return `${value.slice(0, 4)}…${value.slice(-2)} (${value.length} chars)`;
}

function looksLikePlaceholder(value: string): boolean {
  return PLACEHOLDER.test(value) || value.trim() === '';
}

function scanSecrets(diff: ParsedDiff): Finding[] {
  const findings: Finding[] = [];
  const hits = new Map<string, { label: string; files: Set<string>; sample: string }>();
  let scanned = 0;

  for (const file of diff.files) {
    if (file.binary || isBinaryPath(file.path)) continue;
    for (const line of file.addedLines) {
      if (scanned >= MAX_SCANNED_LINES) break;
      scanned += 1;
      if (line.length > 2000) continue;
      for (const rule of SECRET_RULES) {
        const match = rule.pattern.exec(line);
        if (match === null) continue;
        const value = match[rule.group ?? 0] ?? '';
        if (value === '' || looksLikePlaceholder(value)) continue;
        if (rule.minEntropy !== undefined && shannonEntropy(value) < rule.minEntropy) continue;
        const existing = hits.get(rule.id);
        if (existing === undefined) {
          hits.set(rule.id, { label: rule.label, files: new Set([file.path]), sample: redact(value) });
        } else {
          existing.files.add(file.path);
        }
        break;
      }
    }
  }

  for (const [id, hit] of hits) {
    findings.push({
      id: `security/secret/${id}`,
      severity: 'error',
      title: `Possible ${hit.label} committed`,
      detail: `Pattern match ${code(hit.sample)}. Remove the value, rotate it, and purge it from history before merging.`,
      files: [...hit.files],
    });
  }

  if (scanned >= MAX_SCANNED_LINES) {
    findings.push({
      id: 'security/scan-truncated',
      severity: 'info',
      title: 'Secret scan truncated',
      detail: `Only the first ${MAX_SCANNED_LINES} added lines were scanned because the diff is very large.`,
    });
  }

  return findings;
}

function scanBinaries(diff: ParsedDiff, config: PrGuardConfig): Finding[] {
  if (!config.security.binaryFiles) return [];
  const binaries = diff.files.filter((file) => file.binary || isBinaryPath(file.path));
  if (binaries.length === 0) return [];
  return [
    {
      id: 'security/binary-files',
      severity: 'info',
      title: `${pluralize(binaries.length, 'binary file')} in the diff`,
      detail: 'Binary blobs cannot be reviewed line by line and are usually committed by accident.',
      files: binaries.slice(0, 10).map((file) => file.path),
    },
  ];
}

async function scanLargeFiles(
  diff: ParsedDiff,
  config: PrGuardConfig,
  ctx: SecurityContext,
): Promise<Finding[]> {
  if (!config.security.largeFiles) return [];
  const candidates = diff.files.filter((file) => file.status !== 'deleted' && !file.binary);
  const measured: { path: string; bytes: number }[] = [];

  for (const file of candidates.slice(0, 15)) {
    let bytes: number | null = null;
    if (ctx.measureFileSize !== undefined) {
      try {
        bytes = await ctx.measureFileSize(file.path);
      } catch {
        bytes = null;
      }
    }
    // Fall back to the patch size: a cheap lower bound that still catches giants.
    const estimate = bytes ?? Buffer.byteLength(file.patch, 'utf8');
    if (estimate > config.security.maxFileBytes) measured.push({ path: file.path, bytes: estimate });
  }

  if (measured.length === 0) return [];
  const largest = measured.sort((a, b) => b.bytes - a.bytes)[0];
  return [
    {
      id: 'security/large-files',
      severity: 'warn',
      title: `${pluralize(measured.length, 'file')} above ${formatBytes(config.security.maxFileBytes)}`,
      detail: `Largest is ${formatBytes(largest?.bytes ?? 0)}. Large files bloat clones and reviews.`,
      files: measured.slice(0, 10).map((file) => file.path),
    },
  ];
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const CI_DANGER: { id: string; severity: 'warn' | 'error'; label: string; test: (line: string) => boolean }[] = [
  {
    id: 'ci-pull-request-target',
    severity: 'error',
    label: '`pull_request_target` combined with PR-head checkout',
    test: (line) => /pull_request_target/.test(line),
  },
  {
    id: 'ci-script-injection',
    severity: 'error',
    label: 'untrusted `github.event.pull_request` value interpolated into a step',
    test: (line) => /\$\{\{\s*github\.event\.(pull_request|issue)\.(title|body|head\.ref)\s*\}\}/.test(line),
  },
  {
    id: 'ci-write-all',
    severity: 'warn',
    label: '`permissions: write-all`',
    test: (line) => /permissions:\s*write-all/.test(line),
  },
  {
    id: 'ci-curl-bash',
    severity: 'warn',
    label: 'remote script piped into a shell',
    test: (line) => /(curl|wget)[^|]*\|\s*(sudo\s+)?(ba)?sh/.test(line),
  },
];

function scanWorkflowChanges(diff: ParsedDiff): Finding[] {
  const findings: Finding[] = [];
  const workflowFiles = diff.files.filter((file) => isCiFile(file.path));
  if (workflowFiles.length === 0) return findings;

  const added = workflowFiles.flatMap((file) => file.addedLines.map((line) => ({ line, path: file.path })));
  const usesPullRequestTarget = added.some((entry) => /pull_request_target/.test(entry.line));
  const checksOutHead = added.some((entry) => /github\.event\.pull_request\.head|refs\/pull\//.test(entry.line));

  for (const rule of CI_DANGER) {
    if (rule.id === 'ci-pull-request-target') {
      if (usesPullRequestTarget && checksOutHead) {
        findings.push({
          id: `security/${rule.id}`,
          severity: rule.severity,
          title: 'Workflow runs untrusted PR code with repo secrets',
          detail: '`pull_request_target` plus a checkout of the PR head is the classic pwn-request pattern.',
          files: workflowFiles.map((file) => file.path),
        });
      }
      continue;
    }
    const hit = added.find((entry) => rule.test(entry.line));
    if (hit !== undefined) {
      findings.push({
        id: `security/${rule.id}`,
        severity: rule.severity,
        title: `Workflow change: ${rule.label}`,
        detail: `Matched in ${code(hit.path)}. Review before merging, CI changes run with repository credentials.`,
        files: [hit.path],
      });
    }
  }
  return findings;
}

const LINK_PATTERN = /\[[^\]]*\]\((https?:\/\/[^)\s]+)\)|(?<!\()\bhttps?:\/\/[^\s<>()"']+/g;

export function extractLinks(markdown: string): string[] {
  const links: string[] = [];
  let inFence = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const withoutInlineCode = line.replace(/`[^`]*`/g, '');
    for (const match of withoutInlineCode.matchAll(LINK_PATTERN)) {
      const url = (match[1] ?? match[0]).replace(/[.,;:!?]+$/, '');
      if (url !== '') links.push(url);
    }
  }
  return links;
}

const IGNORED_LINK_HOSTS = ['localhost', '127.0.0.1', 'example.com', 'example.org', '0.0.0.0'];

async function checkLinks(
  diff: ParsedDiff,
  config: PrGuardConfig,
  ctx: SecurityContext,
): Promise<DeadLink[]> {
  if (ctx.skipLinkCheck === true) return [];
  const fetchImpl = ctx.fetchImpl ?? fetch;

  const linksByFile = new Map<string, string[]>();
  for (const file of diff.files) {
    if (!/\.(md|mdx|markdown)$/i.test(file.path) || file.status === 'deleted') continue;
    const links = extractLinks(file.addedLines.join('\n')).filter((url) => {
      try {
        const host = new URL(url).hostname;
        return !IGNORED_LINK_HOSTS.some((ignored) => host === ignored || host.endsWith(`.${ignored}`));
      } catch {
        return false;
      }
    });
    if (links.length > 0) linksByFile.set(file.path, [...new Set(links)]);
  }

  const queue: { url: string; file: string }[] = [];
  for (const [file, links] of linksByFile) {
    for (const url of links) {
      if (queue.length >= config.security.maxLinks) break;
      queue.push({ url, file });
    }
  }

  const results: DeadLink[] = [];
  const concurrency = 3;
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < queue.length) {
      const entry = queue[cursor];
      cursor += 1;
      if (entry === undefined) return;
      const result = await probe(entry.url, config, fetchImpl);
      if (result !== null) results.push({ ...result, file: entry.file });
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return results;
}

async function probe(url: string, config: PrGuardConfig, fetchImpl: typeof fetch): Promise<Omit<DeadLink, 'file'> | null> {
  try {
    let response = await request(fetchImpl, url, {
      method: 'HEAD',
      timeoutMs: config.security.linkTimeoutMs,
      headers: { 'user-agent': 'pr-guard link checker (+https://github.com/QAQxiaoyu14/pr-guard)' },
    });
    if (response.status === 405 || response.status === 501) {
      response = await request(fetchImpl, url, {
        method: 'GET',
        timeoutMs: config.security.linkTimeoutMs,
        headers: { 'user-agent': 'pr-guard link checker (+https://github.com/QAQxiaoyu14/pr-guard)' },
      });
    }
    if (response.status >= 200 && response.status < 400) return null;
    // 401/403/429 mean "go away, bot", not "this page is gone".
    if ([401, 403, 429].includes(response.status)) return null;
    return { url, status: response.status, reason: `HTTP ${response.status}` };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/timeout|aborted/i.test(message)) return null;
    return { url, status: null, reason: message.slice(0, 120) };
  }
}

export async function checkSecurity(
  diff: ParsedDiff,
  config: PrGuardConfig,
  ctx: SecurityContext = {},
): Promise<SecurityReport> {
  const findings: Finding[] = [];

  if (config.security.secrets) findings.push(...scanSecrets(diff));
  findings.push(...scanBinaries(diff, config));
  findings.push(...(await scanLargeFiles(diff, config, ctx)));
  findings.push(...scanWorkflowChanges(diff));

  let deadLinks: DeadLink[] = [];
  let linkCheckRan = false;
  if (config.security.deadLinks) {
    deadLinks = await checkLinks(diff, config, ctx);
    linkCheckRan = !ctx.skipLinkCheck;
    if (deadLinks.length > 0) {
      findings.push({
        id: 'security/dead-links',
        severity: 'warn',
        title: `${pluralize(deadLinks.length, 'dead documentation link')}`,
        detail: deadLinks
          .slice(0, 5)
          .map((link) => `${code(link.url)} (${link.reason ?? 'unreachable'})`)
          .join(', '),
      });
    }
  }

  return { findings, deadLinks, linkCheckRan };
}

/** Exposed for tests: which rules exist, without touching the network. */
export const SECRET_RULE_IDS = SECRET_RULES.map((rule) => rule.id);

export function isBinaryDiffFile(file: DiffFile): boolean {
  return file.binary || isBinaryPath(file.path);
}
