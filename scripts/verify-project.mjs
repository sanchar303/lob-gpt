import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const worker = read('worker/index.js');
const room = read('worker/room.js');
const app = read('public/app.js');
const html = read('public/index.html');
const capacitor = read('capacitor.config.ts');
const wrangler = JSON.parse(read('wrangler.jsonc'));
const packageJson = JSON.parse(read('package.json'));

assert.ok(worker.includes("if (!/^[0-9]{4}$/.test(code) || !url.searchParams.get('token'))"), 'Worker WebSocket route must accept four-digit room codes.');
assert.match(worker, /url\.pathname === '\/api\/ice'/, 'Worker must expose the ICE server endpoint.');
assert.ok(worker.includes('TURN_KEY_ID') && worker.includes('TURN_KEY_API_TOKEN'), 'Worker must use encrypted TURN secrets when configured.');
assert.ok(room.includes("if (!/^\\d{4}$/.test(body.code || '')"), 'Durable Object rooms must use four-digit codes.');
assert.match(app, /PRESENCE_INTERVAL_MS = 3000/, 'Nearby device presence should refresh frequently.');
assert.match(app, /type: 'file-offer'/, 'Sender must issue a file offer before sending bytes.');
assert.match(app, /type: 'file-decision'/, 'Receiver must accept or decline each file offer.');
assert.match(app, /async function loadIceServers\(/, 'Client must load relay-aware ICE configuration.');
assert.doesNotMatch(app, /scrollIntoView\(/, 'Client must not force-scroll the page on connection.');
assert.match(html, /maxlength="4"/, 'PIN input must be four digits.');
assert.doesNotMatch(html, /qrCode|qrcode|six-digit|six digit/i, 'QR widgets and six-digit pairing must not appear in the interface.');
assert.match(capacitor, /insetsHandling: 'css'/, 'Capacitor 9 must inject CSS safe-area insets.');
assert.match(capacitor, /initialViewportFitValueHint: 'cover'/, 'Android viewport fit must be initialized to cover.');
assert.match(app, /payload\.turnConfigured/, 'Live status must disclose whether TURN relay is configured.');
assert.match(app, /async function updateConnectionPath\(/, 'Connected sessions should display the actual direct or relay route.');
assert.match(app, /candidateType === 'relay'/, 'The transfer status should identify TURN-relayed paths.');
assert.match(read('public/styles.css'), /overflow-anchor: none/, 'Dynamic nearby updates must not trigger browser scroll anchoring.');
assert.equal(wrangler.name, 'lob-api', 'Worker name must match the deployed Worker.');
assert.equal(wrangler.r2_buckets?.[0]?.bucket_name, 'lob-share-files', 'R2 bucket binding must match the configured bucket.');
assert.ok(packageJson.devDependencies?.typescript, 'TypeScript must remain installed for capacitor.config.ts.');

const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
const appRefs = new Set([...app.matchAll(/\$\('([^']+)'\)/g)].map((match) => match[1]));
const missing = [...appRefs].filter((id) => !htmlIds.has(id));
assert.deepEqual(missing, [], `Client references missing HTML IDs: ${missing.join(', ')}`);

console.log('Lob project checks passed: four-digit signaling, file approval, ICE endpoint, safe-area config and DOM references.');
