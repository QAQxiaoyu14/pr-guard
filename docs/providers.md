# Providers

pr-guard speaks the OpenAI `/chat/completions` dialect, which OpenAI, DeepSeek, xAI
and Ollama all implement. One client, four providers, no SDK per vendor.

## Rules mode (default)

```yaml
model:
  provider: rules
```

No key, no network, no cost. The summary is built from the diff:

> Updates `src/http.ts` (+20/-6), adds `tests/http.test.ts` (+18/-0) and updates `README.md` (+6/-0).

This is the recommended starting point: it is deterministic, it never parses a diff
wrong because a model hallucinated a file, and it is enough to triage most PRs.

## OpenAI

```yaml
model:
  provider: openai
  model: gpt-4o-mini
```

```yaml
# workflow
- uses: QAQxiaoyu14/pr-guard@v0.1.0
  env:
    OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
  with:
    provider: openai
```

Best default for quality-per-dollar on diffs. Larger models help on multi-file changes;
small models tend to drop details when the diff exceeds a few thousand characters.

## DeepSeek

```yaml
model:
  provider: deepseek
  model: deepseek-chat
```

```
DEEPSEEK_API_KEY=sk-...
```

Base URL: `https://api.deepseek.com/v1`. Good quality at a lower price than OpenAI;
`deepseek-chat` handles the summary task well.

## xAI Grok

```yaml
model:
  provider: grok
  model: grok-3-mini
```

```
GROK_API_KEY=xai-...     # XAI_API_KEY also works
```

Base URL: `https://api.x.ai/v1`. Model names change frequently — run
`pr-guard providers` for the built-in default and override `model` with whatever your
account exposes.

## Ollama (local, free)

```bash
ollama serve
ollama pull qwen2.5-coder:7b
```

```yaml
model:
  provider: ollama
  model: qwen2.5-coder:7b
  baseUrl: http://localhost:11434/v1
```

No API key is sent. A 7B coder model is enough for "summarise this diff", but expect
weaker risk bullets than a frontier model. On GitHub-hosted runners this only makes
sense if you also install Ollama in a previous step; locally it is the fastest way to
try model mode without spending anything.

## Custom / self-hosted gateways

Any endpoint that accepts OpenAI-shaped requests and returns
`choices[0].message.content` works:

```yaml
model:
  provider: openai
  model: my-deployment
  baseUrl: https://gateway.internal.example.com/v1
  apiKey: ${MY_GATEWAY_TOKEN}
```

Note that `apiKey` is read literally from the config file — prefer the environment
variable that matches the provider, or pass `api-key` as an action input from a secret.

## Failure behaviour

| Situation | What happens |
| --- | --- |
| No key configured | Stays in rules mode, logs nothing alarming. |
| `401` / `403` | Warning: "authentication failed — check your API key"; comment still posted with rules summary. |
| `404` | Warning naming the model and base URL, which is almost always a wrong model id. |
| Timeout / `5xx` | Warning, rules summary, comment posted. |
| Reply is not JSON | Warning, rules summary. The model is never allowed to break the run. |

Warnings appear as `::warning::` annotations in the workflow log and in
`result.warnings` of the JSON output.

## Prompt contract

The model receives only: title, author, description (≤ 2 000 chars), the file list with
per-file line deltas, and up to `maxDiffChars` of unified diff. It must answer with:

```json
{
  "summary": "Adds a retry loop to getJson and covers the 429/5xx path with tests.",
  "review_focus": ["src/http.ts: backoff multiplies by 2 per attempt"],
  "risks": ["Retries can double request volume on 429"],
  "category": "feature",
  "confidence": 0.8
}
```

`category` and `confidence` are recorded in the JSON output but never override the
rule-based label — labels must stay reproducible.
