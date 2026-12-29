import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';

const root = process.cwd();
const source = resolve(root, 'public');
const output = resolve(root, 'dist');

if (!existsSync(resolve(source, 'index.html'))) {
  throw new Error('The public/index.html entry point is missing.');
}

rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
cpSync(source, output, { recursive: true });

await build({
  entryPoints: [resolve(root, 'scripts/app-entry.js')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  outfile: resolve(output, 'app.js'),
  legalComments: 'none'
});
console.log('Web client bundled with its Capacitor Android bridge.');

console.log('Pages output created at ./dist');
