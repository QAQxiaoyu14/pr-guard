import { describe, expect, it, vi } from 'vitest';
import { checkSecurity, extractLinks } from '../src/analyze/security.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { diffOf, filePatch, makeConfig } from './helpers.js';

const ids = (findings: { id: string }[]): string[] => findings.map((finding) => finding.id);

function fetchStub(handler: (url: string, init?: RequestInit) => Promise<Response> | Response): typeof fetch {
  return vi.fn(async (input: string, init?: RequestInit) => handler(String(input), init)) as unknown as typeof fetch;
}

const ok = (): Response => new Response(null, { status: 200 });
const notFound = (): Response => new Response('nope', { status: 404 });

describe('secret scanning', () => {
  it('detects a GitHub token in added lines', async () => {
    const patch = filePatch('src/config.ts', ['const token = "ghp_1a2b3c4d5e6f7g8h9i0j1k2l3m4n5o6p7q8r";']);
    const report = await checkSecurity(diffOf(patch), DEFAULT_CONFIG, { skipLinkCheck: true });
    expect(ids(report.findings)).toContain('security/secret/github-token');
    expect(report.findings.find((finding) => finding.id === 'security/secret/github-token')?.severity).toBe('error');
  });

  it('detects OpenAI, AWS and private key material', async () => {
    const patch = [
      filePatch('a.env', ['OPENAI_API_KEY=sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789']),
      filePatch('b.tf', ['access_key = "AKIA3XJ7QK2LMN4PQR5S"']),
      filePatch('c.pem', ['-----BEGIN RSA PRIVATE KEY-----']),
    ].join('\n');
    const report = await checkSecurity(diffOf(patch), DEFAULT_CONFIG, { skipLinkCheck: true });
    const found = ids(report.findings);
    expect(found).toContain('security/secret/openai-key');
    expect(found).toContain('security/secret/aws-access-key');
    expect(found).toContain('security/secret/private-key');
  });

  it('detects a high-entropy generic credential', async () => {
    const patch = filePatch('src/db.ts', ['const password = "Xk9mQ2pL7vR4tY8Zb3";']);
    const report = await checkSecurity(diffOf(patch), DEFAULT_CONFIG, { skipLinkCheck: true });
    expect(ids(report.findings)).toContain('security/secret/generic-credential');
  });

  it('ignores placeholders and environment lookups', async () => {
    const patch = filePatch('src/config.ts', [
      'const apiKey = "your_api_key_here_please_replace";',
      'const token = process.env.GITHUB_TOKEN;',
      'const secret = "<REDACTED>";',
    ]);
    const report = await checkSecurity(diffOf(patch), DEFAULT_CONFIG, { skipLinkCheck: true });
    expect(ids(report.findings).some((id) => id.startsWith('security/secret/'))).toBe(false);
  });

  it('can be switched off', async () => {
    const patch = filePatch('src/config.ts', ['const token = "ghp_1a2b3c4d5e6f7g8h9i0j1k2l3m4n5o6p7q8r";']);
    const config = makeConfig({ security: { secrets: false } });
    const report = await checkSecurity(diffOf(patch), config, { skipLinkCheck: true });
    expect(ids(report.findings).some((id) => id.startsWith('security/secret/'))).toBe(false);
  });
});

describe('binary and large files', () => {
  it('reports binary files', async () => {
    const patch = `diff --git a/docs/logo.png b/docs/logo.png
new file mode 100644
index 0000000..1111111
Binary files /dev/null and b/docs/logo.png differ
`;
    const report = await checkSecurity(diffOf(patch), DEFAULT_CONFIG, { skipLinkCheck: true });
    expect(ids(report.findings)).toContain('security/binary-files');
  });

  it('reports files above the byte limit', async () => {
    const patch = filePatch('assets/big.json', ['{"a":1}']);
    const report = await checkSecurity(diffOf(patch), DEFAULT_CONFIG, {
      skipLinkCheck: true,
      measureFileSize: async () => 4_000_000,
    });
    expect(ids(report.findings)).toContain('security/large-files');
    const finding = report.findings.find((item) => item.id === 'security/large-files');
    expect(finding?.detail).toContain('3.8 MB');
  });

  it('stays quiet for small files', async () => {
    const patch = filePatch('src/a.ts', ['const a = 1;']);
    const report = await checkSecurity(diffOf(patch), DEFAULT_CONFIG, {
      skipLinkCheck: true,
      measureFileSize: async () => 120,
    });
    expect(ids(report.findings)).not.toContain('security/large-files');
  });
});

describe('workflow changes', () => {
  it('flags the pwn-request pattern as blocking', async () => {
    const patch = `diff --git a/.github/workflows/pr.yml b/.github/workflows/pr.yml
--- a/.github/workflows/pr.yml
+++ b/.github/workflows/pr.yml
@@ -1,2 +1,6 @@
 name: pr
-on: pull_request
+on: pull_request_target
+      - uses: actions/checkout@v4
+        with:
+          ref: \${{ github.event.pull_request.head.sha }}
`;
    const report = await checkSecurity(diffOf(patch), DEFAULT_CONFIG, { skipLinkCheck: true });
    const finding = report.findings.find((item) => item.id === 'security/ci-pull-request-target');
    expect(finding?.severity).toBe('error');
  });

  it('flags untrusted interpolation into a script', async () => {
    const patch = `diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml
--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
@@ -1,2 +1,3 @@
 name: ci
+      - run: echo "\${{ github.event.pull_request.title }}"
`;
    const report = await checkSecurity(diffOf(patch), DEFAULT_CONFIG, { skipLinkCheck: true });
    expect(ids(report.findings)).toContain('security/ci-script-injection');
  });

  it('ignores workflows that only add a normal step', async () => {
    const patch = `diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml
--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
@@ -1,2 +1,3 @@
 name: ci
+      - run: npm test
`;
    const report = await checkSecurity(diffOf(patch), DEFAULT_CONFIG, { skipLinkCheck: true });
    expect(ids(report.findings).some((id) => id.startsWith('security/ci-'))).toBe(false);
  });
});

describe('dead links', () => {
  const markdownPatch = `diff --git a/docs/install.md b/docs/install.md
new file mode 100644
--- /dev/null
+++ b/docs/install.md
@@ -0,0 +1,3 @@
+# Install
+See [the guide](https://acme.dev/missing).
+Also https://acme.dev/ok
`;

  it('reports 404s only', async () => {
    const fetchImpl = fetchStub((url) => (url.includes('missing') ? notFound() : ok()));
    const report = await checkSecurity(diffOf(markdownPatch), DEFAULT_CONFIG, { fetchImpl });
    expect(report.linkCheckRan).toBe(true);
    expect(report.deadLinks).toHaveLength(1);
    expect(report.deadLinks[0]?.url).toBe('https://acme.dev/missing');
    expect(ids(report.findings)).toContain('security/dead-links');
  });

  it('ignores bot-blocking status codes', async () => {
    const fetchImpl = fetchStub(() => new Response(null, { status: 403 }));
    const report = await checkSecurity(diffOf(markdownPatch), DEFAULT_CONFIG, { fetchImpl });
    expect(report.deadLinks).toEqual([]);
  });

  it('falls back to GET when HEAD is rejected', async () => {
    const fetchImpl = fetchStub((_url, init) =>
      init?.method === 'HEAD' ? new Response(null, { status: 405 }) : ok(),
    );
    const report = await checkSecurity(diffOf(markdownPatch), DEFAULT_CONFIG, { fetchImpl });
    expect(report.deadLinks).toEqual([]);
  });

  it('reports unreachable hosts', async () => {
    const fetchImpl = fetchStub(() => Promise.reject(new Error('getaddrinfo ENOTFOUND acme.dev')));
    const report = await checkSecurity(diffOf(markdownPatch), DEFAULT_CONFIG, { fetchImpl });
    expect(report.deadLinks).toHaveLength(2);
    expect(report.deadLinks[0]?.status).toBeNull();
  });

  it('skips the network entirely when asked', async () => {
    const fetchImpl = fetchStub(() => notFound());
    const report = await checkSecurity(diffOf(markdownPatch), DEFAULT_CONFIG, { fetchImpl, skipLinkCheck: true });
    expect(report.linkCheckRan).toBe(false);
    expect(report.deadLinks).toEqual([]);
  });
});

describe('extractLinks', () => {
  it('finds markdown and bare links, ignoring code fences', () => {
    const markdown = [
      '[a](https://a.dev) and https://b.dev.',
      '```',
      'https://ignored.dev',
      '```',
      '`https://inline.dev` and [c](https://c.dev/x).',
    ].join('\n');
    expect(extractLinks(markdown)).toEqual(['https://a.dev', 'https://b.dev', 'https://c.dev/x']);
  });
});
