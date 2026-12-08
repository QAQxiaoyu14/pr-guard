# Contributing to pr-guard

Thanks for taking the time to contribute. pr-guard exists to give maintainers their
evenings back, so the bar for changes is: **does this reduce review load without adding
noise or false positives?**

## Setup

```bash
git clone https://github.com/QAQxiaoyu14/pr-guard.git
cd pr-guard
npm ci                 # Node >= 20
npm run verify         # typecheck + tests + build
```

Useful scripts:

| Script | What it does |
| --- | --- |
| `npm run typecheck` | `tsc --noEmit` with `strict` and `noUncheckedIndexedAccess`. |
| `npm test` | Vitest, no network, ~1s. |
| `npm run test:watch` | Watch mode. |
| `npm run build` | Bundles `dist/index.cjs`, `dist/cli.js`, `dist/core.js`. |
| `npm run test:e2e` | Runs the built Action against a mock GitHub API (no token needed). |
| `npm run verify` | All of the above, in CI order. |

Try a local run without GitHub:

```bash
node dist/cli.js analyze --diff examples/sample.patch --title "Add retry" --body "Closes #31."
node dist/cli.js analyze --diff examples/sample.patch --json
git diff main | node dist/cli.js analyze --diff - --title "WIP"
```

## Repository layout

```
src/
  analyze/        one file per concern: paths, classify, quality, security, summary
  providers/      OpenAI-compatible transport + prompt/JSON parsing
  utils/          small helpers (text, glob, http, fs)
  index.ts        GitHub Action entry
  cli.ts          CLI entry
  core.ts         public API surface
  analyze.ts      orchestrator
  render.ts       the single comment
  github.ts       REST client
  config.ts       defaults + strict YAML merging
tests/            Vitest specs, one per module
docs/             configuration, providers, architecture
dist/             committed bundles (see below)
```

## Ground rules

- **No new runtime dependency without a reason in the PR description.** The action
  bundle is audited by users; `@actions/core`, `commander`, `minimatch` and `yaml` are
  the current budget.
- **Every analyser takes its network dependency as a parameter** (`fetchImpl`,
  `measureFileSize`). Tests must never touch the internet.
- **Findings need stable ids** (`quality/no-tests`), a severity and a short title.
  People grep workflow logs for them.
- **Do not add a check that fires on healthy PRs.** If a heuristic needs three
  exceptions to avoid false positives, it is not ready.
- **`dist/` is committed.** Run `npm run build` before opening a PR; CI fails if the
  committed bundle is stale.

## Adding a check

1. Write a function returning `Finding[]` — see `src/analyze/quality.ts`.
2. Wire it into `checkQuality`, `checkSecurity` or `analyzePullRequest`.
3. Add a spec with a minimal patch fixture (see `tests/helpers.ts`).
4. Update the README table and, if configurable, `docs/configuration.md`.

## Commit and PR conventions

- Commits: imperative mood, one topic (`add dead-link check`, not `fixes`).
- PRs: describe the false-positive risk of the new heuristic and how you tested it.
- Keep the changelog updated under `## [Unreleased]` for user-visible changes.
- pr-guard triages its own PRs; the comment is a review aid, not a verdict.

## Release process

1. Bump `version` in `package.json` and `src/version.ts` (the test suite asserts they match).
2. Move `## [Unreleased]` entries into a new `## [x.y.z] - YYYY-MM-DD` section.
3. `npm run verify`, commit, tag `vX.Y.Z`, push the tag.
4. The release workflow checks the tag against `package.json`, rebuilds, extracts the
   changelog section and publishes a GitHub release with the bundles attached.

## License

By contributing you agree that your contributions are licensed under the MIT license.
