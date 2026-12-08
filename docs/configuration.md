# Configuration

pr-guard reads `.pr-guard.yml` (or `.pr-guard.yaml`, `pr-guard.yml`, `pr-guard.yaml`)
from the repository root. In the Action, `config-path` overrides the location; in the
CLI, `--config <path>` does.

Everything is optional. Unknown sections and unknown keys are rejected with an error
instead of being silently ignored — a typo in a config file should not quietly turn a
check off.

## Full reference

### `model`

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `provider` | `rules` \| `openai` \| `deepseek` \| `grok` \| `ollama` | `rules` | Model backend. `rules` never makes a network call. |
| `model` | string | provider default | Model id. Required when `provider` is not `rules`. |
| `baseUrl` | string | provider default | Override the OpenAI-compatible base URL (proxy or gateway). |
| `apiKey` | string | from env | Prefer the environment variable (`OPENAI_API_KEY`, …) over writing a key here. |
| `maxDiffChars` | number | `24000` | Upper bound of diff text sent to the model. |
| `temperature` | number | `0.1` | Sampling temperature. |
| `timeoutMs` | number | `60000` | Hard timeout for the completion request. |
| `maxOutputTokens` | number | `700` | Completion budget; the JSON answer is short by design. |

### `sizing`

Changed lines = additions + deletions across the whole PR, after `exclude`.

| Key | Default | Meaning |
| --- | --- | --- |
| `xs` | `10` | ≤ 10 lines → `size:XS` |
| `s` | `50` | ≤ 50 → `size:S` |
| `m` | `250` | ≤ 250 → `size:M` |
| `l` | `1000` | ≤ 1000 → `size:L`, above → `size:XL` |

Values must be strictly increasing.

### `labels`

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `category` | boolean | `true` | Apply `bug` / `feature` / `docs` / `chore`. |
| `size` | boolean | `true` | Apply the size label. |
| `sizePrefix` | string | `size` | `size` → `size:M`; use an empty string for bare `M`. |
| `map` | object | `{}` | Extra labels per category, e.g. `bug: [needs-triage]`. |

Missing labels are created with a colour and description before being applied.

### `comment`

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | Post/update the sticky comment. |
| `marker` | string | `<!-- pr-guard:report -->` | Hidden marker used to find the previous comment. |
| `footer` | boolean | `true` | Show the version/engine footer line. |

### `quality`

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `emptyBodyChars` | number | `20` | Body length below which the description counts as empty, after removing the template. |
| `largeFileLines` | number | `800` | Changed lines in a single file that trigger `quality/large-single-file`. |
| `requireTestsAbove` | number | `100` | Source lines changed above which a test file is expected. |
| `maxAreas` | number | `3` | Distinct top-level areas allowed before `quality/unrelated-files`. |
| `aiSlopThreshold` | number | `60` | AI-slop score (0–100) that triggers `quality/ai-slop`. |

### `security`

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `secrets` | boolean | `true` | Scan added lines for credentials. |
| `largeFiles` | boolean | `true` | Measure file sizes and flag those above `maxFileBytes`. |
| `maxFileBytes` | number | `1000000` | 1 MB. |
| `binaryFiles` | boolean | `true` | Report binary blobs in the diff. |
| `deadLinks` | boolean | `true` | Check external links added to markdown files. |
| `maxLinks` | number | `12` | Upper bound of links probed per run. |
| `linkTimeoutMs` | number | `5000` | Timeout per link. |

The link check uses `HEAD`, falls back to `GET` on 405/501, ignores `401/403/429`
(bot blocking, not a dead page) and never fails the run on a network error.

### `exclude`

A list of globs, matched against repo-relative paths before any analysis. Excluded
files do not count towards size, labels or findings.

```yaml
exclude:
  - '**/node_modules/**'
  - 'vendor/**'
  - 'docs/generated/**'
  - '*.snap'
```

### `failOn`

`none` (default) | `warn` | `error`.

- `none` — always exit `0`; the comment is informational.
- `warn` — fail when any `warn` or `error` finding exists.
- `error` — fail only on blocking findings (secrets, dangerous workflow changes).

## Environment variables

| Variable | Used by | Purpose |
| --- | --- | --- |
| `PR_GUARD_PROVIDER` | Action, CLI | Force a provider, overriding the config file. |
| `OPENAI_API_KEY` | CLI, Action | OpenAI key. |
| `DEEPSEEK_API_KEY` | CLI, Action | DeepSeek key. |
| `GROK_API_KEY` / `XAI_API_KEY` | CLI, Action | xAI key. |
| `GITHUB_TOKEN` / `GH_TOKEN` / `PR_GUARD_TOKEN` | CLI | GitHub API token. |

## Precedence

```
defaults  →  .pr-guard.yml  →  PR_GUARD_PROVIDER  →  CLI flags / action inputs
```

`pr-guard config` prints the resolved result, with the API key masked.
