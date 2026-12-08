import type { GitHubFileInput } from './diff.js';
import { HttpError, request } from './utils/http.js';

/**
 * Minimal GitHub REST client built on fetch.
 *
 * Octokit would work, but pr-guard only needs six endpoints; keeping the client
 * dependency-free means the bundled action stays small and auditable.
 */

export interface GitHubClientOptions {
  token?: string;
  apiUrl?: string;
  userAgent?: string;
  fetchImpl?: typeof fetch;
}

export interface GitHubPullRequest {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  user: { login: string } | null;
  head: { sha: string };
  base: { sha: string; repo: { default_branch: string } | null };
}

export interface GitHubIssueComment {
  id: number;
  body?: string;
  user?: { login: string; type?: string } | null;
}

export interface UpsertResult {
  id: number;
  created: boolean;
  url?: string;
}

export interface RepoRef {
  owner: string;
  repo: string;
}

export function parseRepoSlug(slug: string): RepoRef {
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(slug.trim());
  if (match === null || match[1] === undefined || match[2] === undefined) {
    throw new Error(`invalid repository "${slug}", expected "owner/name"`);
  }
  return { owner: match[1], repo: match[2] };
}

const LABEL_META: Record<string, { color: string; description: string }> = {
  bug: { color: 'd73a4a', description: 'Something is broken' },
  feature: { color: '1d76db', description: 'New functionality' },
  docs: { color: '0075ca', description: 'Documentation only' },
  chore: { color: 'cfd3d7', description: 'Maintenance, tooling, dependencies' },
  'size:XS': { color: '0e8a16', description: 'Under 10 changed lines' },
  'size:S': { color: '94d3a2', description: '10-50 changed lines' },
  'size:M': { color: 'fbca04', description: '50-250 changed lines' },
  'size:L': { color: 'd93f0b', description: '250-1000 changed lines' },
  'size:XL': { color: 'b60205', description: 'Over 1000 changed lines' },
};

export class GitHubClient {
  private readonly token?: string;
  private readonly apiUrl: string;
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GitHubClientOptions = {}) {
    if (options.token !== undefined && options.token !== '') this.token = options.token;
    this.apiUrl = (options.apiUrl ?? process.env['GITHUB_API_URL'] ?? 'https://api.github.com').replace(/\/+$/, '');
    this.userAgent = options.userAgent ?? 'pr-guard';
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': this.userAgent,
      ...extra,
    };
    if (this.token !== undefined) headers.authorization = `Bearer ${this.token}`;
    return headers;
  }

  private async call<T>(path: string, init: { method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; body?: unknown } = {}): Promise<T> {
    const url = path.startsWith('http') ? path : `${this.apiUrl}${path}`;
    const response = await request(this.fetchImpl, url, {
      method: init.method ?? 'GET',
      headers: this.headers(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      timeoutMs: 30_000,
    });

    if (!response.ok) {
      const snippet = response.text.replace(/\s+/g, ' ').slice(0, 240);
      if (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0') {
        throw new HttpError(`GitHub rate limit exhausted; retry after ${response.headers.get('x-ratelimit-reset') ?? 'unknown'}`, 403, url);
      }
      throw new HttpError(`GitHub API ${response.status}: ${snippet}`, response.status, url);
    }
    if (response.text.trim() === '') return undefined as T;
    return JSON.parse(response.text) as T;
  }

  /** Follows `page` until a short page is returned. */
  private async paginate<T>(path: string, maxPages = 10): Promise<T[]> {
    const items: T[] = [];
    const separator = path.includes('?') ? '&' : '?';
    for (let page = 1; page <= maxPages; page += 1) {
      const batch = await this.call<T[]>(`${path}${separator}per_page=100&page=${page}`);
      items.push(...batch);
      if (batch.length < 100) break;
    }
    return items;
  }

  async getPullRequest(owner: string, repo: string, number: number): Promise<GitHubPullRequest> {
    return this.call<GitHubPullRequest>(`/repos/${owner}/${repo}/pulls/${number}`);
  }

  async listPullRequestFiles(owner: string, repo: string, number: number): Promise<GitHubFileInput[]> {
    return this.paginate<GitHubFileInput>(`/repos/${owner}/${repo}/pulls/${number}/files`);
  }

  async listComments(owner: string, repo: string, number: number): Promise<GitHubIssueComment[]> {
    return this.paginate<GitHubIssueComment>(`/repos/${owner}/${repo}/issues/${number}/comments`);
  }

  /**
   * Creates the report comment, or edits the previous one in place.
   * pr-guard must never produce a comment per push.
   */
  async upsertComment(
    owner: string,
    repo: string,
    number: number,
    body: string,
    marker: string,
  ): Promise<UpsertResult> {
    const comments = await this.listComments(owner, repo, number);
    const existing = comments.find((comment) => (comment.body ?? '').includes(marker));
    if (existing !== undefined) {
      const updated = await this.call<{ id: number; html_url?: string }>(
        `/repos/${owner}/${repo}/issues/comments/${existing.id}`,
        { method: 'PATCH', body: { body } },
      );
      return { id: updated.id, created: false, ...(updated.html_url !== undefined ? { url: updated.html_url } : {}) };
    }
    const created = await this.call<{ id: number; html_url?: string }>(
      `/repos/${owner}/${repo}/issues/${number}/comments`,
      { method: 'POST', body: { body } },
    );
    return { id: created.id, created: true, ...(created.html_url !== undefined ? { url: created.html_url } : {}) };
  }

  /** Creates any label that does not exist yet, so `addLabels` never silently drops one. */
  async ensureLabels(owner: string, repo: string, labels: readonly string[]): Promise<string[]> {
    const created: string[] = [];
    for (const name of labels) {
      const meta = LABEL_META[name] ?? { color: 'ededed', description: 'Added by pr-guard' };
      try {
        await this.call<unknown>(`/repos/${owner}/${repo}/labels`, {
          method: 'POST',
          body: { name, color: meta.color, description: meta.description },
        });
        created.push(name);
      } catch (error) {
        // 422 means the label already exists, which is the happy path.
        if (error instanceof HttpError && error.status === 422) continue;
        throw error;
      }
    }
    return created;
  }

  async addLabels(owner: string, repo: string, number: number, labels: readonly string[]): Promise<void> {
    if (labels.length === 0) return;
    await this.ensureLabels(owner, repo, labels);
    await this.call<unknown>(`/repos/${owner}/${repo}/issues/${number}/labels`, {
      method: 'POST',
      body: { labels: [...labels] },
    });
  }

  /** Real byte size of a file at `ref`, via the raw CDN. Returns null when unknown. */
  async getFileSize(owner: string, repo: string, path: string, ref: string): Promise<number | null> {
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    const url = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(ref)}/${encoded}`;
    try {
      const response = await request(this.fetchImpl, url, { method: 'HEAD', timeoutMs: 5000 });
      if (!response.ok) return null;
      const length = response.headers.get('content-length');
      if (length === null) return null;
      const size = Number.parseInt(length, 10);
      return Number.isFinite(size) ? size : null;
    } catch {
      return null;
    }
  }

  async getAuthenticatedLogin(): Promise<string | null> {
    try {
      const user = await this.call<{ login?: string }>('/user');
      return user.login ?? null;
    } catch {
      return null;
    }
  }
}
