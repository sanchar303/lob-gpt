import { DurableObject } from 'cloudflare:workers';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_UPLOADS_PER_DAY = 10;
const MAX_RESERVED_BYTES_PER_DAY = 20 * 1024 * 1024 * 1024;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}

export class UploadGuard extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
  }

  async fetch(request) {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/reserve') return new Response('Not found', { status: 404 });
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
}
