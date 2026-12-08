<div align="center">

# pr-guard

**Triage incoming pull requests before you read them.**

One GitHub Action or one CLI command that summarises the diff, labels it,
checks it for the usual failure modes, and posts exactly one comment.

[![ci](https://github.com/QAQxiaoyu14/pr-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/QAQxiaoyu14/pr-guard/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)

</div>

---

## The problem

Open-source maintainers are drowning. A single popular repository can receive dozens of
pull requests a week, and a growing share of them are low-effort or machine-generated:
a 400-line diff with an empty description, a "comprehensive refactor" that touches six
unrelated directories, a documentation PR that rewrites every heading, or a patch that
quietly commits an API key.

Reviewing those costs the same attention as reviewing a real contribution, and the cost
lands on volunteers. What maintainers need is not another dashboard — it is a first pass:
**what does this change do, how big is it, does anything look wrong, and where should I
start reading?**

pr-guard is that first pass. It runs on every new pull request and leaves a single,
short comment on the PR. It never merges, never approves, and never blocks by default.

## What it does

| Output | Detail |
| --- | --- |
| **Summary** | One sentence describing the change, derived from the diff (optionally written by an LLM). |
| **Labels** | `bug` / `feature` / `docs` / `chore` plus `size:XS` … `size:XL`, created automatically if missing. |
| **Risk flags** | Empty description, large change without tests, unrelated files, likely AI-generated bulk PRs. |
| **Security scan** | Committed secrets, oversized files, binaries, dead documentation links, dangerous workflow changes. |
| **One comment** | A sticky comment that is *edited* on every push — never a comment per commit. |

## Install

### GitHub Action (one step)

```yaml
# .github/workflows/pr-guard.yml
name: pr-guard
on: pull_request
permissions:
  contents: read
  pull-requests: write
  issues: write
jobs:
  triage:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: QAQxiaoyu14/pr-guard@v0.1.0
```

That is the whole integration. With no API key it runs in **rules-only mode**: deterministic
heuristics, zero cost, no data leaves the runner except an optional HEAD request per
documentation link.

> **Pull requests from forks.** On the `pull_request` event GitHub hands the job a
> read-only token, so pr-guard can analyse the PR but cannot comment on it. If you accept
> contributions from forks, trigger on `pull_request_target` instead. That is safe for
> pr-guard specifically because it never checks out or executes pull-request code — it
> only reads the API and writes one comment. If a write is still refused, the job logs a
> warning and keeps the analysis.

To add a model-written summary, pass a key and pick a provider:

```yaml
      - uses: QAQxiaoyu14/pr-guard@v0.1.0
        env:
          OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
        with:
          provider: openai
          model: gpt-4o-mini
          fail-on: none
```

### CLI

Run the same pipeline locally, without GitHub:

```bash
# straight from the repository (no install, no registry needed)
npx github:QAQxiaoyu14/pr-guard analyze --diff changes.patch

# or from a checkout
npm install && npm run build
node dist/cli.js analyze --diff changes.patch --title "Add retry" --body "Closes #31"
```

```bash
# analyse a live pull request and post/update the comment
GITHUB_TOKEN=ghp_... npx github:QAQxiaoyu14/pr-guard analyze \
  --repo QAQxiaoyu14/pr-guard --pr 12 --comment --label

# machine-readable output for your own tooling
npx github:QAQxiaoyu14/pr-guard analyze --diff changes.patch --json > report.json
```

`pr-guard --help` lists every flag; `pr-guard providers` lists supported models;
`pr-guard config` prints the configuration that would actually be used.

> npm publishing is planned for v0.2.0. Until then `npx github:QAQxiaoyu14/pr-guard`
> clones the repository and runs the committed `dist/cli.js`, which needs no build step.

## Example

A well-formed pull request (rules mode, no key):

```markdown
### 🛡️ pr-guard

**Updates `src/http.ts` (+20/-6), adds `tests/http.test.ts` (+18/-0) and updates `README.md` (+6/-0).**

`feature` `size:S` · 🟢 risk **low** · 3 files · +44/-6

**Review focus**
- Start with `src/http.ts` (+20/-6).
- Tests: `tests/http.test.ts`.
- Docs: `README.md`.

✅ No flags — description, size and diff look reasonable.
```

A pull request that deserves a second look:

```markdown
**Updates `src/api/client.ts` (+2/-1), adds `tmp/debug.log` (+2/-0) … Spread across 4 areas.**

`feature` `size:XS` · 🔴 risk **high** · 4 files · +6/-1

<details><summary>❌ 5 flags — 1 blocking, 3 warnings, 1 note</summary>

- ❌ **Possible OpenAI API key committed** Pattern match `sk-p…Mn (40 chars)`. Remove the value, rotate it, and purge it from history before merging. — `src/api/client.ts`
- ⚠️ **Looks like a bulk AI-generated PR (score 80/100)** mentions an AI model or "AI-generated"; 9 marketing buzzwords; generic title with no scope.
- ⚠️ **1 file looks accidentally committed** These are usually temporary artifacts. — `tmp/debug.log`
- ⚠️ **Change spans 4 unrelated areas** Touched: `db`, `src/api`, `src/cli`, `tmp`.
- ℹ️ **No linked issue** Ask for `Fixes #123` so the change can be traced later.

</details>
```

The full comment is capped at six visible findings and always collapsed behind
`<details>`, so a busy PR thread stays readable.

## What it checks

| Check | Finding id | Severity |
| --- | --- | --- |
| Empty description (after stripping the issue template) | `quality/empty-description` | warn |
| Large source change with no test file | `quality/no-tests` | warn |
| Diff spread over unrelated directories | `quality/unrelated-files` | warn |
| Accidentally committed scratch files (`tmp/`, `*.log`, `node_modules/`) | `quality/scratch-files` | warn |
| Tests deleted or gutted | `quality/tests-removed` | warn |
| Likely bulk AI-generated PR (buzzwords, generic title, claimed tests) | `quality/ai-slop` | warn |
| Committed credentials (AWS, GitHub, OpenAI, Anthropic, Slack, Stripe, JWT, private keys) | `security/secret/*` | **error** |
| `pull_request_target` + PR-head checkout (pwn request) | `security/ci-pull-request-target` | **error** |
| Untrusted `github.event.pull_request.*` interpolated into `run:` | `security/ci-script-injection` | **error** |
| Files above the size limit | `security/large-files` | warn |
| Binary blobs | `security/binary-files` | info |
| Dead links in changed markdown | `security/dead-links` | warn |
| New TODO/FIXME, commented-out code, whitespace-only changes, missing issue link | `quality/*` | info |

Severity matters: only `error` findings fail a build when `fail-on: error` is set.
Rules mode is intentionally conservative — pr-guard flags, humans decide.

## Configuration

Everything is optional. Drop a `.pr-guard.yml` in the repository root:

```yaml
model:
  provider: deepseek        # rules | openai | deepseek | grok | ollama
  model: deepseek-chat
  maxDiffChars: 24000

sizing:                     # changed lines (additions + deletions)
  xs: 10
  s: 50
  m: 250
  l: 1000

labels:
  category: true
  size: true
  sizePrefix: size
  map:                      # extra labels per category
    bug: [needs-triage]

quality:
  emptyBodyChars: 20
  requireTestsAbove: 100
  maxAreas: 3
  aiSlopThreshold: 60

security:
  secrets: true
  largeFiles: true
  maxFileBytes: 1000000
  binaryFiles: true
  deadLinks: true
  maxLinks: 12

exclude:                    # ignored before any analysis
  - '**/node_modules/**'
  - '**/dist/**'
  - 'vendor/**'

failOn: none                # none | warn | error
```

Full reference: [docs/configuration.md](docs/configuration.md).

## Providers

pr-guard talks to any OpenAI-compatible `/chat/completions` endpoint, so switching
providers is a config change, not a code change.

| Provider | `provider` | Key (env) | Default model | Cost |
| --- | --- | --- | --- | --- |
| None | `rules` (default) | — | — | free, offline |
| OpenAI | `openai` | `OPENAI_API_KEY` | `gpt-4o-mini` | paid |
| DeepSeek | `deepseek` | `DEEPSEEK_API_KEY` | `deepseek-chat` | paid, low |
| xAI Grok | `grok` | `GROK_API_KEY` / `XAI_API_KEY` | `grok-3-mini` | paid |
| Ollama (local) | `ollama` | none | `qwen2.5-coder:7b` | free, local |

- If no key is present, pr-guard silently stays in rules mode — it never fails a job
  because a key is missing.
- If the model call fails (timeout, 500, malformed JSON), pr-guard logs a warning,
  falls back to the rule-based summary and still posts the comment.
- Model names move fast: override `model` with whatever your provider currently
  recommends. See [docs/providers.md](docs/providers.md).

## Support matrix

**Runtime and platform**

| | Supported |
| --- | --- |
| Node.js | 20, 22 (CI runs both) |
| Runners | `ubuntu-latest`, `macos-latest`, `windows-latest` (no native deps) |
| GitHub events | `pull_request`, `pull_request_target` (skips anything else) |
| Diff sources | GitHub REST `pulls/{n}/files`, `git diff` files, `git diff` on stdin |
| Comment behaviour | create once, then edit in place |
| Offline use | yes, in rules mode |

**Capability × provider**

| Capability | rules | openai | deepseek | grok | ollama |
| --- | :---: | :---: | :---: | :---: | :---: |
| Category + size labels | ✅ | ✅ | ✅ | ✅ | ✅ |
| Quality flags | ✅ | ✅ | ✅ | ✅ | ✅ |
| Security scan | ✅ | ✅ | ✅ | ✅ | ✅ |
| Diff-based summary | ✅ | ✅ | ✅ | ✅ | ✅ |
| Natural-language summary, review focus, risks | — | ✅ | ✅ | ✅ | ✅ |
| No API key required | ✅ | — | — | — | ✅ |
| Works fully offline | ✅ | — | — | — | local |

Labels, findings and severities are identical across all six modes — a model only adds
prose on top of the deterministic result.

## How it decides

Labels are rule-based so they are reproducible and explainable — the same diff always
gets the same labels, with or without a model. The model is only allowed to write prose
(summary, review focus, risks) and never overrides a rule-based label.

Category, in order:

1. No source files touched → `docs` if documentation dominates, otherwise `chore`.
2. Title or description talks about a defect (`fix`, `crash`, `regression`, `steps to reproduce`) → `bug`.
3. Title suggests maintenance (`refactor`, `bump`, `deps`, `lint`, `typo`) → `chore`.
4. Title suggests new functionality, or new source files were added → `feature`.
5. Nothing matched → `feature`, marked as a low-confidence default in `--json` output.

Size by changed lines: `XS` ≤ 10, `S` ≤ 50, `M` ≤ 250, `L` ≤ 1000, `XL` > 1000.

Risk is a score: each `error` weighs 3, each `warn` weighs 1, `L`/`XL` add 1/2.
Score 1–3 → medium, 4+ → high.

Details: [docs/architecture.md](docs/architecture.md).

## Cost and privacy

- **Rules mode sends nothing anywhere.** The only network call is an optional `HEAD`
  request per external link found in changed markdown, and that can be disabled with
  `security.deadLinks: false` or `--no-link-check`.
- **Model mode** sends the PR title, description (truncated to 2 000 chars), the file
  list and up to `maxDiffChars` of diff text to the provider you chose. Nothing else —
  no repository contents, no tokens, no history.
- **Token usage** stays small: ~1–6k input tokens for a typical PR, one short completion.

## Using it as a library

```ts
import { analyzePullRequest, parseUnifiedDiff, renderComment, DEFAULT_CONFIG } from 'pr-guard';

const diff = parseUnifiedDiff(await readFile('changes.patch', 'utf8'));
const result = await analyzePullRequest({
  pullRequest: { owner: 'acme', repo: 'widget', number: 1, title: 'Add cache', body: '', author: 'me', headSha: 'abc', url: '' },
  diff,
  config: DEFAULT_CONFIG,
});

console.log(result.labels, result.risk, result.findings);
console.log(renderComment(result));
```

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Analysis completed (and no finding reached `failOn`). |
| `1` | `failOn` threshold reached — useful as a CI gate. |
| `2` | Usage or configuration error (bad flag, invalid `.pr-guard.yml`). |
| `3` | Runtime error (GitHub API, unreadable file). |

## Development

```bash
npm ci                 # install (Node >= 20)
npm run typecheck      # tsc --noEmit, strict
npm test               # 137 unit tests, no network
npm run build          # bundles dist/index.cjs, dist/cli.js, dist/core.js
npm run test:e2e       # runs the bundled Action against a mock GitHub API
npm run verify         # typecheck + test + build + e2e
```

`dist/` is committed on purpose: the Action and `npx` path must work without a build
step. CI fails if `dist/` is stale.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the layout and the conventions used in
analysers, and [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## Roadmap

- [ ] `v0.2.0` — publish to npm, `--fix-labels` to remove stale pr-guard labels
- [ ] Duplicate-PR detection (same files, same author, near-identical description)
- [ ] Per-repository label rules (`labels.rules` in `.pr-guard.yml`)
- [ ] SARIF output so security findings show up in the code scanning tab
- [ ] Summaries for very large diffs via per-file chunking

## License

[MIT](LICENSE) © pr-guard contributors
