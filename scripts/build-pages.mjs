import { cpSync, copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';

const root = process.cwd();
const source = resolve(root, 'public');
const output = resolve(root, 'dist');
const qrSource = resolve(root, 'node_modules/qrcode/build/qrcode.min.js');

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

if (existsSync(qrSource)) {
  const vendor = resolve(output, 'vendor');
  mkdirSync(vendor, { recursive: true });
  copyFileSync(qrSource, resolve(vendor, 'qrcode.min.js'));
  console.log('QR code library copied into the Pages build.');
} else {
  console.warn('QR library not found. Manual six-digit pairing will still work; run npm install to enable QR generation.');
}

console.log('Pages output created at ./dist');
