# Architecture

pr-guard is a pure function with two effects: an optional model call and an optional
set of network probes. Everything else is deterministic and unit-tested.

```
                    ┌──────────────┐
  GitHub API ──────►│ diff parser  │──┐
  (or .patch file)  └──────────────┘  │
                                      ▼
                            ┌───────────────────┐
                            │ exclude filter    │  .pr-guard.yml globs
                            └───────────────────┘
                                      │
              ┌───────────────────────┼───────────────────────┐
              ▼                       ▼                       ▼
      ┌───────────────┐       ┌───────────────┐       ┌───────────────┐
      │ classify      │       │ quality       │       │ security      │
      │ category+size │       │ 11 detectors  │       │ secrets, size,│
      └───────────────┘       └───────────────┘       │ links, CI     │
              │                       │               └───────────────┘
              │                       │                       │
              ▼                       ▼                       ▼
      ┌───────────────────────────────────────────────────────────────┐
      │ analyze(): merge findings, compute risk, apply labels         │
      └───────────────────────────────────────────────────────────────┘
                                      │
                    ┌─────────────────┴─────────────────┐
                    ▼                                   ▼
            ┌───────────────┐                   ┌───────────────┐
            │ renderComment │                   │ JSON / action │
            └───────────────┘                   │ outputs       │
                                                └───────────────┘
```

## Modules

| File | Responsibility |
| --- | --- |
| `src/diff.ts` | Unified-diff parser for `git diff` output and the GitHub `files` API. No dependencies. |
| `src/analyze/paths.ts` | Path classification: source / test / doc / chore / binary / scratch, plus area grouping. |
| `src/analyze/classify.ts` | Category and size. Ordered keyword rules, with an explicit "low confidence" flag. |
| `src/analyze/quality.ts` | Description, focus, tests, scratch files and the AI-slop score. |
| `src/analyze/security.ts` | Credential patterns, file sizes, binaries, dead links, workflow risks. |
| `src/analyze/summary.ts` | Deterministic summary used when no model is available. |
| `src/providers/index.ts` | OpenAI-compatible transport: one request shape, four providers. |
| `src/providers/review.ts` | Prompt construction, JSON extraction and validation, error downgrade. |
| `src/analyze.ts` | Orchestrator: exclusions, parallel quality/security/model work, risk score, labels. |
| `src/render.ts` | The single comment. |
| `src/github.ts` | The six REST endpoints pr-guard needs, plus comment upsert and label creation. |
| `src/config.ts` | Defaults, strict YAML merging, env precedence, validation. |
| `src/index.ts` | Action entry: event parsing, inputs, outputs, `fail-on`. |
| `src/cli.ts` | CLI entry: local diff or live PR, human or JSON output, exit codes. |

## Design decisions

**Rules first, model second.** Labels must be reproducible: the same diff must get
`size:M` on every run, in every repository, with or without a key. The model is
therefore only allowed to write prose (summary, review focus, risks). It never decides
a label. This also means the Action is useful with zero configuration and zero spend.

**Never fail because of a model.** `reviewWithModel` catches everything and returns
`{ ok: false, error }`. The orchestrator records a warning and keeps the rule-based
summary. A flaky provider must not break a maintainer's CI.

**One comment, always.** The comment carries `<!-- pr-guard:report -->`; the client
lists issue comments, finds the marker and `PATCH`es it. A PR with 20 pushes has one
pr-guard comment, not 20.

**Findings are data, not prose.** Each finding has a stable `id`, a `severity` and an
optional file list. The renderer decides how to present them, so a new check only needs
to return a `Finding` — no template surgery.

**Severity is meaningful.** `error` means "stop and look" (secret, pwn-request
workflow). `warn` means "this is usually a mistake". `info` is a nudge. Only `error`
findings are blocking, and only when `fail-on: error`.

**Conservative detection.** The secret scanner ignores placeholders, `${VAR}`,
`process.env`, low-entropy strings and `<REDACTED>`; the AI-slop score is a sum of
concrete signals (buzzword density, generic title, claims of work not present), never a
single magic word.

## Testing

137 Vitest tests, no network:

- `diff.test.ts` — git and GitHub shapes, binaries, renames, CRLF, `---` inside hunks.
- `classify.test.ts` — every branch of the category and size ladder.
- `quality.test.ts` — each detector, plus AI-slop scoring on real-looking text.
- `security.test.ts` — each credential pattern, placeholders, size measurement, dead
  links with a stubbed `fetch` (200/403/404/405/ENOTFOUND).
- `render.test.ts` — marker, collapsing, capping, footer, size limits.
- `config.test.ts` — defaults, strict merging, YAML loading, env precedence.
- `providers.test.ts` — request shape, keyless Ollama, auth errors, JSON extraction.
- `github.test.ts` — pagination, comment upsert (PATCH vs POST), label creation, 422.
- `analyze.test.ts` — the full pipeline, exclusion, empty diffs, model success and
  fallback.

Everything network-facing takes an injected `fetch`, which is why the suite runs in
under a second and never flakes.

## Extending

To add a check:

1. Write a function that returns `Finding[]` (see `src/analyze/quality.ts`).
2. Call it from `checkQuality`, `checkSecurity` or the orchestrator.
3. Add a unit test with a small patch fixture.
4. Document it in the README table and `docs/configuration.md` if it is configurable.

Keep finding ids stable — people grep their workflow logs for them.
