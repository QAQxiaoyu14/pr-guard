#!/usr/bin/env node
/**
 * Prints the CHANGELOG section for a release tag, so the release workflow can
 * publish exactly what is written in the changelog.
 *
 *   node scripts/release-notes.mjs v0.1.0 > notes.md
 */
import { readFile } from 'node:fs/promises';

const tag = process.argv[2];
if (tag === undefined) {
  console.error('usage: node scripts/release-notes.mjs <tag>');
  process.exit(2);
}
const version = tag.replace(/^v/, '');

const changelog = await readFile(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
const lines = changelog.split('\n');

const start = lines.findIndex((line) => line.startsWith(`## [${version}]`) || line.startsWith(`## ${version}`));
if (start === -1) {
  console.error(`no CHANGELOG section for ${version}`);
  process.exit(1);
}

const rest = lines.slice(start + 1);
const end = rest.findIndex((line) => line.startsWith('## '));
const section = (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();

process.stdout.write(`${section}\n`);
