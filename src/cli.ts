import { Command } from 'commander';
import { stringify as toYaml } from 'yaml';
import { PROVIDERS } from './providers/index.js';
import { DEFAULT_CONFIG, resolveConfig, withApiKeyFromEnv } from './config.js';
import type { ProviderName } from './types.js';
import { VERSION } from './version.js';
import { EXIT_USAGE, runAnalyze, type AnalyzeFlags } from './commands/analyze.js';

/** Commander wiring only; the work lives in `commands/analyze.ts` so it stays testable. */

const program = new Command();

program
  .name('pr-guard')
  .description('Triage, label and risk-check pull requests before you read them.')
  .version(VERSION, '-v, --version', 'print the pr-guard version');

program
  .command('analyze', { isDefault: true })
  .description('analyse a pull request (GitHub API) or a local unified diff')
  .option('-r, --repo <owner/name>', 'repository slug, e.g. QAQxiaoyu14/pr-guard')
  .option('-p, --pr <number>', 'pull request number')
  .option('-d, --diff <path>', 'local unified diff file, or "-" for stdin')
  .option('--title <text>', 'title to use in local diff mode')
  .option('--body <text>', 'description to use in local diff mode')
  .option('--body-file <path>', 'read the description from a file')
  .option('--provider <name>', 'rules | openai | deepseek | grok | ollama')
  .option('--model <name>', 'model id for the selected provider')
  .option('--base-url <url>', 'override the provider base URL (OpenAI-compatible)')
  .option('--no-llm', 'force rule-based mode, never call a model')
  .option('--max-diff-chars <n>', 'how much diff text to send to the model')
  .option('--config <path>', 'path to .pr-guard.yml')
  .option('--fail-on <level>', 'exit non-zero on none | warn | error (default: config value)')
  .option('--json', 'print the full analysis as JSON')
  .option('--comment', 'post or update the sticky comment on GitHub')
  .option('--label', 'apply the suggested labels on GitHub')
  .option('--dry-run', 'show what would be posted without writing to GitHub')
  .option('--no-link-check', 'skip the dead-link network check')
  .option('-q, --quiet', 'one line of output')
  .action(async (flags: AnalyzeFlags) => {
    process.exitCode = await runAnalyze(flags);
  });

program
  .command('config')
  .description('print the resolved configuration as YAML')
  .option('--config <path>', 'path to .pr-guard.yml')
  .option('--provider <name>', 'override the provider')
  .action(async (flags: { config?: string; provider?: string }) => {
    try {
      const config = withApiKeyFromEnv(
        await resolveConfig({
          ...(flags.config !== undefined ? { path: flags.config } : {}),
          model: {
            ...(flags.provider !== undefined ? { provider: flags.provider as ProviderName } : {}),
          },
        }),
        process.env,
      );
      const printable = {
        ...config,
        model: { ...config.model, apiKey: config.model.apiKey !== undefined ? '***' : undefined },
      };
      process.stdout.write(`${toYaml(printable, { lineWidth: 100 })}\n`);
    } catch (error) {
      process.stderr.write(`pr-guard: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = EXIT_USAGE;
    }
  });

program
  .command('providers')
  .description('list supported model providers')
  .action(() => {
    const rows = Object.entries(PROVIDERS).map(([name, meta]) => ({
      provider: name,
      'default model': meta.model,
      'base url': meta.baseUrl,
      'api key env': meta.apiKeyEnv ?? '(none)',
    }));
    const header = ['provider', 'default model', 'base url', 'api key env'];
    type Row = (typeof rows)[number];

    const widthFor = (key: string): number =>
      Math.max(key.length, ...rows.map((row) => String(row[key as keyof Row]).length));
    const widths = header.map(widthFor);
    const line = (cells: string[]): string =>
      cells.map((cell, index) => cell.padEnd(widths[index] ?? cell.length)).join('  ');

    process.stdout.write(`${line(header)}\n${line(widths.map((width) => '-'.repeat(width)))}\n`);
    for (const row of rows) {
      process.stdout.write(`${line(header.map((key) => String(row[key as keyof Row])))}\n`);
    }
    process.stdout.write('\nrules     no key needed, deterministic heuristics (default)\n');
  });

program
  .command('defaults')
  .description('print the built-in configuration')
  .action(() => {
    process.stdout.write(`${toYaml(DEFAULT_CONFIG, { lineWidth: 100 })}\n`);
  });

program.parseAsync(process.argv).catch((error: unknown) => {
  process.stderr.write(`pr-guard: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = EXIT_USAGE;
});
