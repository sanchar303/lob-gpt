import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32' && command.endsWith('.cmd') });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(process.execPath, ['scripts/build-pages.mjs']);
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
if (!existsSync('android')) run(npx, ['cap', 'add', 'android']);
run(process.execPath, ['scripts/patch-android.mjs']);
run(npx, ['cap', 'sync', 'android']);
console.log('\nAndroid project is ready. Open it with `npx cap open android`.');
