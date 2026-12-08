#!/usr/bin/env node
/**
 * Builds the three distributables pr-guard ships:
 *
 *   dist/index.cjs  CommonJS bundle for the GitHub Action (the runner executes
 *                   `node dist/index.cjs`; CJS avoids ESM/CJS interop surprises
 *                   with the @actions/* toolkit).
 *   dist/cli.js     ESM bundle with a shebang, published as the `pr-guard` bin.
 *   dist/core.js    ESM bundle of the public programmatic API.
 *
 * Everything is bundled so `dist/` works with zero `node_modules`, which is what
 * the Action marketplace requires.
 */
import { build } from 'esbuild';
import { chmod, mkdir, stat } from 'node:fs/promises';

/**
 * esbuild converts `require()` calls inside bundled CommonJS dependencies into
 * its own `__require` shim, which throws in an ESM bundle. Injecting a real
 * `require` via `createRequire` keeps those dependencies working unchanged.
 */
const ESM_BANNER = [
  '#!/usr/bin/env node',
  "import { createRequire as __nodeCreateRequire } from 'node:module';",
  "const require = __nodeCreateRequire(import.meta.url);",
].join('\n');

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  sourcemap: true,
  minify: false,
  legalComments: 'none',
  logLevel: 'warning',
};

const targets = [
  { entry: 'src/index.ts', outfile: 'dist/index.cjs', format: 'cjs' },
  {
    entry: 'src/cli.ts',
    outfile: 'dist/cli.js',
    format: 'esm',
    banner: { js: ESM_BANNER },
  },
  { entry: 'src/core.ts', outfile: 'dist/core.js', format: 'esm', banner: { js: ESM_BANNER.split('\n').slice(1).join('\n') } },
];

await mkdir('dist', { recursive: true });

for (const target of targets) {
  await build({
    ...shared,
    entryPoints: [target.entry],
    outfile: target.outfile,
    format: target.format,
    ...(target.banner ? { banner: target.banner } : {}),
  });
  const info = await stat(target.outfile);
  console.log(`  ${target.outfile.padEnd(18)} ${(info.size / 1024).toFixed(1)} KB`);
}

await chmod('dist/cli.js', 0o755);
console.log('build ok');
