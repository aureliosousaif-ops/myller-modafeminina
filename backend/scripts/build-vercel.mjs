import { mkdir } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputDirectory = path.join(backendRoot, 'dist');
const outputFile = path.join(outputDirectory, 'vercel-app.mjs');

await mkdir(outputDirectory, { recursive: true });
const result = await build({
  absWorkingDir: backendRoot,
  entryPoints: ['src/app.ts'],
  outfile: outputFile,
  bundle: true,
  packages: 'bundle',
  platform: 'node',
  target: 'node20',
  format: 'esm',
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
  sourcemap: false,
  metafile: true,
  logLevel: 'info',
});

const imports = Object.values(result.metafile.outputs).flatMap((output) => output.imports);
const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
// These are optional require() branches in upstream packages. All are guarded
// by try/catch; the active pg/Prisma and HTTP paths are bundled into this file.
const optionalRequires = new Set(['encoding', 'pg-native', 'supports-color']);
const unresolvedPackages = imports
  .map((entry) => entry.path)
  .filter((specifier) => !builtins.has(specifier) && !optionalRequires.has(specifier));
if (unresolvedPackages.length > 0) {
  throw new Error(`Vercel ESM bundle contains unsupported external imports: ${[...new Set(unresolvedPackages)].join(', ')}`);
}

console.log(`Created self-contained Node 20 ESM function: ${path.relative(backendRoot, outputFile)}`);
