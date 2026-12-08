# Changelog

All notable changes to pr-guard are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Planned

- npm publication (`npx pr-guard`), removing the need for `npx github:QAQxiaoyu14/pr-guard`
- duplicate pull request detection
- SARIF output for the code scanning tab

## [0.1.0] - 2026-12-08

First public release. Rules-only mode works with no configuration and no API key;
model support is opt-in.

### Added

- **GitHub Action** (`action.yml`, `dist/index.cjs`) that runs on `pull_request` and
  `pull_request_target`, with inputs for provider, model, comment, labels, `fail-on`,
  `max-diff-chars` and `dry-run`, plus eight outputs.
- **CLI** (`pr-guard analyze|config|providers|defaults`) that runs the same pipeline
  locally, against a `.patch` file, stdin or a live pull request, with `--json` output.
- **PR summary**: rule-based one-sentence description of the diff (files, statuses,
  line deltas); optional model-written summary with review focus and risks.
- **Labels**: `bug` / `feature` / `docs` / `chore` plus `size:XS` … `size:XL`, created
  with colours when missing, and configurable per-category extra labels.
- **Quality checks**: empty description, large change without tests, unrelated files,
  scratch files, removed tests, added TODOs, commented-out code, whitespace-only
  changes, missing issue link, and an explainable AI-slop score.
- **Security checks**: 11 credential patterns with placeholder and entropy filtering,
  oversized files (measured from the raw CDN), binary blobs, dead links in changed
  markdown, and two dangerous-workflow patterns (`pull_request_target` with PR-head
  checkout, untrusted event interpolation).
- **Model providers**: OpenAI, DeepSeek, xAI Grok and Ollama through one
  OpenAI-compatible client; automatic fallback to rules mode on any failure.
- **Single sticky comment**: found through a hidden marker and edited in place, so a PR
  never accumulates pr-guard comments.
- **Configuration**: `.pr-guard.yml` with strict validation (unknown keys and wrong
  types are errors, not silent no-ops).
- **Developer tooling**: 137 unit tests (Vitest), strict TypeScript, esbuild bundles,
  Dockerfile for the CLI, CI on Node 20 and 22 plus a stale-bundle check, tag-driven
  release workflow.

### Security

- The secret scanner never echoes a full credential into the comment: matches are
  redacted to a short prefix and length.

[Unreleased]: https://github.com/QAQxiaoyu14/pr-guard/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/QAQxiaoyu14/pr-guard/releases/tag/v0.1.0
