# Security policy

## Reporting a vulnerability

Please **do not** open a public issue for a security problem.

Use GitHub's [private vulnerability reporting](https://github.com/QAQxiaoyu14/pr-guard/security/advisories/new)
("Report a vulnerability" on the Security tab) or email the maintainer listed in
`package.json`. Include:

- the affected version (`pr-guard --version`),
- a minimal reproduction (patch file or PR link),
- the impact you believe it has.

You can expect an acknowledgement within 72 hours and a decision within 7 days. Once a
fix is released, the advisory is published with credit unless you prefer to stay
anonymous.

## Scope

pr-guard runs inside other people's CI with a token that can comment on pull requests.
The following are in scope:

- Leaking the `github-token`, a model API key, or secrets found in a diff into logs or
  into the PR comment.
- Bypassing the redaction in the secret scanner (the comment must never echo a full
  credential).
- Injection through PR content: title, description, file names or diff text that changes
  what pr-guard executes or posts.
- Excessive permissions: pr-guard should only need `contents: read`,
  `pull-requests: write` and `issues: write`.
- Prompt injection that makes the model produce misleading summaries — note that model
  output can never change labels or severity, which bounds the impact.

Out of scope: findings produced by the heuristics themselves (false positives on a
specific PR are ordinary bugs — open an issue), and vulnerabilities in the model
provider's API.

## Handling of secrets

If pr-guard reports a credential in a pull request, treat it as already compromised:
rotate the credential first, then purge it from history. Deleting the line in a follow-up
commit does not remove it from the repository.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | ✅ |
