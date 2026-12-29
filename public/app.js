(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const DEFAULT_DEVICE_NAME = 'My device';
  const DEVICE_STORAGE_KEY = 'lob.deviceName';
  const DEVICE_ID_KEY = 'lob.deviceId';
  const API_STORAGE_KEY = 'lob.apiBase';
  const CHUNK_BYTES = 48 * 1024;
  const SEND_BUFFER_LIMIT = 1024 * 1024;
  const NATIVE_WRITE_BATCH = 192 * 1024;
  const MAX_DIRECT_MOBILE = 300 * 1024 * 1024;
  const MAX_DIRECT_DESKTOP = 1024 * 1024 * 1024;
  const MAX_LINK_BYTES = 4 * 1024 * 1024 * 1024;
  const LINK_CHUNK_BYTES = 8 * 1024 * 1024;
  const PIN_TTL_MS = 5 * 60 * 1000;
  const PRESENCE_INTERVAL_MS = 3000;
  const HEALTH_INTERVAL_MS = 30000;

  const state = {
    apiBase: '',
    deviceName: '',
    deviceId: '',
    roomCode: null,
    roomToken: null,
    roomSocket: null,
    role: null,
    sessionMode: null,
    peerConnection: null,
    dataChannel: null,
    pendingCandidates: [],
    remoteMaxReceive: 0,
    peerName: 'Other device',
    nearbyTimer: null,
    nearbyDevices: [],
    localNearbyDevices: new Map(),
    nativeDiscoveryStarted: false,
    nearbyStarting: false,
    nearbyRefreshing: false,
    roomTimer: null,
    healthTimer: null,
    incomingOffer: null,
    peerConnectionPromise: null,
    connectionGeneration: 0,
    iceServersCache: null,
    iceServersExpiresAt: 0,
    nearbySignature: '',
    healthCheckInFlight: false,
    isSending: false,
    selectedFiles: [],
    receiving: null,
    acceptedTransferId: null,
    acceptedOffer: null,
    pendingFileResult: null,
    pendingOutgoingOffer: null,
    progressPaintAt: 0,
    writeWakeLock: null,
    toastTimer: null,
    intentionalSockets: new WeakSet(),
    suppressNearbyRestart: false,
    connectionTimeout: null
  };

  function makeDeviceId() {
    return crypto.randomUUID().replace(/-/g, '');
  }

  function getApiBase() {
    const saved = localStorage.getItem(API_STORAGE_KEY);
    const configured = window.LOB_CONFIG?.API_BASE || '';
    return String(saved || configured || window.location.origin).replace(/\/$/, '');
  }

  function cleanDeviceName(value) {
    return String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 28);
  }

  async function sha256Hex(value) {
    const digest = await crypto.subtle.digest('SHA-256', value);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function safeName(value) {
    return String(value || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 180) || 'file';
  }

  async function api(path, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeout || 12000);
    const headers = new Headers(options.headers || {});
    if (options.body && !(options.body instanceof Blob) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    headers.set('Accept', 'application/json');
    try {
      const response = await fetch(`${state.apiBase}${path}`, {
        ...options,
        headers,
        signal: options.signal || controller.signal,
        cache: 'no-store'
      });
      const type = response.headers.get('content-type') || '';
      const payload = type.includes('application/json') ? await response.json() : { error: await response.text() };
      if (!response.ok) throw new Error(payload.error || payload.message || `Request failed (${response.status})`);
      return payload;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('The server took too long to respond. Check your connection and retry.');
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
    return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
  }

  function setActivity(message) {
    if ($('activityText')) $('activityText').textContent = message;
    const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if ($('activityTime')) $('activityTime').textContent = stamp;
    if ($('liveUpdated')) $('liveUpdated').textContent = `Updated ${stamp}`;
  }

  function showToast(message, duration = 3000) {
    const toast = $('toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => toast.classList.remove('show'), duration);
  }

  function updateIdentity() {
    const name = state.deviceName || 'This device';
    $('yourDeviceName').textContent = name;
    $('yourDeviceAvatar').textContent = name.charAt(0).toUpperCase() || 'L';
  }

  function setConnectionStatus(label, kind = '') {
    $('connectionStatusText').textContent = label;
    $('connectionStatus').classList.toggle('online', kind === 'online');
    $('connectionStatus').classList.toggle('connected', kind === 'connected');
  }

  function updateNetworkInfo() {
    if (!navigator.onLine) {
      $('nearbyState').textContent = 'No internet';
      return;
    }
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    const type = conn?.effectiveType;
    $('nearbyState').textContent = type ? `Online · ${String(type).toUpperCase()}` : 'Online';
  }

  async function checkServerHealth() {
    if (state.healthCheckInFlight || document.visibilityState === 'hidden') return;
    state.healthCheckInFlight = true;
    const started = performance.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5500);
    try {
      const response = await fetch(`${state.apiBase}/api/health`, { cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (!payload.ok) throw new Error('Health check failed');
      const latency = Math.max(1, Math.round(performance.now() - started));
      $('serverStatus').classList.add('online');
      $('serverStatus').classList.remove('offline');
      const relayReady = Boolean(payload.turnConfigured);
      $('serverStatusText').textContent = relayReady ? 'Worker · TURN configured' : 'Worker online';
      $('serverLatency').textContent = `${latency} ms`;
      $('serverValue').textContent = relayReady
        ? `Online · ${latency} ms · TURN configured`
        : `Online · ${latency} ms · STUN only`;
      $('liveUpdated').textContent = `${latency} ms response`;
      document.documentElement.dataset.relay = relayReady ? 'ready' : 'stun-only';
    } catch {
      $('serverStatus').classList.remove('online');
      $('serverStatus').classList.add('offline');
      $('serverStatusText').textContent = navigator.onLine ? 'Service unavailable' : 'Offline';
      $('serverLatency').textContent = '';
      $('serverValue').textContent = navigator.onLine ? 'Not responding' : 'No internet';
      $('nearbyState').textContent = 'Waiting for service';
      document.documentElement.dataset.relay = 'unknown';
    } finally {
      clearTimeout(timeout);
      state.healthCheckInFlight = false;
      updateNetworkInfo();
    }
  }

  function initializeAndroidDownload() {
    const link = $('androidDownloadButton');
    const isAndroid = /Android/i.test(navigator.userAgent);
    const raw = window.LOB_CONFIG?.APK_URL || '';
    $('androidCard').classList.toggle('android-detected', isAndroid);
    if (!raw) {
      $('androidBuildStatus').textContent = 'The public Android download has not been configured yet.';
      $('androidDownloadLabel').textContent = 'APK unavailable';
      link.classList.add('is-disabled');
      link.setAttribute('aria-disabled', 'true');
      link.removeAttribute('href');
      return;
    }
    try {
      const url = new URL(raw);
      if (url.protocol !== 'https:') throw new Error('HTTPS required');
      link.href = url.toString();
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.classList.remove('is-disabled');
      link.removeAttribute('aria-disabled');
      $('androidBuildStatus').textContent = isAndroid ? 'Download the latest Android build.' : 'Latest Android build · direct download.';
      $('androidDownloadLabel').textContent = isAndroid ? 'Install Lob' : 'Download APK';
    } catch {
      $('androidBuildStatus').textContent = 'The APK_URL in config.js is not a valid HTTPS URL.';
      $('androidDownloadLabel').textContent = 'Check APK link';
      link.classList.add('is-disabled');
      link.setAttribute('aria-disabled', 'true');
      link.removeAttribute('href');
    }
  }

  function renderNearbyDevices(devices) {
    const holder = $('nearbyDevices');
    state.nearbyDevices = Array.isArray(devices) ? devices : [];
    const combined = new Map(state.nearbyDevices.map((device) => [device.deviceId, device]));
    for (const [deviceId, device] of state.localNearbyDevices) {
      combined.set(deviceId, { ...combined.get(deviceId), ...device, localCode: device.localCode });
    }
    const visibleDevices = [...combined.values()].filter((device) => device.deviceId !== state.deviceId);
    const signature = visibleDevices.map((device) => `${device.deviceId}:${device.name}:${device.localCode || ''}`).join('|');
    if (signature === state.nearbySignature) {
      $('nearbyEmpty').classList.toggle('hidden', visibleDevices.length > 0);
      $('nearbyState').textContent = visibleDevices.length
        ? `${visibleDevices.length} device${visibleDevices.length === 1 ? '' : 's'} found`
        : (state.nearbyStarting ? 'Searching…' : 'Ready · scanning');
      return;
    }
    state.nearbySignature = signature;
    holder.replaceChildren();
    $('nearbyEmpty').classList.toggle('hidden', visibleDevices.length > 0);
    $('nearbyState').textContent = visibleDevices.length
      ? `${visibleDevices.length} device${visibleDevices.length === 1 ? '' : 's'} found`
      : (state.nearbyStarting ? 'Searching…' : 'Ready · scanning');
    $('nearbyFootText').textContent = visibleDevices.some((device) => device.localCode)
      ? 'Devices on this Wi-Fi can connect without entering a PIN.'
      : visibleDevices.length
        ? 'Select a device to pair. The other device will see your name.'
      : 'This device is visible while Lob stays open.';

    for (const device of visibleDevices) {
      const card = document.createElement('article');
      card.className = 'nearby-device';
      const avatar = document.createElement('span');
      avatar.className = 'nearby-avatar';
      avatar.textContent = String(device.name || 'D').charAt(0).toUpperCase();
      const copy = document.createElement('span');
      copy.className = 'nearby-device-copy';
      const name = document.createElement('strong');
      name.textContent = device.name || 'Nearby device';
      const note = document.createElement('span');
      note.textContent = device.localCode ? 'Nearby · same Wi-Fi' : 'Nearby · shared network';
      copy.append(name, note);
      const button = document.createElement('button');
      button.className = 'nearby-connect';
      button.type = 'button';
      button.textContent = 'Connect';
      button.addEventListener('click', () => {
        if (device.localCode) connectNearbyLocalDevice(device, button);
        else connectNearbyDevice(device.deviceId, button);
      });
      card.append(avatar, copy, button);
      holder.append(card);
    }
  }

  function bindNativeDiscoveryListeners() {
    if (!window.LobNative?.isNativePlatform?.() || !window.LobDiscovery?.addListener) return;
    window.LobDiscovery.addListener('deviceFound', (device) => {
      const deviceId = String(device?.deviceId || '');
      const code = String(device?.code || '');
      if (!/^[a-f0-9-]{16,64}$/i.test(deviceId) || !/^\d{4}$/.test(code) || deviceId === state.deviceId) return;
      state.localNearbyDevices.set(deviceId, {
        deviceId,
        name: cleanDeviceName(device.name) || 'Nearby device',
        localCode: code
      });
      renderNearbyDevices(state.nearbyDevices);
    }).catch((error) => console.warn('Could not listen for local Lob devices:', error));
    window.LobDiscovery.addListener('deviceLost', (device) => {
      const deviceId = String(device?.deviceId || '');
      if (deviceId) state.localNearbyDevices.delete(deviceId);
      renderNearbyDevices(state.nearbyDevices);
    }).catch((error) => console.warn('Could not listen for local device changes:', error));
    window.LobDiscovery.addListener('discoveryError', (event) => {
      console.warn('Android nearby discovery:', event?.message || 'Discovery encountered an error.');
    }).catch(() => {});
  }

  async function startNativeNearbyDiscovery() {
    if (!window.LobNative?.isNativePlatform?.() || !window.LobDiscovery?.start || !state.roomCode) return false;
    try {
      await window.LobDiscovery.start({
        deviceId: state.deviceId,
        deviceName: state.deviceName,
        code: state.roomCode
      });
      state.nativeDiscoveryStarted = true;
      return true;
    } catch (error) {
      state.nativeDiscoveryStarted = false;
      console.warn('Android local-network discovery could not start:', error);
      return false;
    }
  }

  async function stopNativeNearbyDiscovery() {
    if (state.nativeDiscoveryStarted && window.LobDiscovery?.stop) {
      try { await window.LobDiscovery.stop(); }
      catch (error) { console.warn('Android local discovery did not stop cleanly:', error); }
    }
    state.nativeDiscoveryStarted = false;
    if (state.localNearbyDevices.size) {
      state.localNearbyDevices.clear();
      state.nearbySignature = '';
      renderNearbyDevices(state.nearbyDevices);
    }
  }

  async function startNearbyDiscovery() {
    if (state.nearbyStarting || state.roomSocket || !navigator.onLine) return;
    state.nearbyStarting = true;
    setConnectionStatus('Starting discovery');
    $('nearbyState').textContent = 'Starting…';
    try {
      const result = await api('/api/nearby/host', {
        method: 'POST',
        body: JSON.stringify({ deviceId: state.deviceId, deviceName: state.deviceName })
      });
      state.roomCode = result.code;
      state.roomToken = result.token;
      state.role = 'host';
      state.sessionMode = 'nearby';
      await connectRoomSocket();
      const localDiscovery = await startNativeNearbyDiscovery();
      setConnectionStatus('Discoverable', 'online');
      setActivity(localDiscovery
        ? 'Discoverable on this Wi-Fi and across the same public network.'
        : 'Discoverable to Lob devices sharing the same public network connection.');
      await pulseNearby();
      clearInterval(state.nearbyTimer);
      state.nearbyTimer = setInterval(pulseNearby, PRESENCE_INTERVAL_MS);
    } catch (error) {
      await stopNativeNearbyDiscovery();
      setConnectionStatus('Discovery unavailable');
      $('nearbyState').textContent = 'Retrying…';
      setActivity(`Nearby discovery could not start: ${error.message}`);
      setTimeout(() => {
        if (!state.roomSocket && navigator.onLine) startNearbyDiscovery();
      }, 9000);
    } finally {
      state.nearbyStarting = false;
    }
  }

  async function pulseNearby() {
    if (state.nearbyRefreshing || state.sessionMode !== 'nearby' || !state.roomCode || !state.roomToken) return;
    state.nearbyRefreshing = true;
    try {
      const result = await api('/api/nearby/pulse', {
        method: 'POST',
        timeout: 8000,
        body: JSON.stringify({ deviceId: state.deviceId, deviceName: state.deviceName, code: state.roomCode, token: state.roomToken })
      });
      renderNearbyDevices(result.devices || []);
      if (!state.peerConnection) setConnectionStatus('Discoverable', 'online');
    } catch (error) {
      if (/expired|session/i.test(error.message) && !state.peerConnection) {
        stopNearbyTimers();
        closeRoomSocket();
        state.roomCode = null;
        state.roomToken = null;
        state.role = null;
        state.sessionMode = null;
        setTimeout(startNearbyDiscovery, 400);
      } else {
        $('nearbyState').textContent = 'Reconnecting…';
      }
    } finally {
      state.nearbyRefreshing = false;
    }
  }

  function stopNearbyTimers() {
    clearInterval(state.nearbyTimer);
    state.nearbyTimer = null;
  }

  async function unregisterNearby() {
    if (!state.deviceId) return;
    try { await api('/api/nearby/leave', { method: 'POST', timeout: 4500, body: JSON.stringify({ deviceId: state.deviceId }) }); }
    catch { /* Presence expires naturally if the device disappears. */ }
  }

  async function stopNearbyDiscovery() {
    stopNearbyTimers();
    await stopNativeNearbyDiscovery();
    if (state.sessionMode === 'nearby' && state.role === 'host') {
      await unregisterNearby();
      closeRoomSocket();
      state.roomCode = null;
      state.roomToken = null;
      state.role = null;
      state.sessionMode = null;
    }
  }

  function websocketUrl(code, token) {
    const url = new URL('/api/room/ws', state.apiBase);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('code', code);
    url.searchParams.set('token', token);
    return url.toString();
  }

  function connectRoomSocket() {
    return new Promise((resolve, reject) => {
      if (!state.roomCode || !state.roomToken) return reject(new Error('The pairing session is missing its credentials.'));
      const socket = new WebSocket(websocketUrl(state.roomCode, state.roomToken));
      state.roomSocket = socket;
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { socket.close(); } catch { /* ignored */ }
        reject(new Error('The signaling service did not open a secure connection in time.'));
      }, 12000);

      socket.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (state.role === 'guest') socket.send(JSON.stringify({ type: 'join-request', deviceName: state.deviceName }));
        resolve();
      }, { once: true });
      socket.addEventListener('error', () => {
        clearTimeout(timeout);
        if (!settled) {
          settled = true;
          reject(new Error('Could not connect to the signaling service. Verify the Worker URL and network.'));
        }
      });
      socket.addEventListener('message', handleRoomMessage);
      socket.addEventListener('close', () => {
        clearTimeout(timeout);
        if (state.roomSocket !== socket || state.intentionalSockets.has(socket)) return;
        state.roomSocket = null;
        if (state.peerConnection) {
          setConnectionStatus('Signaling interrupted');
          setActivity('The signaling connection closed. The direct data channel may continue, but pairing may need to restart.');
          return;
        }
        if (state.role === 'host' && state.sessionMode === 'nearby' && navigator.onLine) {
          setTimeout(() => {
            if (!state.roomSocket && state.role === 'host' && state.sessionMode === 'nearby') {
              connectRoomSocket().catch(() => {});
            }
          }, 1600);
        }
      });
    });
  }

  function closeRoomSocket() {
    const socket = state.roomSocket;
    if (!socket) return;
    state.intentionalSockets.add(socket);
    try { socket.close(1000, 'Lob session ended'); } catch { /* ignored */ }
    state.roomSocket = null;
  }

  function sendRoomMessage(message) {
    if (!state.roomSocket || state.roomSocket.readyState !== WebSocket.OPEN) throw new Error('The pairing session is no longer connected.');
    state.roomSocket.send(JSON.stringify(message));
  }

  function handleRoomMessage(event) {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }

    if (message.type === 'approved') {
      clearInterval(state.roomTimer);
      state.roomTimer = null;
      state.peerName = message.peerName || 'Other device';
      $('peerDeviceName').textContent = state.peerName;
      $('peerAvatar').textContent = state.peerName.charAt(0).toUpperCase() || 'D';
      $('peerTitle').textContent = 'Paired and ready';
      $('transferCard').classList.remove('hidden');
      $('roomPanel').classList.add('hidden');
      setActivity(`Paired with ${state.peerName}. Establishing the direct encrypted connection…`);
      setConnectionStatus('Paired · connecting', 'connected');
      if (!state.peerConnection) startPeerConnection(state.role === 'guest').catch((error) => showToast(error.message, 5000));
      return;
    }

    if (message.type === 'signal') {
      handleSignal(message.payload).catch((error) => showToast(`Connection negotiation failed: ${error.message}`, 5000));
      return;
    }

    if (message.type === 'peer-left') {
      showToast('The other device disconnected.');
      cleanupSession(true);
      return;
    }

    if (message.type === 'error') showToast(message.message || 'The pairing service reported an error.');
  }

  async function createPinRoom() {
    const button = $('createRoomButton');
    button.disabled = true;
    try {
      await stopNearbyDiscovery();
      cleanupPeerConnection();
      const result = await api('/api/room/create', { method: 'POST', body: JSON.stringify({ deviceName: state.deviceName }) });
      state.roomCode = result.code;
      state.roomToken = result.token;
      state.role = 'host';
      state.sessionMode = 'pin';
      state.roomExpiresAt = Date.now() + PIN_TTL_MS;
      $('roomCode').textContent = result.code;
      $('roomPanel').classList.remove('hidden');
      $('roomInstruction').textContent = 'Share this four-digit PIN with the person you want to connect to.';
      $('roomExpiry').textContent = 'Expires in 05:00';
      updatePinExpiry();
      clearInterval(state.roomTimer);
      state.roomTimer = setInterval(updatePinExpiry, 1000);
      await connectRoomSocket();
      setConnectionStatus('PIN ready', 'online');
      setActivity('Your four-digit PIN is ready. Keep Lob open until the other device enters it.');
    } catch (error) {
      showToast(error.message, 5000);
      cleanupSession(false);
      setTimeout(startNearbyDiscovery, 500);
    } finally {
      button.disabled = false;
    }
  }

  async function joinPin(code) {
    const normalized = String(code || '').replace(/\D/g, '').slice(0, 4);
    if (normalized.length !== 4) {
      showToast('Enter all four digits of the PIN.');
      return;
    }
    const button = $('joinForm').querySelector('button');
    button.disabled = true;
    try {
      await stopNearbyDiscovery();
      cleanupPeerConnection();
      const result = await api('/api/room/join', {
        method: 'POST',
        body: JSON.stringify({ code: normalized, deviceName: state.deviceName })
      });
      state.roomCode = normalized;
      state.roomToken = result.token;
      state.role = 'guest';
      state.sessionMode = 'pin';
      await connectRoomSocket();
      setConnectionStatus('Pairing…', 'online');
      setActivity('PIN accepted. Pairing with the device that created it…');
    } catch (error) {
      showToast(error.message, 5000);
      cleanupSession(false);
      setTimeout(startNearbyDiscovery, 500);
    } finally {
      button.disabled = false;
    }
  }

  async function connectNearbyDevice(targetId, button) {
    if (!targetId || state.peerConnection) return;
    button.disabled = true;
    button.textContent = 'Connecting…';
    try {
      await stopNearbyDiscovery();
      const result = await api('/api/nearby/connect', {
        method: 'POST',
        body: JSON.stringify({ targetId, deviceName: state.deviceName })
      });
      state.roomCode = result.code;
      state.roomToken = result.token;
      state.role = 'guest';
      state.sessionMode = 'nearby';
      state.peerName = result.peerName || 'Nearby device';
      await connectRoomSocket();
      setConnectionStatus('Pairing…', 'online');
      setActivity(`Requesting a direct pairing with ${state.peerName}…`);
    } catch (error) {
      showToast(error.message, 5000);
      cleanupSession(false);
      setTimeout(startNearbyDiscovery, 500);
    } finally {
      button.disabled = false;
      button.textContent = 'Connect';
    }
  }

  async function connectNearbyLocalDevice(device, button) {
    if (!device?.localCode || state.peerConnection) return;
    button.disabled = true;
    button.textContent = 'Connecting…';
    try {
      const localCode = device.localCode;
      await stopNearbyDiscovery();
      cleanupPeerConnection();
      const result = await api('/api/nearby/join-local', {
        method: 'POST',
        body: JSON.stringify({ code: localCode, targetId: device.deviceId, deviceName: state.deviceName })
      });
      state.roomCode = result.code;
      state.roomToken = result.token;
      state.role = 'guest';
      state.sessionMode = 'nearby';
      state.peerName = device.name || 'Nearby device';
      await connectRoomSocket();
      setConnectionStatus('Pairing…', 'online');
      setActivity(`Requesting a local Wi-Fi pairing with ${state.peerName}…`);
    } catch (error) {
      showToast(error.message, 5000);
      cleanupSession(false);
      setTimeout(startNearbyDiscovery, 500);
    } finally {
      button.disabled = false;
      button.textContent = 'Connect';
    }
  }

  function updatePinExpiry() {
    const remaining = Math.max(0, state.roomExpiresAt - Date.now());
    const minutes = Math.floor(remaining / 60000).toString().padStart(2, '0');
    const seconds = Math.floor((remaining % 60000) / 1000).toString().padStart(2, '0');
    $('roomExpiry').textContent = remaining > 0 ? `Expires in ${minutes}:${seconds}` : 'PIN expired';
    if (remaining <= 0) {
      clearInterval(state.roomTimer);
      showToast('This PIN expired. Create a new one.');
      cleanupSession(false);
      setTimeout(startNearbyDiscovery, 500);
    }
  }

  function fallbackIceServers() {
    const configured = window.LOB_CONFIG?.ICE_SERVERS;
    if (Array.isArray(configured) && configured.length) return configured;
    return [
      { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:443'] },
      { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }
    ];
  }

  async function loadIceServers() {
    if (state.iceServersCache && Date.now() < state.iceServersExpiresAt) return state.iceServersCache;
    try {
      const result = await api('/api/ice', { timeout: 8500 });
      if (Array.isArray(result.iceServers) && result.iceServers.length) {
        state.iceServersCache = result.iceServers;
        state.iceServersExpiresAt = Date.now() + Math.max(60, Number(result.ttl || 86400) - 600) * 1000;
        if (!result.turnAvailable) {
          $('transferMode').textContent = 'Direct · STUN only';
        }
        return state.iceServersCache;
      }
    } catch (error) {
      console.warn('Could not load relay credentials; using configured STUN servers:', error);
    }
    return fallbackIceServers();
  }

  function startPeerConnection(createOffer) {
    if (state.peerConnection && state.peerConnection.connectionState !== 'closed') return Promise.resolve(state.peerConnection);
    if (state.peerConnectionPromise) return state.peerConnectionPromise;

    const generation = state.connectionGeneration;
    const operation = (async () => {
      const iceServers = await loadIceServers();
      if (generation !== state.connectionGeneration) return null;
      if (state.peerConnection && state.peerConnection.connectionState !== 'closed') return state.peerConnection;

      const pc = new RTCPeerConnection({ iceServers, iceCandidatePoolSize: 2, bundlePolicy: 'max-bundle' });
      state.peerConnection = pc;
      state.pendingCandidates = [];
      state.remoteMaxReceive = 0;

      pc.onicecandidate = (event) => {
        if (event.candidate && state.roomSocket?.readyState === WebSocket.OPEN) {
          try { sendRoomMessage({ type: 'signal', payload: { kind: 'candidate', candidate: event.candidate } }); }
          catch (error) { console.warn('ICE candidate could not be signaled:', error); }
        }
      };
      pc.ondatachannel = (event) => bindDataChannel(event.channel);
      pc.onconnectionstatechange = () => {
        if (state.peerConnection !== pc) return;
        if (pc.connectionState === 'connected') {
          clearTimeout(state.connectionTimeout);
          $('transferCard').classList.remove('hidden');
          $('peerTitle').textContent = 'Connected and ready';
          $('peerDeviceName').textContent = state.peerName;
          $('peerAvatar').textContent = state.peerName.charAt(0).toUpperCase() || 'D';
          setConnectionStatus('Connected', 'connected');
          $('transferMode').textContent = 'Checking route…';
          updateConnectionPath(pc);
          keepScreenAwake();
          showToast(`Connected to ${state.peerName}.`);
          setActivity(`Connected to ${state.peerName}. Choose files to send. The receiver approves each file first.`);
        } else if (pc.connectionState === 'connecting') {
          setConnectionStatus('Securing connection…', 'online');
        } else if (pc.connectionState === 'disconnected') {
          setConnectionStatus('Reconnecting…');
          setActivity('The direct route briefly dropped. Lob is checking the connection again…');
        } else if (pc.connectionState === 'failed') {
          clearTimeout(state.connectionTimeout);
          setConnectionStatus('Connection unavailable');
          setActivity('A direct route could not be established. Check whether TURN relay is configured, or use a temporary download link.');
          showToast('Could not establish a direct connection. This network may block peer-to-peer traffic.', 6000);
        } else if (pc.connectionState === 'closed') {
          setConnectionStatus('Disconnected');
        }
      };

      state.connectionTimeout = setTimeout(() => {
        if (state.peerConnection === pc && pc.connectionState !== 'connected' && pc.connectionState !== 'failed') {
          setActivity('Still negotiating a secure route. Restricted networks may require TURN relay; no file has been uploaded.');
        }
      }, 18000);

      if (createOffer) {
        const channel = pc.createDataChannel('lob-files', { ordered: true });
        bindDataChannel(channel);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        if (state.roomSocket?.readyState !== WebSocket.OPEN) throw new Error('The signaling connection closed before negotiation finished.');
        sendRoomMessage({ type: 'signal', payload: { kind: 'description', description: pc.localDescription } });
      }
      return pc;
    })();

    state.peerConnectionPromise = operation;
    operation.finally(() => {
      if (state.peerConnectionPromise === operation) state.peerConnectionPromise = null;
    }).catch(() => {});
    return operation;
  }

  async function handleSignal(payload) {
    if (!payload) return;
    if (payload.kind === 'description' && payload.description) {
      if (!state.peerConnection) await startPeerConnection(false);
      const pc = state.peerConnection;
      await pc.setRemoteDescription(payload.description);
      const queued = state.pendingCandidates.splice(0);
      for (const candidate of queued) {
        try { await pc.addIceCandidate(candidate); } catch (error) { console.warn('Queued ICE candidate rejected:', error); }
      }
      if (payload.description.type === 'offer') {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendRoomMessage({ type: 'signal', payload: { kind: 'description', description: pc.localDescription } });
      }
      return;
    }
    if (payload.kind === 'candidate' && payload.candidate) {
      if (!state.peerConnection || !state.peerConnection.remoteDescription) {
        state.pendingCandidates.push(payload.candidate);
      } else {
        try { await state.peerConnection.addIceCandidate(payload.candidate); }
        catch (error) { console.warn('ICE candidate rejected:', error); }
      }
    }
  }


  async function updateConnectionPath(pc) {
    try {
      const stats = await pc.getStats();
      let selectedPair = null;
      for (const report of stats.values()) {
        if (report.type === 'transport' && report.selectedCandidatePairId) {
          selectedPair = stats.get(report.selectedCandidatePairId) || null;
          if (selectedPair) break;
        }
      }
      if (!selectedPair) {
        selectedPair = [...stats.values()].find((report) =>
          report.type === 'candidate-pair' &&
          report.state === 'succeeded' &&
          (report.selected || report.nominated)
        ) || null;
      }
      const local = selectedPair?.localCandidateId ? stats.get(selectedPair.localCandidateId) : null;
      const remote = selectedPair?.remoteCandidateId ? stats.get(selectedPair.remoteCandidateId) : null;
      const relay = local?.candidateType === 'relay' || remote?.candidateType === 'relay';
      if (state.peerConnection !== pc || pc.connectionState !== 'connected') return;
      $('transferMode').textContent = relay ? 'Encrypted · TURN relay' : 'Encrypted · direct';
    } catch (error) {
      console.debug('Could not identify the selected connection route:', error);
      if (state.peerConnection === pc && pc.connectionState === 'connected') {
        $('transferMode').textContent = 'Encrypted connection';
      }
    }
  }

  function bindDataChannel(channel) {
    if (state.dataChannel && state.dataChannel !== channel) {
      try { state.dataChannel.close(); } catch { /* ignore */ }
    }
    state.dataChannel = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = 512 * 1024;
    channel.onopen = () => {
      const mobile = isMobileDevice();
      channel.send(JSON.stringify({ type: 'hello', maxReceive: mobile ? MAX_DIRECT_MOBILE : MAX_DIRECT_DESKTOP }));
      $('sendFilesButton').disabled = true;
      $('transferCard').classList.remove('hidden');
      setConnectionStatus('Connected', 'connected');
    };
    channel.onclose = () => {
      $('sendFilesButton').disabled = true;
      if (state.pendingOutgoingOffer) {
        state.pendingOutgoingOffer.finish(false, 'The direct connection closed.');
      }
      setConnectionStatus('Disconnected');
    };
    channel.onerror = () => showToast('The direct file channel encountered an error.');
    channel.onmessage = receiveDataMessage;
  }

  function isMobileDevice() {
    return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.innerWidth < 700;
  }

  function paintProgress(percent, title, detail, size, rate = '') {
    const now = performance.now();
    if (percent < 100 && now - state.progressPaintAt < 100) return;
    state.progressPaintAt = now;
    $('transferProgress').classList.remove('hidden');
    $('progressTitle').textContent = title;
    $('progressPercent').textContent = `${Math.max(0, Math.min(100, Math.round(percent)))}%`;
    $('progressBar').style.width = `${Math.max(0, Math.min(100, percent))}%`;
    $('progressDetail').textContent = detail || '';
    $('progressSize').textContent = size || '';
    $('progressRate').textContent = rate || '';
  }

  function receiveDataMessage(event) {
    if (typeof event.data === 'string') {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }

      if (message.type === 'hello') {
        state.remoteMaxReceive = Number(message.maxReceive) || MAX_DIRECT_MOBILE;
        $('sendFilesButton').disabled = state.selectedFiles.length === 0 || !state.dataChannel || state.dataChannel.readyState !== 'open';
        return;
      }

      if (message.type === 'file-offer') {
        const offerSize = Number(message.size);
        const transferId = String(message.transferId || '');
        const maximumReceive = isMobileDevice() ? MAX_DIRECT_MOBILE : MAX_DIRECT_DESKTOP;
        if (!/^[a-f0-9-]{16,64}$/i.test(transferId) || !Number.isSafeInteger(offerSize) || offerSize < 0) {
          try { state.dataChannel.send(JSON.stringify({ type: 'file-decision', transferId, accepted: false, reason: 'The file offer was invalid.' })); } catch { /* channel closed */ }
          return;
        }
        if (offerSize > maximumReceive) {
          try { state.dataChannel.send(JSON.stringify({ type: 'file-decision', transferId, accepted: false, reason: `This device can receive up to ${formatBytes(maximumReceive)} directly.` })); } catch { /* channel closed */ }
          return;
        }
        if (state.incomingOffer || state.receiving) {
          try { state.dataChannel.send(JSON.stringify({ type: 'file-decision', transferId, accepted: false, reason: 'Receiver is reviewing another file.' })); } catch { /* channel closed */ }
          return;
        }
        state.incomingOffer = {
          transferId,
          name: safeName(message.name),
          size: offerSize,
          mime: message.mime || 'application/octet-stream'
        };
        $('offerSender').textContent = state.peerName;
        $('offeredFileName').textContent = state.incomingOffer.name;
        $('offeredFileSize').textContent = formatBytes(state.incomingOffer.size);
        $('fileOfferModal').classList.remove('hidden');
        $('fileOfferModal').setAttribute('aria-hidden', 'false');
        setActivity(`${state.peerName} wants to send ${state.incomingOffer.name}. Waiting for your decision.`);
        $('acceptFileButton').focus({ preventScroll: true });
        return;
      }

      if (message.type === 'file-decision') {
        const pending = state.pendingOutgoingOffer;
        if (pending && pending.transferId === message.transferId) pending.finish(Boolean(message.accepted), message.reason || '');
        return;
      }

      if (message.type === 'file-result') {
        const pending = state.pendingFileResult;
        if (pending && pending.transferId === message.transferId) {
          pending.finish({ ok: Boolean(message.ok), reason: String(message.reason || '') });
        }
        return;
      }

      if (message.type === 'file-start') {
        const accepted = state.acceptedOffer;
        if (!state.acceptedTransferId || !accepted || message.transferId !== state.acceptedTransferId || message.transferId !== accepted.transferId) return;
        const expectedSize = Number(message.size);
        if (!Number.isSafeInteger(expectedSize) || expectedSize < 0 || expectedSize !== accepted.size || safeName(message.name) !== accepted.name) {
          state.acceptedTransferId = null;
          state.acceptedOffer = null;
          showToast('The sender changed the file details after approval. Nothing was saved.', 5000);
          return;
        }
        state.acceptedOffer = null;
        const native = (window.LobNative || window.FlickNative)?.isNativePlatform?.() ? (window.LobStorage || window.FlickStorage) : null;
        const fileState = {
          transferId: message.transferId,
          name: safeName(message.name),
          size: expectedSize,
          mime: message.mime || 'application/octet-stream',
          chunks: native ? null : [],
          received: 0,
          bytesScheduled: 0,
          nextChunkIndex: 0,
          pendingChunk: null,
          error: null,
          startedAt: performance.now(),
          nativeStorage: native,
          nativeId: null,
          nativeChunks: [],
          nativeQueuedBytes: 0,
          writePromise: Promise.resolve()
        };
        state.receiving = fileState;
        state.acceptedTransferId = null;
        if (native) {
          fileState.writePromise = native.begin({ name: fileState.name, mimeType: fileState.mime }).then((result) => {
            fileState.nativeId = result.id;
          }).catch((error) => { fileState.error = `Could not prepare the download: ${error.message}`; });
        }
        paintProgress(0, `Receiving ${fileState.name}`, 'Starting the accepted download…', `0 / ${formatBytes(fileState.size)}`);
        setActivity(`Receiving ${fileState.name} from ${state.peerName}…`);
        return;
      }

      if (message.type === 'file-chunk') {
        const file = state.receiving;
        if (!file || message.transferId !== file.transferId) return;
        const index = Number(message.index);
        const size = Number(message.size);
        const remaining = file.size - file.bytesScheduled;
        const expectedSize = Math.min(CHUNK_BYTES, remaining);
        if (file.pendingChunk || index !== file.nextChunkIndex || !Number.isSafeInteger(size) || size < 1 || size !== expectedSize || !/^[a-f0-9]{64}$/i.test(String(message.sha256 || ''))) {
          file.error = 'The file transfer metadata failed validation. The incomplete file was not saved.';
          file.pendingChunk = null;
          return;
        }
        file.pendingChunk = { index, size, sha256: String(message.sha256).toLowerCase() };
        file.bytesScheduled += size;
        file.nextChunkIndex += 1;
        return;
      }

      if (message.type === 'file-end' && state.receiving && message.transferId === state.receiving.transferId) {
        const file = state.receiving;
        state.receiving = null;
        finishReceivedFile(file, message);
        return;
      }

      if (message.type === 'transfer-complete') {
        showToast('Transfer session finished.');
        $('progressDetail').textContent = 'Transfer session finished';
        setActivity('The sender finished the selected files.');
        return;
      }

      if (message.type === 'transfer-error') {
        showToast(message.message || 'The sender could not complete the transfer.', 5000);
        return;
      }
    }

    if (state.receiving && (event.data instanceof ArrayBuffer || event.data instanceof Blob)) {
      const file = state.receiving;
      const part = event.data;
      const chunkInfo = file.pendingChunk;
      file.pendingChunk = null;
      if (!chunkInfo) {
        file.error = 'A file data part arrived without its integrity metadata. The file was not saved.';
        return;
      }
      file.writePromise = file.writePromise.then(async () => {
        if (file.error) return;
        const buffer = part instanceof Blob ? await part.arrayBuffer() : part;
        if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== chunkInfo.size) {
          throw new Error(`File part ${chunkInfo.index + 1} has an unexpected byte count.`);
        }
        const actualHash = await sha256Hex(buffer);
        if (actualHash !== chunkInfo.sha256) throw new Error(`File part ${chunkInfo.index + 1} failed its SHA-256 integrity check.`);

        if (file.nativeStorage) {
          file.nativeChunks.push(new Uint8Array(buffer));
          file.nativeQueuedBytes += buffer.byteLength;
          if (file.nativeQueuedBytes >= NATIVE_WRITE_BATCH) await flushNativeChunks(file);
        } else {
          file.chunks.push(buffer);
        }
        file.received += buffer.byteLength;
        const pct = file.size ? file.received / file.size * 100 : 100;
        const elapsed = Math.max(.25, (performance.now() - file.startedAt) / 1000);
        paintProgress(pct, `Receiving ${file.name}`, file.nativeStorage ? 'Verifying and saving to Downloads/Lob…' : 'Verifying file parts…', `${formatBytes(file.received)} / ${formatBytes(file.size)}`, `${formatBytes(file.received / elapsed)}/s`);
      }).catch((error) => {
        file.error = file.error || error.message || 'The received file failed its integrity check.';
      });
    }
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const stride = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += stride) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + stride, bytes.length)));
    }
    return btoa(binary);
  }

  async function flushNativeChunks(file) {
    if (!file.nativeChunks.length || !file.nativeStorage || !file.nativeId) return file.writePromise;
    const chunks = file.nativeChunks.splice(0);
    const total = file.nativeQueuedBytes;
    file.nativeQueuedBytes = 0;
    const merged = new Uint8Array(total);
    let cursor = 0;
    for (const chunk of chunks) { merged.set(chunk, cursor); cursor += chunk.byteLength; }
    const payload = arrayBufferToBase64(merged.buffer);
    await file.nativeStorage.append({ id: file.nativeId, base64: payload });
  }

  function sendFileResult(transferId, ok, reason = '') {
    try {
      if (state.dataChannel?.readyState === 'open') {
        state.dataChannel.send(JSON.stringify({ type: 'file-result', transferId, ok, reason: String(reason).slice(0, 240) }));
      }
    } catch (error) {
      console.warn('Could not report the file verification result:', error);
    }
  }

  function waitForFileResult(transferId, timeoutMs = 180000) {
    return new Promise((resolve) => {
      const finish = (result) => {
        if (state.pendingFileResult?.transferId !== transferId) return;
        clearTimeout(timer);
        state.pendingFileResult = null;
        resolve(result);
      };
      const timer = setTimeout(() => finish({ ok: false, reason: 'The receiver did not confirm the file before the verification timeout.' }), timeoutMs);
      state.pendingFileResult = { transferId, finish };
    });
  }

  async function finishReceivedFile(file, endMessage = {}) {
    try {
      await file.writePromise;
      const expectedChunks = Math.ceil(file.size / CHUNK_BYTES);
      if (file.pendingChunk) throw new Error('The last file part was incomplete. The file was not saved.');
      if (file.error) throw new Error(file.error);
      if (file.received !== file.size || file.nextChunkIndex !== expectedChunks || Number(endMessage.bytes) !== file.size || Number(endMessage.chunks) !== expectedChunks) {
        throw new Error(`File integrity check failed. Expected ${formatBytes(file.size)} but received ${formatBytes(file.received)}. Nothing was saved.`);
      }

      if (file.nativeStorage) {
        if (!file.nativeId) throw new Error('Android could not prepare the destination file.');
        if (file.nativeChunks.length) await flushNativeChunks(file);
        const saved = await file.nativeStorage.finish({ id: file.nativeId });
        paintProgress(100, 'File received', saved.location || 'Saved in Downloads/Lob', formatBytes(file.received), 'Verified');
        showToast(`Saved ${file.name} to Downloads/Lob.`);
        setActivity(`Received and verified ${file.name}.`);
        sendFileResult(file.transferId, true);
        return;
      }

      const blob = new Blob(file.chunks, { type: file.mime });
      if (blob.size !== file.size) throw new Error('The assembled download does not match the original file size. Nothing was saved.');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      link.style.display = 'none';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      paintProgress(100, 'File received', 'SHA-256 verified · saved to downloads', formatBytes(blob.size), 'Verified');
      showToast(`Received ${file.name}.`);
      setActivity(`Received and verified ${file.name}. Check your Downloads folder.`);
      sendFileResult(file.transferId, true);
    } catch (error) {
      try { if (file.nativeId) await file.nativeStorage?.cancel({ id: file.nativeId }); } catch { /* ignore */ }
      paintProgress(0, 'File not saved', error.message, `${formatBytes(file.received)} / ${formatBytes(file.size)}`, 'Integrity check failed');
      showToast(`${file.name} was not saved: ${error.message}`, 7000);
      setActivity(`The download of ${file.name} failed its integrity check. Ask the sender to retry.`);
      sendFileResult(file.transferId, false, error.message);
    }
  }

  function showFileOffer(offer) {
    if (!state.incomingOffer) return;
    if (!state.dataChannel || state.dataChannel.readyState !== 'open') return;
    try {
      state.dataChannel.send(JSON.stringify({ type: 'file-decision', transferId: offer.transferId, accepted: true }));
      state.acceptedTransferId = offer.transferId;
      state.acceptedOffer = { ...offer };
      setActivity(`Accepted ${offer.name}. The download is starting.`);
    } catch (error) {
      showToast(`Could not accept this file: ${error.message}`);
    }
    state.incomingOffer = null;
    $('fileOfferModal').classList.add('hidden');
    $('fileOfferModal').setAttribute('aria-hidden', 'true');
  }

  function declineFileOffer() {
    const offer = state.incomingOffer;
    if (!offer) return;
    try { state.dataChannel?.send(JSON.stringify({ type: 'file-decision', transferId: offer.transferId, accepted: false, reason: 'The receiver declined this file.' })); }
    catch { /* channel may be closed */ }
    state.incomingOffer = null;
    $('fileOfferModal').classList.add('hidden');
    $('fileOfferModal').setAttribute('aria-hidden', 'true');
    setActivity('You declined the incoming file. No file data was transferred.');
    showToast('File declined.');
  }

  function requestFileDecision(file, transferId) {
    if (!state.dataChannel || state.dataChannel.readyState !== 'open') return Promise.resolve({ accepted: false, reason: 'The direct connection is closed.' });
    return new Promise((resolve) => {
      let settled = false;
      const finish = (accepted, reason = '') => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (state.pendingOutgoingOffer?.transferId === transferId) state.pendingOutgoingOffer = null;
        resolve({ accepted, reason });
      };
      const timer = setTimeout(() => finish(false, 'The receiver did not respond in time.'), 90000);
      state.pendingOutgoingOffer = { transferId, finish };
      state.dataChannel.send(JSON.stringify({
        type: 'file-offer',
        transferId,
        name: file.name,
        size: file.size,
        mime: file.type || 'application/octet-stream'
      }));
      setActivity(`Waiting for ${state.peerName} to accept ${file.name}…`);
    });
  }

  function addFiles(files) {
    const incoming = Array.from(files || []).filter((file) => file && file.size >= 0);
    if (!incoming.length) return;
    const merged = [...state.selectedFiles];
    for (const file of incoming) {
      if (!merged.some((existing) => existing.name === file.name && existing.size === file.size && existing.lastModified === file.lastModified)) merged.push(file);
    }
    state.selectedFiles = merged;
    renderSelectedFiles();
  }

  function renderSelectedFiles() {
    const holder = $('selectedFiles');
    holder.replaceChildren();
    if (!state.selectedFiles.length) {
      holder.classList.add('hidden');
      $('sendFilesButton').disabled = true;
      return;
    }
    holder.classList.remove('hidden');
    state.selectedFiles.forEach((file, index) => {
      const row = document.createElement('div');
      row.className = 'file-row';
      const glyph = document.createElement('span');
      glyph.className = 'file-glyph';
      glyph.textContent = '↗';
      const detail = document.createElement('span');
      detail.className = 'file-details';
      const name = document.createElement('strong');
      name.textContent = file.name;
      const size = document.createElement('span');
      size.textContent = formatBytes(file.size);
      detail.append(name, size);
      const remove = document.createElement('button');
      remove.className = 'file-remove';
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `Remove ${file.name}`);
      remove.addEventListener('click', () => { state.selectedFiles.splice(index, 1); renderSelectedFiles(); });
      row.append(glyph, detail, remove);
      holder.append(row);
    });
    $('sendFilesButton').disabled = !state.dataChannel || state.dataChannel.readyState !== 'open' || !state.remoteMaxReceive || state.isSending;
  }

  function waitForBuffer(channel) {
    if (channel.readyState !== 'open') return Promise.reject(new Error('The file connection closed.'));
    if (channel.bufferedAmount <= SEND_BUFFER_LIMIT) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let finished = false;
      const done = (error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        channel.removeEventListener('bufferedamountlow', onLow);
        channel.removeEventListener('close', onClose);
        if (error) reject(error); else resolve();
      };
      const onLow = () => done();
      const onClose = () => done(new Error('The file connection closed while sending.'));
      const timeout = setTimeout(() => done(new Error('The network is too slow to continue this transfer.')), 30000);
      channel.addEventListener('bufferedamountlow', onLow, { once: true });
      channel.addEventListener('close', onClose, { once: true });
    });
  }

  async function sendFiles() {
    if (!state.dataChannel || state.dataChannel.readyState !== 'open' || state.isSending) return;
    const files = [...state.selectedFiles];
    if (!files.length) return;
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    const isMobile = isMobileDevice();
    const maxDirect = Math.min(isMobile ? MAX_DIRECT_MOBILE : MAX_DIRECT_DESKTOP, state.remoteMaxReceive || MAX_DIRECT_MOBILE);
    if (totalBytes > maxDirect) {
      showToast(`This device can receive up to ${formatBytes(maxDirect)} directly. Use a temporary link for larger files.`, 5000);
      return;
    }

    state.isSending = true;
    $('sendFilesButton').disabled = true;
    let sentBytes = 0;
    let sentFiles = 0;
    let declinedFiles = 0;
    const startedAt = performance.now();
    setActivity(`Ready to send ${files.length} file${files.length === 1 ? '' : 's'} to ${state.peerName}. Each file needs approval.`);

    try {
      for (let fileIndex = 0; fileIndex < files.length; fileIndex += 1) {
        const file = files[fileIndex];
        if (!state.dataChannel || state.dataChannel.readyState !== 'open') throw new Error('The other device disconnected.');
        const transferId = crypto.randomUUID();
        const decision = await requestFileDecision(file, transferId);
        if (!decision.accepted) {
          declinedFiles += 1;
          showToast(decision.reason || `${file.name} was declined.`, 3500);
          continue;
        }

        const channel = state.dataChannel;
        channel.send(JSON.stringify({ type: 'file-start', transferId, name: file.name, size: file.size, mime: file.type || 'application/octet-stream' }));
        let offset = 0;
        let chunkIndex = 0;
        while (offset < file.size) {
          await waitForBuffer(channel);
          const end = Math.min(offset + CHUNK_BYTES, file.size);
          const chunk = await file.slice(offset, end).arrayBuffer();
          const chunkHash = await sha256Hex(chunk);
          channel.send(JSON.stringify({ type: 'file-chunk', transferId, index: chunkIndex, size: chunk.byteLength, sha256: chunkHash }));
          channel.send(chunk);
          offset = end;
          chunkIndex += 1;
          sentBytes += chunk.byteLength;
          const pct = totalBytes ? sentBytes / totalBytes * 100 : 100;
          const elapsed = Math.max(.25, (performance.now() - startedAt) / 1000);
          paintProgress(pct, `Sending ${file.name}`, `File ${fileIndex + 1} of ${files.length}`, `${formatBytes(sentBytes)} / ${formatBytes(totalBytes)}`, `${formatBytes(sentBytes / elapsed)}/s`);
        }
        const verification = waitForFileResult(transferId);
        channel.send(JSON.stringify({ type: 'file-end', transferId, bytes: offset, chunks: chunkIndex }));
        const result = await verification;
        if (!result.ok) throw new Error(result.reason || `The receiver could not verify ${file.name}.`);
        sentFiles += 1;
      }
      state.dataChannel.send(JSON.stringify({ type: 'transfer-complete', sentFiles, declinedFiles }));
      if (sentFiles > 0) paintProgress(100, 'Transfer complete', `${sentFiles} file${sentFiles === 1 ? '' : 's'} sent`, formatBytes(sentBytes), 'Complete');
      state.selectedFiles = [];
      renderSelectedFiles();
      showToast(`${sentFiles} sent · ${declinedFiles} declined.`);
      setActivity(`Finished sending. ${sentFiles} sent, ${declinedFiles} declined.`);
    } catch (error) {
      try { state.dataChannel?.send(JSON.stringify({ type: 'transfer-error', message: error.message })); } catch { /* closed */ }
      showToast(error.message, 5000);
    } finally {
      state.isSending = false;
      $('sendFilesButton').disabled = !state.dataChannel || state.dataChannel.readyState !== 'open' || !state.remoteMaxReceive || !state.selectedFiles.length;
    }
  }

  async function keepScreenAwake() {
    try { if ('wakeLock' in navigator && !state.writeWakeLock) state.writeWakeLock = await navigator.wakeLock.request('screen'); }
    catch { /* optional */ }
  }

  async function releaseScreenAwake() {
    try { await state.writeWakeLock?.release(); } catch { /* ignored */ }
    state.writeWakeLock = null;
  }

  function cleanupPeerConnection() {
    state.connectionGeneration += 1;
    state.peerConnectionPromise = null;
    clearTimeout(state.connectionTimeout);
    try { state.dataChannel?.close(); } catch { /* ignored */ }
    try { state.peerConnection?.close(); } catch { /* ignored */ }
    state.dataChannel = null;
    state.peerConnection = null;
    state.pendingCandidates = [];
    state.remoteMaxReceive = 0;
    state.receiving = null;
    state.acceptedTransferId = null;
    state.acceptedOffer = null;
    if (state.pendingFileResult) state.pendingFileResult.finish({ ok: false, reason: 'The connection ended before verification.' });
    state.pendingFileResult = null;
    state.incomingOffer = null;
    if (state.pendingOutgoingOffer) state.pendingOutgoingOffer.finish(false, 'The connection ended.');
    state.pendingOutgoingOffer = null;
    $('transferCard').classList.add('hidden');
    $('transferProgress').classList.add('hidden');
    $('fileOfferModal').classList.add('hidden');
    $('fileOfferModal').setAttribute('aria-hidden', 'true');
    $('sendFilesButton').disabled = true;
    releaseScreenAwake();
  }

  async function cleanupSession(restartNearby = true) {
    stopNearbyTimers();
    await stopNativeNearbyDiscovery();
    clearInterval(state.roomTimer);
    cleanupPeerConnection();
    await unregisterNearby();
    closeRoomSocket();
    state.roomCode = null;
    state.roomToken = null;
    state.role = null;
    state.sessionMode = null;
    state.peerName = 'Other device';
    state.selectedFiles = [];
    renderSelectedFiles();
    $('roomPanel').classList.add('hidden');
    $('connectionStatusText').textContent = 'Discovering';
    setConnectionStatus('Discovering');
    $('transferMode').textContent = 'Encrypted direct';
    setActivity('Disconnected. Looking for nearby devices again…');
    if (restartNearby && navigator.onLine) setTimeout(startNearbyDiscovery, 500);
  }

  async function createShareLink() {
    const file = $('linkFileInput').files?.[0];
    if (!file) return;
    if (file.size > MAX_LINK_BYTES) { showToast('The current maximum link upload size is 4 GB.'); return; }
    $('createLinkButton').disabled = true;
    $('linkProgress').classList.remove('hidden');
    $('linkResult').classList.add('hidden');
    $('linkProgressTitle').textContent = 'Preparing upload';
    $('linkProgressPercent').textContent = '0%';
    $('linkProgressBar').style.width = '0%';
    const startedAt = performance.now();
    let activeUpload = null;
    setActivity(`Uploading ${file.name} for a temporary link. This is the only flow that stores your file.`);
    try {
      const init = await api('/api/share/init', { method: 'POST', body: JSON.stringify({ name: file.name, size: file.size, type: file.type || 'application/octet-stream' }) });
      activeUpload = init;
      const chunkSize = Number(init.chunkSize) || LINK_CHUNK_BYTES;
      const totalChunks = Math.ceil(file.size / chunkSize);
      for (let index = 0; index < totalChunks; index += 1) {
        const start = index * chunkSize;
        const end = Math.min(start + chunkSize, file.size);
        const chunk = await file.slice(start, end).arrayBuffer();
        const checksum = await sha256Hex(chunk);
        const response = await fetch(`${state.apiBase}/api/share/chunk?id=${encodeURIComponent(init.id)}&token=${encodeURIComponent(init.token)}&index=${index}`, {
          method: 'PUT',
          body: chunk,
          headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': checksum },
          cache: 'no-store'
        });
        if (!response.ok) {
          let error = {};
          try { error = await response.json(); } catch { /* non-json */ }
          throw new Error(error.error || `Upload failed (${response.status}).`);
        }
        const elapsed = Math.max(.25, (performance.now() - startedAt) / 1000);
        const pct = end / file.size * 100;
        $('linkProgressTitle').textContent = 'Uploading file';
        $('linkProgressPercent').textContent = `${Math.round(pct)}%`;
        $('linkProgressBar').style.width = `${pct}%`;
        $('linkProgressRate').textContent = `${formatBytes(end / elapsed)}/s`;
        $('linkProgressSize').textContent = `${formatBytes(end)} / ${formatBytes(file.size)}`;
      }
      const complete = await api('/api/share/complete', { method: 'POST', body: JSON.stringify({ id: init.id, token: init.token }) });
      activeUpload = null;
      $('linkProgressTitle').textContent = 'Upload complete';
      $('linkProgressPercent').textContent = '100%';
      $('linkProgressBar').style.width = '100%';
      $('shareUrlText').textContent = complete.url;
      $('linkResult').classList.remove('hidden');
      setActivity(`Download link created for ${file.name}. It expires in three days.`);
      showToast('Download link created. It expires in three days.');
    } catch (error) {
      if (activeUpload) {
        await api('/api/share/cancel', {
          method: 'POST',
          body: JSON.stringify({ id: activeUpload.id, token: activeUpload.token })
        }).catch((cleanupError) => console.warn('Could not cancel the incomplete link upload:', cleanupError));
      }
      $('linkProgressTitle').textContent = 'Upload failed';
      showToast(error.message, 5000);
    } finally {
      $('createLinkButton').disabled = false;
    }
  }

  function openSettings() {
    $('deviceNameInput').value = state.deviceName;
    $('apiBaseInput').value = localStorage.getItem(API_STORAGE_KEY) || state.apiBase;
    $('settingsModal').classList.remove('hidden');
    $('settingsModal').setAttribute('aria-hidden', 'false');
    $('deviceNameInput').focus({ preventScroll: true });
  }

  async function saveSettings() {
    const nextName = cleanDeviceName($('deviceNameInput').value);
    if (nextName.length < 2) { showToast('Choose a name with at least two characters.'); return; }
    const nextApi = $('apiBaseInput').value.trim().replace(/\/$/, '');
    try {
      if (nextApi) {
        const url = new URL(nextApi);
        if (!['https:', 'http:'].includes(url.protocol)) throw new Error();
      }
    } catch {
      showToast('Enter a valid HTTPS Worker URL.');
      return;
    }
    await cleanupSession(false);
    if (nextApi) localStorage.setItem(API_STORAGE_KEY, nextApi); else localStorage.removeItem(API_STORAGE_KEY);
    state.apiBase = getApiBase();
    state.deviceName = nextName;
    localStorage.setItem(DEVICE_STORAGE_KEY, nextName);
    updateIdentity();
    $('settingsModal').classList.add('hidden');
    $('settingsModal').setAttribute('aria-hidden', 'true');
    checkServerHealth();
    showToast('Settings saved.');
    setTimeout(startNearbyDiscovery, 400);
  }

  function bindEvents() {
    $('createRoomButton').addEventListener('click', createPinRoom);
    $('joinForm').addEventListener('submit', (event) => { event.preventDefault(); joinPin($('joinCodeInput').value); });
    $('joinCodeInput').addEventListener('input', (event) => { event.target.value = event.target.value.replace(/\D/g, '').slice(0, 4); });
    $('togglePinPanel').addEventListener('click', () => {
      const panel = $('pinPanel');
      const willOpen = panel.classList.contains('hidden');
      panel.classList.toggle('hidden', !willOpen);
      $('togglePinPanel').setAttribute('aria-expanded', String(willOpen));
      $('togglePinPanel').innerHTML = willOpen ? 'Hide PIN options <span>↑</span>' : 'Use a PIN <span>→</span>';
    });
    $('refreshNearbyButton').addEventListener('click', () => pulseNearby());
    $('copyCodeButton').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(state.roomCode || ''); showToast('PIN copied.'); }
      catch { showToast(`Your PIN is ${state.roomCode}.`); }
    });
    $('cancelRoomButton').addEventListener('click', () => cleanupSession(true));
    $('disconnectButton').addEventListener('click', () => cleanupSession(true));
    $('acceptFileButton').addEventListener('click', () => { if (state.incomingOffer) showFileOffer(state.incomingOffer); });
    $('declineFileButton').addEventListener('click', declineFileOffer);
    $('dropzone').addEventListener('click', (event) => { if (!event.target.closest('button')) $('fileInput').click(); });
    $('dropzone').addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); $('fileInput').click(); } });
    $('browseButton').addEventListener('click', (event) => { event.stopPropagation(); $('fileInput').click(); });
    $('fileInput').addEventListener('change', (event) => { addFiles(event.target.files); event.target.value = ''; });
    $('dropzone').addEventListener('dragover', (event) => { event.preventDefault(); $('dropzone').classList.add('dragover'); });
    $('dropzone').addEventListener('dragleave', () => $('dropzone').classList.remove('dragover'));
    $('dropzone').addEventListener('drop', (event) => { event.preventDefault(); $('dropzone').classList.remove('dragover'); addFiles(event.dataTransfer.files); });
    $('sendFilesButton').addEventListener('click', sendFiles);
    $('linkFileInput').addEventListener('change', (event) => {
      const file = event.target.files?.[0];
      $('linkFileLabel').textContent = file ? file.name : 'Choose one file';
      $('createLinkButton').disabled = !file;
      $('linkResult').classList.add('hidden');
    });
    $('createLinkButton').addEventListener('click', createShareLink);
    $('copyShareLinkButton').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText($('shareUrlText').textContent); showToast('Download link copied.'); }
      catch { showToast($('shareUrlText').textContent, 5000); }
    });
    $('settingsButton').addEventListener('click', openSettings);
    $('editNameButton').addEventListener('click', openSettings);
    $('closeSettingsButton').addEventListener('click', () => {
      $('settingsModal').classList.add('hidden');
      $('settingsModal').setAttribute('aria-hidden', 'true');
    });
    $('settingsModal').addEventListener('click', (event) => {
      if (event.target === $('settingsModal')) {
        $('settingsModal').classList.add('hidden');
        $('settingsModal').setAttribute('aria-hidden', 'true');
      }
    });
    $('saveSettingsButton').addEventListener('click', saveSettings);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        checkServerHealth();
        updateNetworkInfo();
        if (state.sessionMode === 'nearby' && state.role === 'host') pulseNearby();
        if (state.peerConnection?.connectionState === 'connected') keepScreenAwake();
      }
    });
    window.addEventListener('online', () => {
      updateNetworkInfo();
      checkServerHealth();
      if (!state.roomSocket && !state.peerConnection) startNearbyDiscovery();
      setActivity('Internet connection restored. Looking for nearby devices…');
    });
    window.addEventListener('offline', () => {
      updateNetworkInfo();
      $('nearbyState').textContent = 'No internet';
      setActivity('You are offline. Reconnect to discover devices or use a PIN.');
    });
    const connectionInfo = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    connectionInfo?.addEventListener?.('change', updateNetworkInfo);
    window.addEventListener('pagehide', () => {
      stopNearbyTimers();
      if (state.nativeDiscoveryStarted) Promise.resolve(window.LobDiscovery?.stop?.()).catch(() => {});
      if (state.deviceId && state.apiBase) {
        const payload = new Blob([JSON.stringify({ deviceId: state.deviceId })], { type: 'application/json' });
        navigator.sendBeacon?.(`${state.apiBase}/api/nearby/leave`, payload);
      }
    });
  }

  function init() {
    state.apiBase = getApiBase();
    const savedDeviceName = localStorage.getItem(DEVICE_STORAGE_KEY) || localStorage.getItem('flick.deviceName') || '';
    const legacyGeneratedName = /^(?:Lime|Silver|Quiet|Amber|Indigo|Swift|Misty|Coral|Nova|Arctic|Velvet|Solar) (?:Fox|Otter|Falcon|Panda|Lynx|Dolphin|Hawk|Koala|Tiger|Raven|Wolf|Heron)$/i.test(savedDeviceName);
    state.deviceName = !legacyGeneratedName && cleanDeviceName(savedDeviceName).length >= 2
      ? cleanDeviceName(savedDeviceName)
      : DEFAULT_DEVICE_NAME;
    state.deviceId = localStorage.getItem(DEVICE_ID_KEY) || makeDeviceId();
    localStorage.setItem(DEVICE_STORAGE_KEY, state.deviceName);
    localStorage.setItem(DEVICE_ID_KEY, state.deviceId);
    localStorage.removeItem('flick.deviceName');
    updateIdentity();
    updateNetworkInfo();
    initializeAndroidDownload();
    bindNativeDiscoveryListeners();
    bindEvents();
    checkServerHealth();
    state.healthTimer = setInterval(checkServerHealth, HEALTH_INTERVAL_MS);
    setTimeout(startNearbyDiscovery, 650);
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('/sw.js').catch((error) => console.warn('Service worker registration skipped:', error));
    }
  }

  init();
})();
