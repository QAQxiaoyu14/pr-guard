/** Small, dependency-free text helpers shared by the analysers. */

/** Removes HTML comments, which is where GitHub issue templates hide their boilerplate. */
export function stripHtmlComments(input: string): string {
  return input.replace(/<!--[\s\S]*?-->/g, ' ');
}

/**
 * Collapses a PR body into the text a maintainer actually wrote:
 * comments, checkboxes, headings and "none" placeholders are dropped.
 */
export function normalizeBody(body: string): string {
  return stripHtmlComments(body)
    .replace(/^\s*[-*]\s*\[[ xX]\]\s*/gm, '')
    .replace(/^\s*#+\s*/gm, '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** True when the body is empty or only contains placeholders such as `_No response_`. */
export function isPlaceholderBody(body: string, minChars: number): boolean {
  const normalized = normalizeBody(body)
    .replace(/[_*`~>-]/g, '')
    .replace(/no response|none|n\/a|nothing|todo/gi, '')
    .replace(/\s+/g, '');
  return normalized.length < minChars;
}

/** Truncates on a word boundary when possible, always within `max` characters. */
export function truncate(input: string, max: number, suffix = '…'): string {
  if (max <= 0) return '';
  if (input.length <= max) return input;
  const slice = input.slice(0, Math.max(0, max - suffix.length));
  const lastBreak = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf(' '));
  const cut = lastBreak > slice.length * 0.6 ? slice.slice(0, lastBreak) : slice;
  return `${cut.trimEnd()}${suffix}`;
}

/** Shannon entropy in bits per character. Used to tell real secrets from `your-key-here`. */
export function shannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const char of value) {
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

const EMOJI_PATTERN =
  /[\u{1F300}-\u{1FAFF}\u{1F000}-\u{1F2FF}\u{2600}-\u{27BF}\u{FE0F}\u{2705}\u{274C}]/gu;

export function countEmojis(input: string): number {
  return input.match(EMOJI_PATTERN)?.length ?? 0;
}

export function wordCount(input: string): number {
  const trimmed = input.trim();
  if (trimmed === '') return 0;
  return trimmed.split(/\s+/).length;
}

/** First non-empty line, without list markers. */
export function firstLine(input: string): string {
  for (const line of input.split('\n')) {
    const cleaned = line.replace(/^\s*[-*>#]+\s*/, '').trim();
    if (cleaned !== '') return cleaned;
  }
  return '';
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** `+12/−3` style stat used in summaries. */
export function formatDelta(additions: number, deletions: number): string {
  return `+${additions}/-${deletions}`;
}

export function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Backtick-quotes a path for markdown, escaping nothing else. */
export function code(value: string): string {
  return value.includes('`') ? `\`\`${value}\`\`` : `\`${value}\``;
}
