import { normalizePath } from '../utils/glob.js';

/** Path classification shared by the label, quality and security analysers. */

const SOURCE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'java', 'kt', 'kts',
  'rb', 'php', 'cs', 'cpp', 'cc', 'c', 'h', 'hpp', 'swift', 'scala', 'sh', 'bash',
  'lua', 'ex', 'exs', 'erl', 'hs', 'clj', 'dart', 'vue', 'svelte', 'sql', 'proto',
  'zig', 'nim',
]);

const DOC_EXTENSIONS = new Set(['md', 'mdx', 'rst', 'adoc', 'asciidoc', 'txt', 'tex']);

const BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'ico', 'webp', 'avif', 'tiff', 'psd',
  'pdf', 'zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'tar', 'jar', 'war',
  'exe', 'dll', 'so', 'dylib', 'bin', 'class', 'pyc', 'pyo', 'wasm', 'o', 'a',
  'mp3', 'mp4', 'mov', 'avi', 'mkv', 'wav', 'flac', 'ogg', 'woff', 'woff2',
  'ttf', 'otf', 'eot', 'db', 'sqlite', 'sqlite3', 'parquet', 'onnx', 'pt', 'pth',
]);

const DOC_DIRECTORIES = ['docs', 'doc', 'documentation', 'website/docs'];

const LOCKFILES = new Set([
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'npm-shrinkwrap.json',
  'go.sum', 'cargo.lock', 'poetry.lock', 'gemfile.lock', 'composer.lock',
  'pipfile.lock', 'uv.lock', 'bun.lockb', 'mix.lock', 'pubspec.lock',
]);

const CHORE_FILES = new Set([
  '.gitignore', '.gitattributes', '.editorconfig', '.npmignore', '.nvmrc',
  '.prettierignore', '.eslintignore', '.dockerignore', '.mailmap', '.gitmodules',
  'makefile', 'dockerfile', 'renovate.json', 'lerna.json', 'nx.json', 'turbo.json',
  'package.json', 'pyproject.toml', 'setup.cfg', 'go.mod', 'cargo.toml',
  'gemfile', 'composer.json', 'pom.xml', 'build.gradle', 'requirements.txt',
]);

const CHORE_DIRECTORIES = ['.github', '.gitlab', '.circleci', '.changeset', '.husky', '.vscode'];

const CI_DIRECTORIES = ['.github/workflows', '.circleci', '.gitlab'];

const CHORE_PATTERNS: RegExp[] = [
  /^tsconfig.*\.json$/i,
  /^eslint\.config\./i,
  /^\.eslintrc/i,
  /^prettier\.config\./i,
  /^\.prettierrc/i,
  /^(vite|vitest|jest|rollup|webpack|esbuild|babel|tsup|turbo)\.config\./i,
  /^docker-compose.*\.ya?ml$/i,
  /^dockerfile/i,
  /\.d\.ts$/i,
];

export function extensionOf(path: string): string {
  const normalized = normalizePath(path);
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase();
}

export function baseName(path: string): string {
  const normalized = normalizePath(path);
  return normalized.slice(normalized.lastIndexOf('/') + 1);
}

export function isTestFile(path: string): boolean {
  const normalized = normalizePath(path);
  if (/(^|\/)(__tests__|__mocks__|tests?|spec|testing)\//i.test(normalized)) return true;
  if (/\.(test|spec|e2e)\.[a-z0-9]+$/i.test(normalized)) return true;
  if (/_test\.(go|py|rb|exs)$/i.test(normalized)) return true;
  if (/^test_.*\.py$/i.test(baseName(normalized))) return true;
  return false;
}

export function isDocFile(path: string): boolean {
  const normalized = normalizePath(path);
  if (DOC_DIRECTORIES.some((dir) => normalized.startsWith(`${dir}/`))) return true;
  if (/^(readme|changelog|contributing|code_of_conduct|security|authors|notice|license)(\.[a-z]+)?$/i.test(baseName(normalized))) {
    return true;
  }
  return DOC_EXTENSIONS.has(extensionOf(normalized));
}

export function isChoreFile(path: string): boolean {
  const normalized = normalizePath(path);
  const base = baseName(normalized).toLowerCase();
  if (LOCKFILES.has(base) || CHORE_FILES.has(base)) return true;
  if (CHORE_DIRECTORIES.some((dir) => normalized === dir || normalized.startsWith(`${dir}/`))) return true;
  if (CHORE_PATTERNS.some((pattern) => pattern.test(base))) return true;
  if (/\.(lock|snap)$/i.test(normalized)) return true;
  return false;
}

export function isCiFile(path: string): boolean {
  const normalized = normalizePath(path);
  return CI_DIRECTORIES.some((dir) => normalized.startsWith(`${dir}/`));
}

export function isBinaryPath(path: string): boolean {
  return BINARY_EXTENSIONS.has(extensionOf(path));
}

export function isSourceFile(path: string): boolean {
  return SOURCE_EXTENSIONS.has(extensionOf(path)) && !isTestFile(path);
}

/** True for files that carry behaviour (i.e. not tests, docs or tooling). */
export function isCodeFile(path: string): boolean {
  return !isTestFile(path) && !isDocFile(path) && !isChoreFile(path);
}

/**
 * Groups a path into a coarse "area" so an unrelated-file check can tell
 * `src/api` from `src/cli` instead of lumping everything under `src`.
 */
export function areaOf(path: string): string {
  const normalized = normalizePath(path);
  const segments = normalized.split('/');
  if (segments.length === 1) return 'root';
  const [first, second] = segments;
  if (first === undefined) return 'root';
  if (second !== undefined && /^(src|lib|pkg|packages|internal|app|apps|crates)$/.test(first) && segments.length > 2) {
    return `${first}/${second}`;
  }
  return first;
}

const SCRATCH_PATTERNS: RegExp[] = [
  /(^|\/)(tmp|temp|scratch|playground|sandbox|backup|old|new)\//i,
  /(^|\/)node_modules\//,
  /(^|\/)dist\//,
  /(^|\/)build\//,
  /(^|\/)coverage\//,
  /\.(log|bak|orig|rej|swp|tmp)$/i,
  /(^|\/)\.DS_Store$/,
  /(^|\/)(untitled|test-dir|asdf|foo|bar|tmp\d+)\./i,
];

export function isScratchFile(path: string): boolean {
  const normalized = normalizePath(path);
  return SCRATCH_PATTERNS.some((pattern) => pattern.test(normalized));
}
