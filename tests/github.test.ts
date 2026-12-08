import { describe, expect, it, vi } from 'vitest';
import { GitHubClient, parseRepoSlug } from '../src/github.js';

type Handler = (url: string, init?: RequestInit) => Response;

function clientWith(handler: Handler): { client: GitHubClient; calls: [string, RequestInit | undefined][] } {
  const calls: [string, RequestInit | undefined][] = [];
  const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    calls.push([url, init]);
    return handler(url, init);
  });
  return {
    client: new GitHubClient({ token: 'ghs_test', fetchImpl: fetchImpl as unknown as typeof fetch }),
    calls,
  };
}

const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

describe('parseRepoSlug', () => {
  it('splits owner and name', () => {
    expect(parseRepoSlug('QAQxiaoyu14/pr-guard')).toEqual({ owner: 'QAQxiaoyu14', repo: 'pr-guard' });
  });

  it('rejects malformed slugs', () => {
    expect(() => parseRepoSlug('pr-guard')).toThrow(/owner\/name/);
    expect(() => parseRepoSlug('a/b/c')).toThrow(/owner\/name/);
  });
});

describe('GitHubClient', () => {
  it('sends auth and API version headers', async () => {
    const { client, calls } = clientWith(() => json({ number: 1, title: 't', body: null, html_url: 'u', user: { login: 'x' }, head: { sha: 's' }, base: { sha: 'b', repo: null } }));
    await client.getPullRequest('acme', 'widget', 1);
    const headers = (calls[0]?.[1]?.headers ?? {}) as Record<string, string>;
    expect(headers.authorization).toBe('Bearer ghs_test');
    expect(headers['x-github-api-version']).toBe('2022-11-28');
    expect(calls[0]?.[0]).toBe('https://api.github.com/repos/acme/widget/pulls/1');
  });

  it('paginates the files endpoint', async () => {
    const page1 = Array.from({ length: 100 }, (_, index) => ({
      filename: `f${index}.ts`,
      status: 'modified',
      additions: 1,
      deletions: 0,
      changes: 1,
      patch: '@@ -1 +1 @@\n-a\n+b',
    }));
    const { client, calls } = clientWith((url) => {
      const page = Number(new URL(url).searchParams.get('page'));
      return json(page === 1 ? page1 : page1.slice(0, 3));
    });
    const files = await client.listPullRequestFiles('acme', 'widget', 7);
    expect(files).toHaveLength(103);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.[0]).toContain('page=2');
  });

  it('updates an existing comment instead of posting a new one', async () => {
    const { client, calls } = clientWith((url, init) => {
      if (url.endsWith('/comments?per_page=100&page=1')) {
        return json([{ id: 5, body: 'old\n<!-- pr-guard:report -->' }]);
      }
      if (init?.method === 'PATCH') return json({ id: 5, html_url: 'https://example/5' });
      return json({}, 500);
    });
    const result = await client.upsertComment('acme', 'widget', 7, 'new body', '<!-- pr-guard:report -->');
    expect(result).toEqual({ id: 5, created: false, url: 'https://example/5' });
    const patchCall = calls.find(([, init]) => init?.method === 'PATCH');
    expect(patchCall?.[0]).toBe('https://api.github.com/repos/acme/widget/issues/comments/5');
    expect(calls.some(([url, init]) => url.endsWith('/issues/7/comments') && init?.method === 'POST')).toBe(false);
  });

  it('creates the comment when none exists', async () => {
    const { client, calls } = clientWith((url, init) => {
      if (url.includes('/comments?per_page=100&page=1')) return json([{ id: 1, body: 'unrelated' }]);
      if (init?.method === 'POST') return json({ id: 9, html_url: 'https://example/9' });
      return json({}, 500);
    });
    const result = await client.upsertComment('acme', 'widget', 7, 'body', '<!-- pr-guard:report -->');
    expect(result.created).toBe(true);
    expect(calls.some(([url]) => url.endsWith('/repos/acme/widget/issues/7/comments'))).toBe(true);
  });

  it('creates missing labels and tolerates existing ones', async () => {
    const { client, calls } = clientWith((url, init) => {
      if (url.endsWith('/labels') && init?.method === 'POST') {
        const name = JSON.parse(String(init.body)).name as string;
        return name === 'bug' ? json({}, 422) : json({ name }, 201);
      }
      if (init?.method === 'POST') return json([]);
      return json({}, 500);
    });
    await client.addLabels('acme', 'widget', 7, ['bug', 'size:S']);
    const labelCreates = calls.filter(([url]) => url.endsWith('/repos/acme/widget/labels'));
    expect(labelCreates).toHaveLength(2);
    const issueCall = calls.find(([url]) => url.endsWith('/issues/7/labels'));
    expect(JSON.parse(String(issueCall?.[1]?.body))).toEqual({ labels: ['bug', 'size:S'] });
  });

  it('surfaces a rate-limit message', async () => {
    const { client } = clientWith(
      () =>
        new Response('{"message":"API rate limit exceeded"}', {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700000000' },
        }),
    );
    await expect(client.getPullRequest('acme', 'widget', 1)).rejects.toThrow(/rate limit/);
  });

  it('reads file sizes from the raw CDN', async () => {
    const { client, calls } = clientWith(
      () => new Response(null, { status: 200, headers: { 'content-length': '2048' } }),
    );
    const size = await client.getFileSize('acme', 'widget', 'docs/a b.md', 'abc123');
    expect(size).toBe(2048);
    expect(calls[0]?.[0]).toBe('https://raw.githubusercontent.com/acme/widget/abc123/docs/a%20b.md');
    expect(calls[0]?.[1]?.method).toBe('HEAD');
  });

  it('returns null when the file size is unknown', async () => {
    const { client } = clientWith(() => new Response(null, { status: 404 }));
    expect(await client.getFileSize('acme', 'widget', 'x.ts', 'abc')).toBeNull();
  });
});
