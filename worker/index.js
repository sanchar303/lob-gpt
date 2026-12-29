import { Room } from './room.js';
import { UploadGuard } from './guard.js';

export { Room, UploadGuard };

const MAX_LINK_BYTES = 4 * 1024 * 1024 * 1024;
const LINK_CHUNK_BYTES = 8 * 1024 * 1024;
const SHARE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const UPLOAD_SESSION_TTL_MS = 3 * 60 * 60 * 1000;

function corsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
    'access-control-allow-headers': 'Content-Type',
    'access-control-max-age': '86400'
  };
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...corsHeaders(), ...extraHeaders }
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

function safeFileName(value) {
  return String(value || 'download').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 220) || 'download';
}

function roomStub(env, code) {
  const id = env.ROOMS.idFromName(code);
  return env.ROOMS.get(id);
}

async function networkGuard(request, env) {
  const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
  const ipKey = await sha256(clientIp);
  const id = env.UPLOAD_GUARDS.idFromName(ipKey);
  return env.UPLOAD_GUARDS.get(id);
}

async function createRoomRecord(env, deviceName, mode) {
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const code = randomCode();
    const token = randomToken();
    const result = await roomStub(env, code).fetch('https://room.internal/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, hostToken: token, deviceName, mode })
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
  const created = await createRoomRecord(env, String(body.deviceName || 'Device').slice(0, 40), 'nearby');
  if (!created) return json({ error: 'Could not start nearby discovery. Please retry.' }, 503);
  const guard = await networkGuard(request, env);
  const registered = await guard.fetch('https://guard.internal/nearby/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...created, deviceId: body.deviceId, deviceName: body.deviceName })
  });
  if (!registered.ok) {
    await roomStub(env, created.code).fetch('https://room.internal/extend', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: created.token })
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
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: body.token })
  });
  if (!extended.ok) return json({ error: 'Nearby session expired. Restarting discovery is required.' }, 410);

  const guard = await networkGuard(request, env);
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
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceId: body.deviceId })
  });
  const result = await listed.json().catch(() => ({}));
  return json({ ok: true, devices: result.devices || [], checkedAt: Date.now() });
}

async function nearbyLeave(request, env) {
  const body = await request.json().catch(() => ({}));
  if (!validDeviceId(body.deviceId)) return json({ ok: true });
  const guard = await networkGuard(request, env);
  return guard.fetch('https://guard.internal/nearby/leave', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceId: body.deviceId })
  });
}

async function nearbyConnect(request, env) {
  const body = await request.json().catch(() => ({}));
  if (!validDeviceId(body.targetId)) return json({ error: 'Select a valid nearby device.' }, 400);
  const guard = await networkGuard(request, env);
  const resolved = await guard.fetch('https://guard.internal/nearby/resolve', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ targetId: body.targetId })
  });
  const target = await resolved.json().catch(() => ({}));
  if (!resolved.ok || !target.device) return json({ error: target.error || 'That device is no longer available.' }, resolved.status || 404);

  const guestToken = randomToken();
  const joined = await roomStub(env, target.device.code).fetch('https://room.internal/join', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ guestToken, deviceName: String(body.deviceName || 'Device').slice(0, 40), source: 'nearby' })
  });
  const result = await joined.json().catch(() => ({}));
  if (!joined.ok) return json({ error: result.error || 'Could not connect to that device.' }, joined.status);
  return json({ code: target.device.code, token: guestToken, peerName: target.device.deviceName, mode: 'nearby' });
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

async function shareInit(request, env) {
  if (!env.SHARES) return json({ error: 'Share storage is not configured.' }, 503);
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
  await env.SHARES.put(`uploads/${id}.json`, JSON.stringify(session), { httpMetadata: { contentType: 'application/json' } });
  return json({ id, token, chunkSize: LINK_CHUNK_BYTES, chunkCount });
}

async function readUploadSession(env, id, token) {
  if (!/^[a-f0-9]{32}$/.test(id || '') || !token) return null;
  const object = await env.SHARES.get(`uploads/${id}.json`);
  if (!object) return null;
  const session = await object.json();
  if (session.expiresAt <= Date.now()) return null;
  if (await sha256(token) !== session.tokenHash) return null;
  return session;
}

async function shareChunk(request, env, url) {
  const id = url.searchParams.get('id') || '';
  const token = url.searchParams.get('token') || '';
  const index = Number(url.searchParams.get('index'));
  const session = await readUploadSession(env, id, token);
  if (!session) return json({ error: 'Upload session expired or invalid.' }, 404);
  if (!Number.isInteger(index) || index < 0 || index >= session.chunkCount) return json({ error: 'Invalid chunk index.' }, 400);
  const expected = index === session.chunkCount - 1 ? session.size - index * session.chunkSize : session.chunkSize;
  if (!request.body) return json({ error: 'Chunk body is missing.' }, 400);
  let receivedBytes = 0;
  const boundedBody = request.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      receivedBytes += chunk.byteLength;
      if (receivedBytes > expected) throw new Error('Chunk exceeded its allowed size.');
      controller.enqueue(chunk);
    },
    flush() {
      if (receivedBytes !== expected) throw new Error('Chunk size did not match the expected size.');
    }
  }));
  try {
    await env.SHARES.put(`shares/${id}/chunks/${index}`, boundedBody, { httpMetadata: { contentType: 'application/octet-stream' } });
  } catch (error) {
    return json({ error: error.message || 'Could not store this upload part.' }, 400);
  }
  return json({ ok: true, index });
}

async function shareComplete(request, env, url) {
  const body = await request.json().catch(() => ({}));
  const session = await readUploadSession(env, String(body.id || ''), String(body.token || ''));
  if (!session) return json({ error: 'Upload session expired or invalid.' }, 404);
  for (let offset = 0; offset < session.chunkCount; offset += 32) {
    const indexes = Array.from({ length: Math.min(32, session.chunkCount - offset) }, (_, item) => offset + item);
    const parts = await Promise.all(indexes.map((index) => env.SHARES.head(`shares/${session.id}/chunks/${index}`)));
    const missing = parts.findIndex((part, position) => {
      if (!part) return true;
      const chunkIndex = indexes[position];
      const expectedSize = chunkIndex === session.chunkCount - 1 ? session.size - chunkIndex * session.chunkSize : session.chunkSize;
      return part.size !== expectedSize;
    });
    if (missing !== -1) return json({ error: `Upload is incomplete or invalid at part ${indexes[missing] + 1}.` }, 409);
  }
  const manifest = {
    id: session.id,
    name: session.name,
    size: session.size,
    type: session.type,
    chunkSize: session.chunkSize,
    chunkCount: session.chunkCount,
    createdAt: Date.now(),
    expiresAt: Date.now() + SHARE_TTL_MS
  };
  await env.SHARES.put(`shares/${session.id}/manifest.json`, JSON.stringify(manifest), { httpMetadata: { contentType: 'application/json' } });
  await env.SHARES.delete(`uploads/${session.id}.json`);
  const shareUrl = new URL(`/s/${session.id}`, request.url).toString();
  return json({ ok: true, url: shareUrl, expiresAt: manifest.expiresAt });
}

async function downloadShare(id, env) {
  if (!/^[a-f0-9]{32}$/.test(id || '')) return new Response('Not found', { status: 404 });
  const manifestObject = await env.SHARES.get(`shares/${id}/manifest.json`);
  if (!manifestObject) return new Response('This download link does not exist or has expired.', { status: 404 });
  const manifest = await manifestObject.json();
  if (manifest.expiresAt <= Date.now()) return new Response('This download link has expired.', { status: 410 });

  let partIndex = 0;
  let activeReader = null;
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        while (true) {
          if (activeReader) {
            const { done, value } = await activeReader.read();
            if (!done) {
              controller.enqueue(value);
              return;
            }
            activeReader = null;
            partIndex += 1;
          }
          if (partIndex >= manifest.chunkCount) {
            controller.close();
            return;
          }
          const part = await env.SHARES.get(`shares/${id}/chunks/${partIndex}`);
          if (!part) throw new Error('A file segment is missing.');
          activeReader = part.body.getReader();
        }
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      try { await activeReader?.cancel(); } catch { /* stream already closed */ }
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
  if (url.pathname === '/api/health' && request.method === 'GET') return json({ ok: true, service: 'lob-api', timestamp: Date.now(), turnConfigured: Boolean(env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN) });
  if (url.pathname === '/api/ice' && request.method === 'GET') return getIceConfiguration(request, env);
  if (url.pathname === '/api/room/create' && request.method === 'POST') return createRoom(request, env);
  if (url.pathname === '/api/nearby/host' && request.method === 'POST') return nearbyHost(request, env);
  if (url.pathname === '/api/nearby/pulse' && request.method === 'POST') return nearbyPulse(request, env);
  if (url.pathname === '/api/nearby/leave' && request.method === 'POST') return nearbyLeave(request, env);
  if (url.pathname === '/api/nearby/connect' && request.method === 'POST') return nearbyConnect(request, env);
  if (url.pathname === '/api/room/join' && request.method === 'POST') return joinRoom(request, env);
  if (url.pathname === '/api/room/ws' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') return roomSocket(request, env, url);
  if (url.pathname === '/api/share/init' && request.method === 'POST') return shareInit(request, env);
  if (url.pathname === '/api/share/chunk' && request.method === 'PUT') return shareChunk(request, env, url);
  if (url.pathname === '/api/share/complete' && request.method === 'POST') return shareComplete(request, env, url);
  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) return await routeApi(request, env, url);
      if (url.pathname.startsWith('/s/')) {
        if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
        const response = await downloadShare(url.pathname.split('/')[2], env);
        if (request.method === 'HEAD' && response.status === 200) return new Response(null, { status: 200, headers: response.headers });
        return response;
      }
      if (url.pathname === '/' && (request.method === 'GET' || request.method === 'HEAD')) {
        return json({ ok: true, service: 'Lob API', website: 'Deploy the web client on Cloudflare Pages.' });
      }
      return new Response('Not found', { status: 404 });
    } catch (error) {
      console.error('Lob request failed:', error);
      if (url.pathname.startsWith('/api/')) return json({ error: 'Unexpected server error. Check the Worker logs.' }, 500);
      return new Response('Unexpected server error', { status: 500 });
    }
  }
};
