import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';

export async function readTextFile(path: string): Promise<string> {
  return readFile(path, 'utf8');
}

export function fileExists(path: string): boolean {
  try {
    return existsSync(path);
  } catch {
    return false;
  }
}

/** Reads all of stdin; used by `git diff | pr-guard analyze --diff -`. */
export async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString('utf8');
}
