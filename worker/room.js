import { DurableObject } from 'cloudflare:workers';

const ROOM_CODE_TTL_MS = 10 * 60 * 1000;
const ACTIVE_SESSION_TTL_MS = 2 * 60 * 60 * 1000;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/create') return this.createRoom(request);
    if (request.method === 'POST' && url.pathname === '/join') return this.joinRoom(request);
    if (url.pathname === '/ws' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') return this.openSocket(request);
    return new Response('Not found', { status: 404 });
  }

  async createRoom(request) {
    const body = await request.json().catch(() => ({}));
    const existing = await this.ctx.storage.get('room');
    if (existing && existing.expiresAt > Date.now()) return json({ error: 'Code already in use' }, 409);
    if (!/^[0-9]{6}$/.test(body.code || '') || typeof body.hostToken !== 'string' || body.hostToken.length < 32) {
      return json({ error: 'Invalid room setup' }, 400);
    }
    const room = {
      code: body.code,
      hostToken: body.hostToken,
      guestToken: null,
      approved: false,
      hostName: String(body.deviceName || 'Device').slice(0, 40),
      guestName: null,
      createdAt: Date.now(),
      expiresAt: Date.now() + ROOM_CODE_TTL_MS
    };
    await this.ctx.storage.put('room', room);
    await this.ctx.storage.setAlarm(room.expiresAt);
    return json({ ok: true });
  }

  async joinRoom(request) {
    const body = await request.json().catch(() => ({}));
    const room = await this.ctx.storage.get('room');
    if (!room || room.expiresAt <= Date.now()) return json({ error: 'This code has expired or does not exist.' }, 404);
    if (room.guestToken) return json({ error: 'Someone is already using this code. Ask for a new code.' }, 409);
    if (typeof body.guestToken !== 'string' || body.guestToken.length < 32) return json({ error: 'Invalid join request.' }, 400);
    room.guestToken = body.guestToken;
    room.guestName = String(body.deviceName || 'Device').slice(0, 40);
    room.approved = false;
    await this.ctx.storage.put('room', room);
    return json({ ok: true });
  }

  async openSocket(request) {
    const url = new URL(request.url);
    const token = url.searchParams.get('token') || '';
    const room = await this.ctx.storage.get('room');
    if (!room || room.expiresAt <= Date.now()) return new Response('Room expired', { status: 410 });

    let role = null;
    if (token && token === room.hostToken) role = 'host';
    if (token && token === room.guestToken) role = 'guest';
    if (!role) return new Response('Unauthorized', { status: 401 });
    if (this.ctx.getWebSockets(role).length > 0) return new Response('This device is already connected to the room.', { status: 409 });

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role });
    server.send(JSON.stringify({ type: 'ready', role }));

    if (role === 'guest' && this.ctx.getWebSockets('host').length > 0) {
      this.notifyHost(room.guestName || 'A device');
    }
    if (role === 'host' && room.guestToken && this.ctx.getWebSockets('guest').length > 0) {
      this.notifyHost(room.guestName || 'A device');
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  notifyHost(deviceName) {
    this.sendToRole('host', { type: 'peer-request', deviceName });
  }

  sendToRole(role, message) {
    const serialized = JSON.stringify(message);
    for (const socket of this.ctx.getWebSockets(role)) {
      try { socket.send(serialized); } catch { /* disconnected socket */ }
    }
  }

  async webSocketMessage(socket, rawMessage) {
    const attachment = socket.deserializeAttachment() || {};
    const role = attachment.role;
    if (role !== 'host' && role !== 'guest') return;
    let message;
    try {
      const text = typeof rawMessage === 'string' ? rawMessage : new TextDecoder().decode(rawMessage);
      message = JSON.parse(text);
    } catch {
      socket.send(JSON.stringify({ type: 'error', message: 'Invalid message.' }));
      return;
    }

    const room = await this.ctx.storage.get('room');
    if (!room || room.expiresAt <= Date.now()) {
      socket.close(1000, 'Room expired');
      return;
    }

    if (message.type === 'join-request' && role === 'guest') {
      room.guestName = String(message.deviceName || room.guestName || 'Device').slice(0, 40);
      await this.ctx.storage.put('room', room);
      this.notifyHost(room.guestName);
      return;
    }

    if (message.type === 'approve' && role === 'host') {
      room.approved = true;
      room.expiresAt = Date.now() + ACTIVE_SESSION_TTL_MS;
      await this.ctx.storage.put('room', room);
      await this.ctx.storage.setAlarm(room.expiresAt);
      this.sendToRole('guest', { type: 'approved', hostName: room.hostName });
      return;
    }

    if (message.type === 'reject' && role === 'host') {
      for (const guestSocket of this.ctx.getWebSockets('guest')) {
        try {
          guestSocket.send(JSON.stringify({ type: 'rejected' }));
          guestSocket.close(1008, 'Connection declined');
        } catch { /* guest already disconnected */ }
      }
      room.guestToken = null;
      room.guestName = null;
      room.approved = false;
      await this.ctx.storage.put('room', room);
      return;
    }

    if (message.type === 'signal' && room.approved) {
      const target = role === 'host' ? 'guest' : 'host';
      this.sendToRole(target, { type: 'signal', payload: message.payload });
      return;
    }

    if (message.type === 'leave') {
      this.sendToRole(role === 'host' ? 'guest' : 'host', { type: 'peer-left' });
    }
  }

  async webSocketClose(socket) {
    const attachment = socket.deserializeAttachment() || {};
    const role = attachment.role;
    if (role !== 'host' && role !== 'guest') return;
    this.sendToRole(role === 'host' ? 'guest' : 'host', { type: 'peer-left' });
    if (role === 'guest') {
      const room = await this.ctx.storage.get('room');
      if (room) {
        room.guestToken = null;
        room.guestName = null;
        room.approved = false;
        await this.ctx.storage.put('room', room);
      }
    }
  }

  async webSocketError(socket) {
    try { socket.close(1011, 'Socket error'); } catch { /* already closed */ }
  }

  async alarm() {
    for (const socket of this.ctx.getWebSockets()) {
      try { socket.close(1000, 'Pairing code expired'); } catch { /* ignored */ }
    }
    await this.ctx.storage.deleteAll();
  }
}
