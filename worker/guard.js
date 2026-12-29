import { DurableObject } from 'cloudflare:workers';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_UPLOADS_PER_DAY = 10;
const MAX_RESERVED_BYTES_PER_DAY = 20 * 1024 * 1024 * 1024;
const PRESENCE_TTL_MS = 20 * 1000;
const JOIN_WINDOW_MS = 60 * 1000;
const MAX_JOIN_ATTEMPTS = 12;
const TURN_WINDOW_MS = 60 * 1000;
const MAX_TURN_ISSUES_PER_MINUTE = 30;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}

function cleanName(value) {
  return String(value || 'Device').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 28) || 'Device';
}

function validDeviceId(value) {
  return typeof value === 'string' && /^[a-f0-9-]{16,64}$/i.test(value);
}

export class UploadGuard extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });

    if (url.pathname === '/reserve') return this.reserveUpload(request);
    if (url.pathname === '/join-attempt') return this.recordJoinAttempt();
    if (url.pathname === '/turn-credentials') return this.rateLimitTurnCredentials();
    if (url.pathname === '/nearby/register') return this.registerNearby(request);
    if (url.pathname === '/nearby/list') return this.listNearby(request);
    if (url.pathname === '/nearby/resolve') return this.resolveNearby(request);
    if (url.pathname === '/nearby/leave') return this.leaveNearby(request);
    return new Response('Not found', { status: 404 });
  }

  async reserveUpload(request) {
    const body = await request.json().catch(() => ({}));
    const size = Number(body.size);
    if (!Number.isSafeInteger(size) || size < 0) return json({ error: 'Invalid upload size.' }, 400);

    const day = Math.floor(Date.now() / DAY_MS);
    let usage = await this.ctx.storage.get('daily-usage');
    if (!usage || usage.day !== day) usage = { day, uploads: 0, bytes: 0 };

    if (usage.uploads >= MAX_UPLOADS_PER_DAY || usage.bytes + size > MAX_RESERVED_BYTES_PER_DAY) {
      return json({ error: 'This network has reached its anonymous share-link allowance for today. Try again tomorrow.' }, 429);
    }

    usage.uploads += 1;
    usage.bytes += size;
    await this.ctx.storage.put('daily-usage', usage);
    return json({ ok: true, remainingUploads: MAX_UPLOADS_PER_DAY - usage.uploads });
  }

  async recordJoinAttempt() {
    const now = Date.now();
    const attempts = (await this.ctx.storage.get('join-attempts') || []).filter((time) => now - time < JOIN_WINDOW_MS);
    if (attempts.length >= MAX_JOIN_ATTEMPTS) {
      return json({ error: 'Too many PIN attempts from this network. Wait one minute and try again.' }, 429);
    }
    attempts.push(now);
    await this.ctx.storage.put('join-attempts', attempts);
    return json({ ok: true, remaining: MAX_JOIN_ATTEMPTS - attempts.length });
  }

  async rateLimitTurnCredentials() {
    const now = Date.now();
    const attempts = (await this.ctx.storage.get('turn-credential-attempts') || []).filter((time) => now - time < TURN_WINDOW_MS);
    if (attempts.length >= MAX_TURN_ISSUES_PER_MINUTE) {
      return json({ error: 'Too many relay credential requests. Wait a minute and retry.' }, 429);
    }
    attempts.push(now);
    await this.ctx.storage.put('turn-credential-attempts', attempts);
    return json({ ok: true, remaining: MAX_TURN_ISSUES_PER_MINUTE - attempts.length });
  }

  async registerNearby(request) {
    const body = await request.json().catch(() => ({}));
    if (!validDeviceId(body.deviceId) || !/^\d{4}$/.test(String(body.code || '')) || typeof body.token !== 'string' || body.token.length < 32) {
      return json({ error: 'Invalid nearby-device registration.' }, 400);
    }

    const device = {
      deviceId: body.deviceId,
      deviceName: cleanName(body.deviceName),
      code: String(body.code),
      token: body.token,
      updatedAt: Date.now()
    };
    await this.ctx.storage.put(`nearby:${device.deviceId}`, device);
    return json({ ok: true });
  }

  async listNearby(request) {
    const body = await request.json().catch(() => ({}));
    const currentId = String(body.deviceId || '');
    const now = Date.now();
    const entries = await this.ctx.storage.list({ prefix: 'nearby:' });
    const devices = [];

    for (const [key, device] of entries) {
      if (!device || now - Number(device.updatedAt || 0) > PRESENCE_TTL_MS) {
        await this.ctx.storage.delete(key);
        continue;
      }
      if (device.deviceId === currentId) continue;
      devices.push({ deviceId: device.deviceId, name: device.deviceName, lastSeen: device.updatedAt });
    }

    devices.sort((a, b) => b.lastSeen - a.lastSeen);
    return json({ ok: true, devices: devices.slice(0, 24), checkedAt: now });
  }

  async resolveNearby(request) {
    const body = await request.json().catch(() => ({}));
    const targetId = String(body.targetId || '');
    if (!validDeviceId(targetId)) return json({ error: 'Invalid device.' }, 400);
    const device = await this.ctx.storage.get(`nearby:${targetId}`);
    if (!device || Date.now() - Number(device.updatedAt || 0) > PRESENCE_TTL_MS) {
      if (device) await this.ctx.storage.delete(`nearby:${targetId}`);
      return json({ error: 'That device is no longer available. Refresh nearby devices.' }, 404);
    }
    return json({ ok: true, device });
  }

  async leaveNearby(request) {
    const body = await request.json().catch(() => ({}));
    const deviceId = String(body.deviceId || '');
    if (validDeviceId(deviceId)) await this.ctx.storage.delete(`nearby:${deviceId}`);
    return json({ ok: true });
  }
}
