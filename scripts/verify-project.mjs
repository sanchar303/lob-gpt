import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const worker = read('worker/index.js');
const room = read('worker/room.js');
const nativeDiscovery = read('scripts/LobDiscoveryPlugin.java.template');
const app = read('public/app.js');
const html = read('public/index.html');
const capacitor = read('capacitor.config.ts');
const wrangler = JSON.parse(read('wrangler.jsonc'));
const packageJson = JSON.parse(read('package.json'));
const { normalizeNearbyNetworkAddress } = await import('../worker/network-key.mjs');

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
assert.match(app, /DEFAULT_DEVICE_NAME = 'My device'/, 'New devices must use a fixed, non-random default name.');
assert.doesNotMatch(app, /makeDeviceName|const ADJECTIVES|const ANIMALS/, 'The client must not generate random animal names.');
assert.match(app, /type: 'file-chunk'/, 'Direct transfers must send per-chunk integrity metadata.');
assert.match(app, /failed its SHA-256 integrity check/, 'The receiver must reject a corrupted direct-transfer chunk.');
assert.match(app, /api\/share\/cancel/, 'The client must cancel incomplete share-link uploads.');
assert.match(worker, /sha256-chunks-v1/, 'New download links must require chunk checksums.');
assert.match(worker, /X-Chunk-SHA256/, 'The Worker must accept and validate link-upload checksums.');
assert.match(worker, /api\/nearby\/join-local/, 'The Worker must support local Android discovery connections.');
assert.match(room, /room\.hostDeviceId !== body\.targetDeviceId/, 'Nearby joins must match the advertised device identity to its room.');
assert.match(worker, /targetDeviceId: target\.device\.deviceId/, 'Public nearby joins must bind the selected device ID to its room.');
assert.match(worker, /targetDeviceId: body\.targetId/, 'Local Android joins must bind the advertised device ID to its room.');
assert.match(read('scripts/app-entry.js'), /registerPlugin\('LobDiscovery'\)/, 'The Android app must expose the local discovery plugin.');
assert.match(nativeDiscovery, /NsdManager\.PROTOCOL_DNS_SD/, 'The Android app must advertise and discover local Lob services with Android NSD.');
assert.match(nativeDiscovery, /CHANGE_WIFI_MULTICAST_STATE|MulticastLock/, 'Older Android versions must receive mDNS multicast packets while discovery is active.');
assert.match(nativeDiscovery, /ACCESS_LOCAL_NETWORK/, 'Android 17+ local discovery must request the local-network permission.');
assert.match(app, /type: 'file-result'/, 'The receiver must acknowledge a verified and saved file.');
assert.match(app, /await verification/, 'The sender must wait for the receiver verification acknowledgement.');
assert.match(app, /pendingChunk/, 'The receiver must reject data without matching chunk metadata.');
assert.equal(
  normalizeNearbyNetworkAddress('2001:db8:abcd:12::1'),
  normalizeNearbyNetworkAddress('2001:db8:abcd:12::beef'),
  'IPv6 privacy addresses in the same /64 should share a nearby network key.'
);
assert.notEqual(
  normalizeNearbyNetworkAddress('2001:db8:abcd:12::1'),
  normalizeNearbyNetworkAddress('2001:db8:abcd:13::1'),
  'Different IPv6 /64 prefixes must remain separate nearby networks.'
);
assert.equal(
  normalizeNearbyNetworkAddress('::ffff:192.0.2.8'),
  normalizeNearbyNetworkAddress('192.0.2.8'),
  'IPv4-mapped IPv6 addresses should normalize to their IPv4 address.'
);
assert.match(read('public/styles.css'), /overflow-anchor: none/, 'Dynamic nearby updates must not trigger browser scroll anchoring.');
assert.equal(wrangler.name, 'lob-api', 'Worker name must match the deployed Worker.');
assert.equal(wrangler.r2_buckets?.[0]?.bucket_name, 'lob-share-files', 'R2 bucket binding must match the configured bucket.');
assert.ok(packageJson.devDependencies?.typescript, 'TypeScript must remain installed for capacitor.config.ts.');

const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
const appRefs = new Set([...app.matchAll(/\$\('([^']+)'\)/g)].map((match) => match[1]));
const missing = [...appRefs].filter((id) => !htmlIds.has(id));
assert.deepEqual(missing, [], `Client references missing HTML IDs: ${missing.join(', ')}`);

console.log('Lob project checks passed: TURN endpoint, nearby network keys, Android NSD wiring, fixed device name, checksum-verified transfers, R2 link integrity, safe-area config and DOM references.');
