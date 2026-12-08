#!/usr/bin/env node
/**
 * End-to-end smoke test for the bundled Action.
 *
 * Starts a mock GitHub API, runs `dist/index.cjs` exactly the way the runner
 * would (event payload + env), and asserts the observable effects. No network,
 * no token, no GitHub account.
 *
 * Two scenarios are covered:
 *   1. happy path — one comment, labels applied, secret detected;
 *   2. read-only token (fork PR) — analysis still succeeds, the action warns
 *      instead of failing.
 *
 *   npm run build && node scripts/smoke-action.mjs
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PATCH_SRC = `@@ -1,3 +1,6 @@
 export function get() {
-  return fetch(url);
+  const key = "sk-proj-Q7mZ2pLw9RtX4vNb8KcY1sDf6GhJ3kMn";
+  return fetch(url, { headers: { authorization: key } });
 }
`;

const FILES = [
  { filename: 'src/http.ts', status: 'modified', additions: 2, deletions: 1, changes: 3, patch: PATCH_SRC },
  { filename: 'README.md', status: 'modified', additions: 1, deletions: 0, changes: 1, patch: '@@ -1 +1,2 @@\n # widget\n+Retries.\n' },
  { filename: 'docs/logo.png', status: 'added', additions: 0, deletions: 0, changes: 0 },
];

function createMockGitHub(forbidWrites) {
  const state = { comments: [], labels: [], issuesLabels: [] };

  const readBody = (req) =>
    new Promise((resolve) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => resolve(raw === '' ? {} : JSON.parse(raw)));
    });

  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (url.pathname === '/repos/acme/widget/pulls/1') {
      return send(200, {
        number: 1,
        title: 'Fix crash when the server returns 502',
        body: '',
        html_url: 'https://github.com/acme/widget/pull/1',
        user: { login: 'octocat' },
        head: { sha: 'headsha' },
        base: { sha: 'basesha', repo: { default_branch: 'main' } },
      });
    }
    if (url.pathname === '/repos/acme/widget/pulls/1/files') return send(200, FILES);
    if (url.pathname === '/repos/acme/widget/issues/1/comments') {
      if (req.method === 'GET') return send(200, state.comments);
      if (forbidWrites) return send(403, { message: 'Resource not accessible by integration' });
      return readBody(req).then((body) => {
        const comment = {
          id: 501,
          body: body.body,
          html_url: 'https://github.com/acme/widget/pull/1#issuecomment-501',
        };
        state.comments.push(comment);
        return send(201, comment);
      });
    }
    if (url.pathname === '/repos/acme/widget/labels') {
      if (forbidWrites) return send(403, { message: 'Resource not accessible by integration' });
      return readBody(req).then((body) => {
        state.labels.push(body.name);
        return send(201, body);
      });
    }
    if (url.pathname === '/repos/acme/widget/issues/1/labels') {
      if (forbidWrites) return send(403, { message: 'Resource not accessible by integration' });
      return readBody(req).then((body) => {
        state.issuesLabels = body.labels;
        return send(200, []);
      });
    }
    return send(404, { message: `unhandled ${req.method} ${url.pathname}` });
  });

  return { server, state };
}

async function runScenario({ forbidWrites }) {
  const { server, state } = createMockGitHub(forbidWrites);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const dir = await mkdtemp(join(tmpdir(), 'pr-guard-smoke-'));
  const eventPath = join(dir, 'event.json');
  const summaryPath = join(dir, 'summary.md');
  const outputPath = join(dir, 'output.txt');
  await writeFile(
    eventPath,
    JSON.stringify({ pull_request: { number: 1 }, repository: { full_name: 'acme/widget' } }),
  );
  // The runner always creates these two files for @actions/core to append to.
  await writeFile(summaryPath, '');
  await writeFile(outputPath, '');

  const child = spawn(process.execPath, ['dist/index.cjs'], {
    env: {
      PATH: process.env.PATH,
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REPOSITORY: 'acme/widget',
      GITHUB_API_URL: `http://127.0.0.1:${port}`,
      GITHUB_TOKEN: 'test-token',
      GITHUB_STEP_SUMMARY: summaryPath,
      GITHUB_OUTPUT: outputPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });

  const code = await new Promise((resolve) => child.on('close', resolve));
  server.close();
  await rm(dir, { recursive: true, force: true });

  return { code, output, state };
}

const failures = [];

const happy = await runScenario({ forbidWrites: false });
if (happy.code !== 0) failures.push(`[happy] action exited with ${happy.code}`);
if (happy.state.comments.length !== 1) failures.push(`[happy] expected 1 comment, got ${happy.state.comments.length}`);
const comment = happy.state.comments[0]?.body ?? '';
for (const expected of ['<!-- pr-guard:report -->', 'Possible OpenAI API key committed', 'risk **high**', '`bug`']) {
  if (!comment.includes(expected)) failures.push(`[happy] comment is missing: ${expected}`);
}
if (!happy.state.issuesLabels.includes('bug')) {
  failures.push(`[happy] labels not applied: ${JSON.stringify(happy.state.issuesLabels)}`);
}
if (!happy.state.issuesLabels.some((label) => label.startsWith('size:'))) {
  failures.push('[happy] size label missing');
}

const readOnly = await runScenario({ forbidWrites: true });
if (readOnly.code !== 0) failures.push(`[read-only] action should not fail, exited with ${readOnly.code}`);
if (!readOnly.output.includes('could not post the comment')) {
  failures.push('[read-only] missing warning about the read-only token');
}
if (!readOnly.output.includes('pull_request_target')) {
  failures.push('[read-only] warning should suggest pull_request_target');
}

if (failures.length > 0) {
  console.error('smoke test failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  console.error(`\n--- action output ---\n${happy.output}\n${readOnly.output}`);
  process.exit(1);
}

console.log('smoke test ok');
console.log(`  happy path: 1 comment, labels ${happy.state.issuesLabels.join(', ')}, secret detected`);
console.log('  read-only token: analysis succeeded, comment failure downgraded to a warning');
