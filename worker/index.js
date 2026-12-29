import { Room } from './room.js';
import { UploadGuard } from './guard.js';
import { ShareStore } from './share-store.js';
import { normalizeNearbyNetworkAddress } from './network-key.mjs';

export { Room, UploadGuard, ShareStore };

const MAX_LINK_BYTES = 4 * 1024 * 1024 * 1024;
const LINK_CHUNK_BYTES = 8 * 1024 * 1024;
const SHARE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const UPLOAD_SESSION_TTL_MS = 3 * 60 * 60 * 1000;

function corsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
    'access-control-allow-headers': 'Content-Type, Authorization, X-Chunk-SHA256',
    'access-control-max-age': '86400'
  };
}

function withCors(response) {
  // WebSocket upgrade responses (101) cannot be reconstructed as normal Responses.
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(corsHeaders())) headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...corsHeaders(),
      ...extraHeaders
    }
  });
}

function randomToken(bytes = 32) {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return Array.from(data, (value) => value.toString(16).padStart(2, '0')).join('');
}

function randomCode() {
  const value = new Uint32Array(1);
  crypto.getRandomValues(value);
  return String(value[0] % 10000).padStart(4, '0');
}

async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256Bytes(value) {
  const digest = await crypto.subtle.digest('SHA-256', value);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}



function safeFileName(value) {
  return String(value || 'download').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 220) || 'download';
}

function roomStub(env, code) {
  const id = env.ROOMS.idFromName(code);
  return env.ROOMS.get(id);
}

function shareStoreStub(env, id) {
  const objectId = env.SHARE_META.idFromName(id);
  return env.SHARE_META.get(objectId);
}

async function networkGuard(request, env) {
  const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
  const ipKey = await sha256(clientIp);
  const id = env.UPLOAD_GUARDS.idFromName(ipKey);
  return env.UPLOAD_GUARDS.get(id);
}

async function nearbyNetworkGuard(request, env) {
  const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
  const networkKey = normalizeNearbyNetworkAddress(clientIp);
  const id = env.UPLOAD_GUARDS.idFromName(await sha256(networkKey));
  return env.UPLOAD_GUARDS.get(id);
}

async function createRoomRecord(env, deviceName, mode, hostDeviceId = null) {
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const code = randomCode();
    const token = randomToken();
    const result = await roomStub(env, code).fetch('https://room.internal/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, hostToken: token, deviceName, mode, hostDeviceId })
    });
    if (result.status === 409) continue;
    if (!result.ok) return null;
    return { code, token };
  }
  return null;
}

async function createRoom(request, env) {
  const body = await request.json().catch(() => ({}));
  const created = await createRoomRecord(env, String(body.deviceName || 'Device').slice(0, 40), 'pin');
  if (!created) return json({ error: 'Could not allocate a PIN. Please try again.' }, 503);
  return json({ ...created, expiresIn: 300, mode: 'pin' });
}

function validDeviceId(value) {
  return typeof value === 'string' && /^[a-f0-9-]{16,64}$/i.test(value);
}

async function nearbyHost(request, env) {
  const body = await request.json().catch(() => ({}));
  if (!validDeviceId(body.deviceId)) return json({ error: 'Invalid device identity.' }, 400);
  const created = await createRoomRecord(env, String(body.deviceName || 'My device').slice(0, 40), 'nearby', body.deviceId);
  if (!created) return json({ error: 'Could not start nearby discovery. Please retry.' }, 503);
  const guard = await nearbyNetworkGuard(request, env);
  const registered = await guard.fetch('https://guard.internal/nearby/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...created, deviceId: body.deviceId, deviceName: body.deviceName })
  });
  if (!registered.ok) {
    await roomStub(env, created.code).fetch('https://room.internal/extend', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: created.token })
    });
    return json({ error: 'Could not publish this device to nearby discovery.' }, 503);
  }
  return json({ ...created, deviceId: body.deviceId, expiresIn: 300, mode: 'nearby' });
}

async function nearbyPulse(request, env) {
  const body = await request.json().catch(() => ({}));
  if (!validDeviceId(body.deviceId) || !/^\d{4}$/.test(String(body.code || '')) || typeof body.token !== 'string') {
    return json({ error: 'Nearby session is invalid.' }, 400);
  }
  const extended = await roomStub(env, String(body.code)).fetch('https://room.internal/extend', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: body.token })
  });
  if (!extended.ok) return json({ error: 'Nearby session expired. Restarting discovery is required.' }, 410);
  const guard = await nearbyNetworkGuard(request, env);
  const registered = await guard.fetch('https://guard.internal/nearby/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      deviceId: body.deviceId,
      deviceName: body.deviceName,
      code: body.code,
      token: body.token
    })
  });
  if (!registered.ok) return json({ error: 'Could not refresh nearby visibility.' }, 503);
  const listed = await guard.fetch('https://guard.internal/nearby/list', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deviceId: body.deviceId })
  });
  const result = await listed.json().catch(() => ({}));
  return json({ ok: true, devices: result.devices || [], checkedAt: Date.now() });
}

async function nearbyLeave(request, env) {
  const body = await request.json().catch(() => ({}));
  if (!validDeviceId(body.deviceId)) return json({ ok: true });
  const guard = await nearbyNetworkGuard(request, env);
  // The response is normalized by withCors() at the outer Worker boundary.
  return guard.fetch('https://guard.internal/nearby/leave', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deviceId: body.deviceId })
  });
}

async function nearbyConnect(request, env) {
  const body = await request.json().catch(() => ({}));
  if (!validDeviceId(body.targetId)) return json({ error: 'Select a valid nearby device.' }, 400);
  const guard = await nearbyNetworkGuard(request, env);
  const resolved = await guard.fetch('https://guard.internal/nearby/resolve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ targetId: body.targetId })
  });
  const target = await resolved.json().catch(() => ({}));
  if (!resolved.ok || !target.device) return json({ error: target.error || 'That device is no longer available.' }, resolved.status || 404);
  const guestToken = randomToken();
  const joined = await roomStub(env, target.device.code).fetch('https://room.internal/join', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ guestToken, deviceName: String(body.deviceName || 'My device').slice(0, 40), source: 'nearby', targetDeviceId: target.device.deviceId })
  });
  const result = await joined.json().catch(() => ({}));
  if (!joined.ok) return json({ error: result.error || 'Could not connect to that device.' }, joined.status);
  return json({ code: target.device.code, token: guestToken, peerName: target.device.deviceName, mode: 'nearby' });
}

async function nearbyConnectLocal(request, env) {
  const body = await request.json().catch(() => ({}));
  const code = String(body.code || '').replace(/\D/g, '');
  if (!/^\d{4}$/.test(code) || !validDeviceId(body.targetId)) return json({ error: 'The nearby device advertised an invalid session.' }, 400);

  // mDNS reveals only a short-lived room locator, never the host token.
  // Apply the normal per-network PIN attempt limit before resolving it.
  const guard = await networkGuard(request, env);
  const rate = await guard.fetch('https://guard.internal/join-attempt', { method: 'POST' });
  if (!rate.ok) {
    const denied = await rate.json().catch(() => ({}));
    return json({ error: denied.error || 'Too many pairing attempts. Wait briefly and retry.' }, rate.status);
  }

  const guestToken = randomToken();
  const joined = await roomStub(env, code).fetch('https://room.internal/join', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ guestToken, deviceName: String(body.deviceName || 'My device').slice(0, 40), source: 'nearby', targetDeviceId: body.targetId })
  });
  const result = await joined.json().catch(() => ({}));
  if (!joined.ok) return json({ error: result.error || 'That nearby device is no longer available.' }, joined.status);
  return json({ code, token: guestToken, mode: 'nearby' });
}

async function getIceConfiguration(request, env) {
  const fallback = [
    { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:443'] },
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }
  ];

  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) {
    return json({ ok: true, turnAvailable: false, ttl: 86400, iceServers: fallback });
  }
  const guard = await networkGuard(request, env);
  const rate = await guard.fetch('https://guard.internal/turn-credentials', { method: 'POST' });
  if (!rate.ok) {
    const denied = await rate.json().catch(() => ({}));
    return json({ error: denied.error || 'Relay credentials are being requested too often. Retry shortly.' }, rate.status);
  }
  const response = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID)}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ ttl: 86400 })
  });
  if (!response.ok) {
    console.error('Cloudflare TURN credential generation failed:', response.status);
    return json({ ok: true, turnAvailable: false, ttl: 86400, iceServers: fallback });
  }
  const result = await response.json().catch(() => ({}));
  if (!Array.isArray(result.iceServers) || result.iceServers.length === 0) {
    console.error('Cloudflare TURN returned an invalid ICE server list.');
    return json({ ok: true, turnAvailable: false, ttl: 86400, iceServers: fallback });
  }
  return json({ ok: true, turnAvailable: true, ttl: 86400, iceServers: result.iceServers });
}

async function joinRoom(request, env) {
  const body = await request.json().catch(() => ({}));
  const code = String(body.code || '').replace(/\D/g, '');
  if (!/^[0-9]{4}$/.test(code)) return json({ error: 'Enter a valid four-digit PIN.' }, 400);
  if (body.source !== 'nearby') {
    const guard = await networkGuard(request, env);
    const rate = await guard.fetch('https://guard.internal/join-attempt', { method: 'POST' });
    if (!rate.ok) {
      const denied = await rate.json().catch(() => ({}));
      return json({ error: denied.error || 'Too many PIN attempts. Try again shortly.' }, rate.status);
    }
  }
  const token = randomToken();
  const response = await roomStub(env, code).fetch('https://room.internal/join', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ guestToken: token, deviceName: body.deviceName, source: body.source })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) return json({ error: result.error || 'Could not join this PIN.' }, response.status);
  return json({ token, expiresIn: 300, mode: 'pin' });
}

async function roomSocket(request, env, url) {
  const code = url.searchParams.get('code') || '';
  if (!/^[0-9]{4}$/.test(code) || !url.searchParams.get('token')) return new Response('Invalid connection', { status: 400 });
  return roomStub(env, code).fetch(new Request(`https://room.internal/ws?token=${encodeURIComponent(url.searchParams.get('token'))}`, request));
}

async function shareMetaRequest(env, id, path, body = null, method = 'POST') {
  if (!env.SHARE_META) throw new Error('Share metadata storage is not configured. Deploy the updated Durable Object binding.');
  const stub = shareStoreStub(env, id);
  return stub.fetch(`https://share-meta.internal${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
}

async function readUploadSession(env, id, token) {
  if (!/^[a-f0-9]{32}$/.test(id || '') || !token) return null;
  const response = await shareMetaRequest(env, id, '/upload', { tokenHash: await sha256(token) });
  if (!response.ok) return null;
  const result = await response.json().catch(() => ({}));
  return result.session || null;
}

async function abortUpload(env, id, token) {
  if (!/^[a-f0-9]{32}$/.test(id || '') || !token || !env.SHARE_META) return;
  try {
    await shareMetaRequest(env, id, '/cancel', { tokenHash: await sha256(token) });
  } catch (error) {
    console.error('Could not clean up failed upload:', error);
  }
}

async function shareInit(request, env) {
  if (!env.SHARES) return json({ error: 'Share storage is not configured.' }, 503);
  if (!env.SHARE_META) return json({ error: 'Share metadata storage is not configured. Deploy the updated Worker.' }, 503);
  const body = await request.json().catch(() => ({}));
  const size = Number(body.size);
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_LINK_BYTES) {
    return json({ error: 'Share links support files up to 4 GB.' }, 413);
  }

  const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
  const ipKey = await sha256(clientIp);
  const guardId = env.UPLOAD_GUARDS.idFromName(ipKey);
  const allowance = await env.UPLOAD_GUARDS.get(guardId).fetch('https://guard.internal/reserve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ size })
  });
  if (!allowance.ok) {
    const denied = await allowance.json().catch(() => ({}));
    return json({ error: denied.error || 'Daily anonymous upload allowance reached.' }, allowance.status);
  }

  const id = randomToken(16);
  const token = randomToken();
  const chunkCount = Math.ceil(size / LINK_CHUNK_BYTES);
  const session = {
    id,
    tokenHash: await sha256(token),
    name: safeFileName(body.name),
    size,
    type: String(body.type || 'application/octet-stream').slice(0, 120),
    chunkSize: LINK_CHUNK_BYTES,
    chunkCount,
    createdAt: Date.now(),
    expiresAt: Date.now() + UPLOAD_SESSION_TTL_MS
  };

  const stored = await shareMetaRequest(env, id, '/init', session);
  if (!stored.ok) {
    const result = await stored.json().catch(() => ({}));
    return json({ error: result.error || 'Could not create upload session.' }, stored.status);
  }
  return json({ id, token, chunkSize: LINK_CHUNK_BYTES, chunkCount });
}

async function shareChunk(request, env, url) {
  const id = url.searchParams.get('id') || '';
  const token = url.searchParams.get('token') || '';
  const index = Number(url.searchParams.get('index'));
  const session = await readUploadSession(env, id, token);
  if (!session) return json({ error: 'Upload session expired or invalid.' }, 404);
  if (!Number.isInteger(index) || index < 0 || index >= session.chunkCount) {
    return json({ error: 'Invalid chunk index.' }, 400);
  }

  const touched = await shareMetaRequest(env, id, '/touch', { tokenHash: await sha256(token) });
  if (!touched.ok) {
    await abortUpload(env, id, token);
    return json({ error: 'Upload session expired. The incomplete upload was removed.' }, 410);
  }

  const expected = index === session.chunkCount - 1
    ? session.size - index * session.chunkSize
    : session.chunkSize;
  if (!request.body) {
    await abortUpload(env, id, token);
    return json({ error: 'Chunk body is missing. The incomplete upload was removed.' }, 400);
  }

  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader && Number(contentLengthHeader) !== expected) {
    await abortUpload(env, id, token);
    return json({ error: `Chunk size mismatch. Expected ${expected} bytes; upload cancelled.` }, 400);
  }

  // R2 requires a known size for streamed PUT bodies. Buffer only this one
  // bounded 8 MiB part, validate it, and pass a Uint8Array with a known length.
  const reader = request.body.getReader();
  const pieces = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > expected) {
        try { await reader.cancel(); } catch { /* already closed */ }
        await abortUpload(env, id, token);
        return json({ error: 'Chunk exceeded its allowed size. The incomplete upload was removed.' }, 413);
      }
      pieces.push(value);
    }
  } catch (error) {
    await abortUpload(env, id, token);
    return json({ error: `Could not read upload chunk: ${error.message || 'network stream failed'}. Upload cancelled.` }, 400);
  }

  if (received !== expected) {
    await abortUpload(env, id, token);
    return json({ error: `Chunk size mismatch. Expected ${expected} bytes but received ${received}. Upload cancelled.` }, 400);
  }

  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const piece of pieces) {
    bytes.set(piece, offset);
    offset += piece.byteLength;
  }

  const suppliedHash = request.headers.get('X-Chunk-SHA256') || '';
  if (!/^[a-f0-9]{64}$/i.test(suppliedHash)) {
    await abortUpload(env, id, token);
    return json({ error: 'The upload part did not include a valid SHA-256 checksum. The incomplete upload was removed.' }, 400);
  }
  const actualHash = await sha256Bytes(bytes);
  if (actualHash !== suppliedHash.toLowerCase()) {
    await abortUpload(env, id, token);
    return json({ error: 'The upload part failed its integrity check. The incomplete upload was removed.' }, 400);
  }

  try {
    await env.SHARES.put(`shares/${id}/chunks/${index}`, bytes, {
      httpMetadata: { contentType: 'application/octet-stream' },
      customMetadata: { sha256: actualHash, size: String(received), index: String(index) }
    });
  } catch (error) {
    await abortUpload(env, id, token);
    console.error('R2 chunk upload failed:', error);
    return json({ error: 'Cloud storage could not save this part. The partial upload was deleted.' }, 502);
  }

  return json({ ok: true, index, bytes: received });
}

async function shareComplete(request, env) {
  const body = await request.json().catch(() => ({}));
  const id = String(body.id || '');
  const token = String(body.token || '');
  const session = await readUploadSession(env, id, token);
  if (!session) return json({ error: 'Upload session expired or invalid.' }, 404);

  for (let offset = 0; offset < session.chunkCount; offset += 32) {
    const indexes = Array.from({ length: Math.min(32, session.chunkCount - offset) }, (_, item) => offset + item);
    const parts = await Promise.all(indexes.map((index) => env.SHARES.head(`shares/${session.id}/chunks/${index}`)));
    const missing = parts.findIndex((part, position) => {
      if (!part) return true;
      const chunkIndex = indexes[position];
      const expectedSize = chunkIndex === session.chunkCount - 1
        ? session.size - chunkIndex * session.chunkSize
        : session.chunkSize;
      return part.size !== expectedSize || !/^[a-f0-9]{64}$/i.test(part.customMetadata?.sha256 || '');
    });
    if (missing !== -1) {
      await abortUpload(env, id, token);
      return json({ error: `Upload is incomplete at part ${indexes[missing] + 1}. All partial data was removed.` }, 409);
    }
  }

  const manifest = {
    id: session.id,
    name: session.name,
    size: session.size,
    type: session.type,
    chunkSize: session.chunkSize,
    chunkCount: session.chunkCount,
    integrity: 'sha256-chunks-v1',
    createdAt: Date.now(),
    expiresAt: Date.now() + SHARE_TTL_MS
  };

  const stored = await shareMetaRequest(env, id, '/complete', {
    tokenHash: session.tokenHash,
    manifest
  });
  if (!stored.ok) {
    await abortUpload(env, id, token);
    const result = await stored.json().catch(() => ({}));
    return json({ error: result.error || 'Could not finalize this share. Partial data was removed.' }, stored.status);
  }

  const shareUrl = new URL(`/s/${session.id}`, request.url).toString();
  return json({ ok: true, url: shareUrl, expiresAt: manifest.expiresAt });
}

async function cancelShare(request, env) {
  const body = await request.json().catch(() => ({}));
  const id = String(body.id || '');
  const token = String(body.token || '');
  if (!/^[a-f0-9]{32}$/.test(id) || !token) return json({ ok: true, deletedChunks: 0 });
  await abortUpload(env, id, token);
  return json({ ok: true });
}

async function getShareManifest(id, env) {
  if (!/^[a-f0-9]{32}$/.test(id || '')) return { manifest: null, status: 404 };
  try {
    const response = await shareMetaRequest(env, id, '/manifest', null, 'GET');
    if (response.ok) {
      const result = await response.json().catch(() => ({}));
      if (result.manifest) return { manifest: result.manifest, status: 200 };
    }
    if (response.status === 410) return { manifest: null, status: 410 };
  } catch (error) {
    console.error('Could not read share metadata:', error);
  }

  // Backward compatibility: links created by the previous version still use
  // this legacy manifest. New uploads never write JSON objects to R2.
  const legacy = await env.SHARES.get(`shares/${id}/manifest.json`);
  if (!legacy) return { manifest: null, status: 404 };
  const manifest = await legacy.json().catch(() => null);
  if (!manifest || manifest.expiresAt <= Date.now()) return { manifest: null, status: 410 };
  return { manifest, status: 200 };
}

async function downloadShare(id, env) {
  const { manifest, status } = await getShareManifest(id, env);
  if (!manifest) {
    return new Response(status === 410 ? 'This download link has expired.' : 'This download link does not exist.', {
      status,
      headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
    });
  }

  let partIndex = 0;
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        if (partIndex >= manifest.chunkCount) {
          controller.close();
          return;
        }
        const index = partIndex;
        const part = await env.SHARES.get(`shares/${id}/chunks/${index}`);
        const expectedSize = index === manifest.chunkCount - 1
          ? manifest.size - index * manifest.chunkSize
          : manifest.chunkSize;
        if (!part || part.size !== expectedSize) throw new Error(`File segment ${index + 1} is missing or has an invalid size.`);

        // Read and validate one bounded R2 part (8 MiB) at a time. Older
        // links remain readable; new links require their saved SHA-256 hash.
        const bytes = new Uint8Array(await part.arrayBuffer());
        if (bytes.byteLength !== expectedSize) throw new Error(`File segment ${index + 1} failed its size check.`);
        if (manifest.integrity === 'sha256-chunks-v1') {
          const expectedHash = part.customMetadata?.sha256 || '';
          if (!/^[a-f0-9]{64}$/i.test(expectedHash) || await sha256Bytes(bytes) !== expectedHash.toLowerCase()) {
            throw new Error(`File segment ${index + 1} failed its SHA-256 check.`);
          }
        }
        partIndex += 1;
        controller.enqueue(bytes);
      } catch (error) {
        controller.error(error);
      }
    }
  });

  const filename = encodeURIComponent(manifest.name).replace(/[\'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return new Response(stream, {
    headers: {
      'content-type': manifest.type || 'application/octet-stream',
      'content-length': String(manifest.size),
      'content-disposition': `attachment; filename="download"; filename*=UTF-8''${filename}`,
      'cache-control': 'private, no-store, max-age=0',
      'x-content-type-options': 'nosniff'
    }
  });
}

async function routeApi(request, env, url) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders() });
  if (url.pathname === '/api/health' && request.method === 'GET') {
    return json({ ok: true, service: 'lob-api', timestamp: Date.now(), turnConfigured: Boolean(env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN) });
  }
  if (url.pathname === '/api/ice' && request.method === 'GET') return getIceConfiguration(request, env);
  if (url.pathname === '/api/room/create' && request.method === 'POST') return createRoom(request, env);
  if (url.pathname === '/api/nearby/host' && request.method === 'POST') return nearbyHost(request, env);
  if (url.pathname === '/api/nearby/pulse' && request.method === 'POST') return nearbyPulse(request, env);
  if (url.pathname === '/api/nearby/leave' && request.method === 'POST') return nearbyLeave(request, env);
  if (url.pathname === '/api/nearby/connect' && request.method === 'POST') return nearbyConnect(request, env);
  if (url.pathname === '/api/nearby/join-local' && request.method === 'POST') return nearbyConnectLocal(request, env);
  if (url.pathname === '/api/room/join' && request.method === 'POST') return joinRoom(request, env);
  if (url.pathname === '/api/room/ws' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') return roomSocket(request, env, url);
  if (url.pathname === '/api/share/init' && request.method === 'POST') return shareInit(request, env);
  if (url.pathname === '/api/share/chunk' && request.method === 'PUT') return shareChunk(request, env, url);
  if (url.pathname === '/api/share/complete' && request.method === 'POST') return shareComplete(request, env);
  if (url.pathname === '/api/share/cancel' && request.method === 'POST') return cancelShare(request, env);
  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) {
        const response = await routeApi(request, env, url);
        // Always attach CORS headers to every API response, including responses
        // returned by Durable Objects and non-JSON error responses.
        return response.status === 101 ? response : withCors(response);
      }
      if (url.pathname.startsWith('/s/')) {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return new Response('Method not allowed', { status: 405 });
        }
        const response = await downloadShare(url.pathname.split('/')[2], env);
        if (request.method === 'HEAD' && response.status === 200) {
          return new Response(null, { status: 200, headers: response.headers });
        }
        return response;
      }
      if (url.pathname === '/' && (request.method === 'GET' || request.method === 'HEAD')) {
        return json({ ok: true, service: 'Lob API', website: 'Deploy the web client on Cloudflare Pages.' });
      }
      return new Response('Not found', { status: 404 });
    } catch (error) {
      console.error('Lob request failed:', error);
      if (url.pathname.startsWith('/api/')) {
        return withCors(json({ error: 'Unexpected server error. Check the Worker logs.' }, 500));
      }
      return new Response('Unexpected server error', { status: 500 });
    }
  }
};
