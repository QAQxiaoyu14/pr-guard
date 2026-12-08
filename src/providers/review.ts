import type { Category, DiffFile, ModelConfig, ParsedDiff, PullRequestInput } from '../types.js';
import { chatCompletion, PROVIDERS, type ChatMessage } from './index.js';
import { normalizeBody, truncate } from '../utils/text.js';

export interface LlmReview {
  summary: string;
  reviewFocus: string[];
  risks: string[];
  category?: Category;
  confidence?: number;
}

export interface LlmOutcome {
  ok: boolean;
  review?: LlmReview;
  engine: string;
  error?: string;
}

const CATEGORIES: readonly Category[] = ['bug', 'feature', 'docs', 'chore'];

const SYSTEM_PROMPT = [
  'You are pr-guard, a meticulous assistant for open-source maintainers.',
  'You read a unified diff and write short, factual review notes.',
  'Rules:',
  '- Answer with JSON only. No prose, no markdown fences.',
  '- Never mention a file, function, dependency or behaviour that is not visible in the diff.',
  '- "summary": one sentence, max 220 characters, plain English, starts with a verb.',
  '- "review_focus": 1 to 4 short bullets naming what a reviewer must check first.',
  '- "risks": 0 to 3 concrete risks (breaking change, missing validation, performance, security). No generic advice.',
  '- "category": one of bug, feature, docs, chore.',
  '- "confidence": number between 0 and 1.',
  '- If the diff is truncated, say so in the first review_focus bullet.',
].join('\n');

const RESPONSE_SHAPE = JSON.stringify({
  summary: 'Adds a retry loop to the HTTP client and covers the 5xx path with tests.',
  review_focus: ['src/http.ts: retry backoff changes error propagation'],
  risks: ['Retries can double the request count on 429'],
  category: 'feature',
  confidence: 0.8,
});

function describeFile(file: DiffFile): string {
  const status = file.status === 'modified' ? '' : ` [${file.status}]`;
  return `- ${file.path} (+${file.additions}/-${file.deletions})${status}`;
}

export function buildUserPrompt(pullRequest: PullRequestInput, diff: ParsedDiff, maxDiffChars: number): string {
  const body = normalizeBody(pullRequest.body);
  const fileList = diff.files.map(describeFile).join('\n');
  const chunks: string[] = [];
  let budget = maxDiffChars;
  let truncated = false;

  for (const file of diff.files) {
    if (budget <= 0) {
      truncated = true;
      break;
    }
    if (file.binary) continue;
    const header = `--- ${file.path}\n`;
    const bodyText = file.patch === '' ? '(no text patch available)\n' : file.patch;
    const piece = header + bodyText;
    if (piece.length > budget) {
      chunks.push(piece.slice(0, budget));
      budget = 0;
      truncated = true;
      break;
    }
    chunks.push(piece);
    budget -= piece.length;
  }

  const diffText = chunks.join('\n');
  return [
    `Title: ${truncate(pullRequest.title, 300)}`,
    `Author: ${pullRequest.author}`,
    `Description:\n${body === '' ? '(empty)' : truncate(body, 2000)}`,
    '',
    `Files changed (${diff.files.length}, +${diff.additions}/-${diff.deletions}):`,
    fileList,
    '',
    truncated ? `Diff (truncated to ${maxDiffChars} characters):` : 'Diff:',
    diffText,
    '',
    'Reply with JSON matching this shape:',
    RESPONSE_SHAPE,
  ].join('\n');
}

/** Pulls the first JSON object out of a model reply, tolerating fences and trailing commas. */
export function extractJson(raw: string): unknown {
  const withoutFences = raw.replace(/```(?:json)?/gi, '').trim();
  const start = withoutFences.indexOf('{');
  const end = withoutFences.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('no JSON object in response');
  const candidate = withoutFences.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(candidate);
}

function asStringArray(value: unknown, max: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => truncate(item.replace(/\s+/g, ' ').trim(), maxLength))
    .filter((item) => item !== '')
    .slice(0, max);
}

export function parseReview(raw: string): LlmReview {
  const parsed = extractJson(raw);
  if (typeof parsed !== 'object' || parsed === null) throw new Error('response is not an object');
  const record = parsed as Record<string, unknown>;

  const summary = typeof record['summary'] === 'string' ? record['summary'].replace(/\s+/g, ' ').trim() : '';
  if (summary === '') throw new Error('missing "summary"');

  const reviewFocus = asStringArray(record['review_focus'] ?? record['reviewFocus'], 4, 200);
  const risks = asStringArray(record['risks'], 3, 200);
  const categoryRaw = typeof record['category'] === 'string' ? record['category'].toLowerCase() : '';
  const category = CATEGORIES.find((item) => item === categoryRaw);
  const confidenceRaw = typeof record['confidence'] === 'number' ? record['confidence'] : undefined;

  const review: LlmReview = {
    summary: truncate(summary, 300),
    reviewFocus,
    risks,
  };
  if (category !== undefined) review.category = category;
  if (confidenceRaw !== undefined) review.confidence = Math.min(1, Math.max(0, confidenceRaw));
  return review;
}

export interface ReviewInput {
  pullRequest: PullRequestInput;
  diff: ParsedDiff;
  config: ModelConfig;
  fetchImpl?: typeof fetch;
}

/**
 * Calls the configured model and never throws: a failure downgrades to the
 * rule-based summary and is reported as a warning instead.
 */
export async function reviewWithModel(input: ReviewInput): Promise<LlmOutcome> {
  const { pullRequest, diff, config, fetchImpl } = input;
  const engine = `${config.provider}:${config.model}`;
  if (config.provider === 'rules') return { ok: false, engine: 'rules', error: 'no provider configured' };

  const defaults = PROVIDERS[config.provider];
  if (defaults.requiresKey && (config.apiKey === undefined || config.apiKey === '')) {
    return { ok: false, engine, error: `missing ${defaults.apiKeyEnv ?? 'API key'}` };
  }

  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: buildUserPrompt(pullRequest, diff, config.maxDiffChars) },
  ];

  try {
    const raw = await chatCompletion({ config, messages, ...(fetchImpl !== undefined ? { fetchImpl } : {}) });
    return { ok: true, review: parseReview(raw), engine };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, engine, error: message };
  }
}
