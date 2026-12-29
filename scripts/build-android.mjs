import { spawnSync } from 'node:child_process';

const isWindows = process.platform === 'win32';
const gradle = isWindows ? 'gradlew.bat' : './gradlew';
const result = spawnSync(gradle, ['assembleDebug'], {
  cwd: 'android',
  stdio: 'inherit',
  shell: isWindows
});
if (result.status !== 0) process.exit(result.status ?? 1);
console.log('\nAPK: android/app/build/outputs/apk/debug/app-debug.apk');
