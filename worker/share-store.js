import { DurableObject } from 'cloudflare:workers';

const UPLOAD_SESSION_TTL_MS = 3 * 60 * 60 * 1000;

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store'
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function validId(value) {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
}

async function deleteChunkObjects(bucket, id, count) {
  if (!bucket || !validId(id)) return 0;
  const safeCount = Math.max(0, Math.min(512, Number(count) || 0));
  if (!safeCount) return 0;
  const keys = Array.from({ length: safeCount }, (_, index) => `shares/${id}/chunks/${index}`);
  await bucket.delete(keys);
  return keys.length;
}

export class ShareStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/init') {
      return this.initUpload(request);
    }
    if (request.method === 'POST' && url.pathname === '/upload') {
      return this.getUpload(request);
    }
    if (request.method === 'POST' && url.pathname === '/touch') {
      return this.touchUpload(request);
    }
    if (request.method === 'POST' && url.pathname === '/complete') {
      return this.completeUpload(request);
    }
    if (request.method === 'POST' && url.pathname === '/cancel') {
      return this.cancelUpload(request);
    }
    if (request.method === 'GET' && url.pathname === '/manifest') {
      return this.getManifest();
    }

    return json({ error: 'Not found' }, 404);
  }

  async initUpload(request) {
    const session = await request.json().catch(() => null);
    if (!session || !validId(session.id) || typeof session.tokenHash !== 'string' ||
        !Number.isSafeInteger(session.size) || session.size < 0 ||
        !Number.isInteger(session.chunkCount) || session.chunkCount < 0 || session.chunkCount > 512 ||
        !Number.isInteger(session.chunkSize) || session.chunkSize < 1) {
      return json({ error: 'Invalid upload session.' }, 400);
    }

    const currentUpload = await this.ctx.storage.get('upload');
    const currentShare = await this.ctx.storage.get('share');
    if ((currentUpload && currentUpload.expiresAt > Date.now()) ||
        (currentShare && currentShare.expiresAt > Date.now())) {
      return json({ error: 'This share session already exists.' }, 409);
    }

    await this.ctx.storage.put('upload', session);
    await this.ctx.storage.delete('share');
    await this.ctx.storage.setAlarm(session.expiresAt);
    return json({ ok: true });
  }

  async getUpload(request) {
    const body = await request.json().catch(() => ({}));
    const session = await this.ctx.storage.get('upload');
    if (!session || session.expiresAt <= Date.now() || body.tokenHash !== session.tokenHash) {
      return json({ error: 'Upload session expired or invalid.' }, 404);
    }
    return json({ ok: true, session });
  }

  async touchUpload(request) {
    const body = await request.json().catch(() => ({}));
    const session = await this.ctx.storage.get('upload');
    if (!session || session.expiresAt <= Date.now() || body.tokenHash !== session.tokenHash) {
      return json({ error: 'Upload session expired or invalid.' }, 404);
    }
    session.expiresAt = Date.now() + UPLOAD_SESSION_TTL_MS;
    await this.ctx.storage.put('upload', session);
    await this.ctx.storage.setAlarm(session.expiresAt);
    return json({ ok: true, expiresAt: session.expiresAt });
  }

  async completeUpload(request) {
    const body = await request.json().catch(() => ({}));
    const session = await this.ctx.storage.get('upload');
    if (!session || session.expiresAt <= Date.now() || body.tokenHash !== session.tokenHash) {
      return json({ error: 'Upload session expired or invalid.' }, 404);
    }

    const manifest = body.manifest;
    if (!manifest || manifest.id !== session.id ||
        !Number.isSafeInteger(manifest.size) || manifest.size !== session.size ||
        !Number.isInteger(manifest.chunkCount) || manifest.chunkCount !== session.chunkCount ||
        !Number.isFinite(manifest.expiresAt) || manifest.expiresAt <= Date.now()) {
      return json({ error: 'Invalid share manifest.' }, 400);
    }

    await this.ctx.storage.put('share', manifest);
    await this.ctx.storage.delete('upload');
    await this.ctx.storage.setAlarm(manifest.expiresAt);
    return json({ ok: true });
  }

  async cancelUpload(request) {
    const body = await request.json().catch(() => ({}));
    const session = await this.ctx.storage.get('upload');
    if (!session || body.tokenHash !== session.tokenHash) {
      return json({ ok: true, deletedChunks: 0 });
    }

    const deletedChunks = await deleteChunkObjects(this.env.SHARES, session.id, session.chunkCount);
    await this.ctx.storage.delete('upload');
    await this.ctx.storage.deleteAlarm();
    return json({ ok: true, deletedChunks });
  }

  async getManifest() {
    const manifest = await this.ctx.storage.get('share');
    if (!manifest) return json({ error: 'This download link does not exist or has expired.' }, 404);
    if (manifest.expiresAt <= Date.now()) {
      return json({ error: 'This download link has expired.' }, 410);
    }
    return json({ ok: true, manifest });
  }

  async alarm() {
    const now = Date.now();
    const upload = await this.ctx.storage.get('upload');
    const share = await this.ctx.storage.get('share');

    if (upload && upload.expiresAt <= now) {
      await deleteChunkObjects(this.env.SHARES, upload.id, upload.chunkCount);
      await this.ctx.storage.delete('upload');
    }
    if (share && share.expiresAt <= now) {
      await deleteChunkObjects(this.env.SHARES, share.id, share.chunkCount);
      await this.ctx.storage.delete('share');
    }

    const remainingUpload = await this.ctx.storage.get('upload');
    const remainingShare = await this.ctx.storage.get('share');
    const nextExpiry = Math.min(
      remainingUpload?.expiresAt || Infinity,
      remainingShare?.expiresAt || Infinity
    );
    if (Number.isFinite(nextExpiry)) {
      await this.ctx.storage.setAlarm(nextExpiry);
    }
  }
}
