(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const API_STORAGE_KEY = 'lob.apiBase';
  const DEVICE_STORAGE_KEY = 'lob.deviceName';
  const CHUNK_BYTES = 64 * 1024;
  const SEND_BUFFER_LIMIT = 4 * 1024 * 1024;
  const MAX_DIRECT_MOBILE = 500 * 1024 * 1024;
  const MAX_DIRECT_DESKTOP = 2 * 1024 * 1024 * 1024;
  const MAX_LINK_BYTES = 4 * 1024 * 1024 * 1024;
  const LINK_CHUNK_BYTES = 8 * 1024 * 1024;
  const ROOM_CODE_MS = 10 * 60 * 1000;

  const state = {
    apiBase: '',
    deviceName: '',
    role: null,
    code: null,
    roomToken: null,
    roomSocket: null,
    peerConnection: null,
    dataChannel: null,
    incomingRequest: null,
    selectedFiles: [],
    receiving: null,
    roomExpiresAt: 0,
    roomTimer: null,
    transferWakeLock: null,
    toastTimer: null,
    isSending: false,
    pendingCandidates: [],
    remoteMaxReceive: null,
    peerName: 'Connected device',
    healthCheckInFlight: false,
    healthTimer: null,
    lastHealthCheck: 0
  };

  const ADJECTIVES = ['Lime', 'Silver', 'Quiet', 'Amber', 'Indigo', 'Swift', 'Misty', 'Coral', 'Nova', 'Arctic', 'Velvet', 'Solar'];
  const ANIMALS = ['Fox', 'Otter', 'Falcon', 'Panda', 'Lynx', 'Dolphin', 'Hawk', 'Koala', 'Tiger', 'Raven', 'Wolf', 'Heron'];

  function makeDeviceName() {
    const a = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
    const b = ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
    return `${a} ${b}`;
  }

  function getApiBase() {
    const saved = localStorage.getItem(API_STORAGE_KEY);
    const configured = window.LOB_CONFIG?.API_BASE || window.FLICK_CONFIG?.API_BASE || '';
    return (saved || configured || window.location.origin).replace(/\/$/, '');
  }

  function getWebBase() {
    return String(window.LOB_CONFIG?.WEB_BASE || window.FLICK_CONFIG?.WEB_BASE || window.location.origin).replace(/\/$/, '');
  }

  async function api(path, options = {}) {
    const response = await fetch(`${state.apiBase}${path}`, {
      ...options,
      headers: { ...(options.body instanceof Blob ? {} : { 'Content-Type': 'application/json' }), ...(options.headers || {}) }
    });
    let body;
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) body = await response.json();
    else body = { error: await response.text() };
    if (!response.ok) throw new Error(body.error || body.message || `Request failed (${response.status})`);
    return body;
  }

  function showToast(message, duration = 2600) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => toast.classList.remove('show'), duration);
  }

  function setActivity(message) {
    const activity = $('activityText');
    if (activity) activity.textContent = message;
    const now = new Date();
    const stamp = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if ($('activityTime')) $('activityTime').textContent = stamp;
    if ($('liveUpdated')) $('liveUpdated').textContent = `Updated ${stamp}`;
  }

  function setConnectionStatus(label, connected = false) {
    $('connectionStatusText').textContent = label;
    $('connectionStatus').classList.toggle('connected', connected);
    if (connected) {
      $('transferMode').textContent = 'Direct & encrypted';
      setActivity('Secure direct connection established. You can send files now.');
    } else {
      $('transferMode').textContent = 'Direct & encrypted';
      setActivity(label);
    }
  }

  function cleanDeviceName(value) {
    return String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 28);
  }

  function updateIdentity() {
    const name = state.deviceName || 'This device';
    $('yourDeviceName').textContent = name;
    $('yourDeviceAvatar').textContent = name.trim().charAt(0).toUpperCase() || 'L';
  }

  function updateNetworkInfo() {
    const value = $('networkValue');
    if (!navigator.onLine) {
      value.textContent = 'Offline';
      value.style.color = '#ff9cac';
      return;
    }
    value.style.color = '';
    const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    const type = connection?.effectiveType;
    value.textContent = type ? `Online · ${String(type).toUpperCase()}` : 'Online · active';
  }

  async function checkServerHealth() {
    if (state.healthCheckInFlight || document.visibilityState === 'hidden') return;
    state.healthCheckInFlight = true;
    const started = performance.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6500);
    try {
      const response = await fetch(`${state.apiBase}/api/health`, {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
        headers: { 'Accept': 'application/json' }
      });
      if (!response.ok) throw new Error(`Server returned ${response.status}`);
      const payload = await response.json();
      if (!payload.ok) throw new Error('Health check was not confirmed.');
      const latency = Math.max(1, Math.round(performance.now() - started));
      $('serverStatus').classList.remove('offline');
      $('serverStatus').classList.add('online');
      $('serverStatusText').textContent = 'Server live';
      $('serverLatency').textContent = `${latency} ms`;
      $('serverValue').textContent = `Online · ${latency} ms`;
      if ($('liveUpdated')) $('liveUpdated').textContent = `${latency} ms ping`;
      state.lastHealthCheck = Date.now();
    } catch (error) {
      const wasOnline = $('serverStatus').classList.contains('online');
      $('serverStatus').classList.remove('online');
      $('serverStatus').classList.add('offline');
      $('serverStatusText').textContent = navigator.onLine ? 'Server offline' : 'No internet';
      $('serverLatency').textContent = '—';
      $('serverValue').textContent = navigator.onLine ? 'Not responding' : 'Offline';
      if (!state.lastHealthCheck || wasOnline) setActivity('The connection service is not responding. Check your internet connection and Worker deployment.');
    } finally {
      clearTimeout(timeout);
      state.healthCheckInFlight = false;
      updateNetworkInfo();
    }
  }

  function initializeAndroidDownload() {
    const link = $('androidDownloadButton');
    const card = $('androidCard');
    const isAndroid = /Android/i.test(navigator.userAgent);
    const raw = window.LOB_CONFIG?.APK_URL || window.FLICK_CONFIG?.APK_URL || '';
    card?.classList.toggle('android-detected', isAndroid);
    if (!raw) {
      $('androidBuildStatus').textContent = isAndroid
        ? 'Android detected · the owner still needs to configure the public APK link.'
        : 'Android app · APK link will appear here after it is configured.';
      $('androidDownloadLabel').textContent = isAndroid ? 'APK coming soon' : 'APK link not set';
      link.classList.add('is-disabled');
      link.setAttribute('aria-disabled', 'true');
      link.removeAttribute('href');
      return;
    }
    try {
      const url = new URL(raw);
      if (url.protocol !== 'https:') throw new Error('HTTPS is required.');
      link.href = url.toString();
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.classList.remove('is-disabled');
      link.removeAttribute('aria-disabled');
      $('androidBuildStatus').textContent = isAndroid
        ? 'Android detected · download the latest Lob build.'
        : 'Latest Android build · direct download.';
      $('androidDownloadLabel').textContent = isAndroid ? 'Install Lob' : 'Download APK';
    } catch {
      $('androidBuildStatus').textContent = 'APK_URL must be a valid HTTPS download URL in public/config.js';
      $('androidDownloadLabel').textContent = 'Check APK link';
      link.classList.add('is-disabled');
      link.setAttribute('aria-disabled', 'true');
      link.removeAttribute('href');
    }
  }

  function setProgress(percent, title, detail, size, rate = '') {
    $('transferProgress').classList.remove('hidden');
    $('progressTitle').textContent = title;
    $('progressPercent').textContent = `${Math.max(0, Math.min(100, Math.round(percent)))}%`;
    $('progressBar').style.width = `${Math.max(0, Math.min(100, percent))}%`;
    $('progressDetail').textContent = detail || '';
    $('progressSize').textContent = size || '';
    if ($('progressRate')) $('progressRate').textContent = rate || '';
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
    return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
  }

  function safeName(name) {
    return String(name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 220) || 'file';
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
      const socket = new WebSocket(websocketUrl(state.code, state.roomToken));
      state.roomSocket = socket;
      const timeout = setTimeout(() => reject(new Error('The connection server did not respond.')), 12000);
      socket.addEventListener('open', () => {
        clearTimeout(timeout);
        if (state.role === 'guest') socket.send(JSON.stringify({ type: 'join-request', deviceName: state.deviceName }));
        resolve();
      }, { once: true });
      socket.addEventListener('error', () => {
        clearTimeout(timeout);
        reject(new Error('Could not reach the connection server. Check your server URL and network.'));
      }, { once: true });
      socket.addEventListener('message', handleRoomMessage);
      socket.addEventListener('close', () => {
        if (state.roomSocket === socket && state.peerConnection) {
          showToast('The pairing session closed. The direct connection may stop.');
        }
      });
    });
  }

  function sendRoomMessage(message) {
    if (!state.roomSocket || state.roomSocket.readyState !== WebSocket.OPEN) {
      throw new Error('The pairing session is no longer connected.');
    }
    state.roomSocket.send(JSON.stringify(message));
  }

  function handleRoomMessage(event) {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }

    if (message.type === 'peer-request') {
      state.incomingRequest = message;
      setActivity(`${message.deviceName || 'A device'} is asking to connect. Review the request before approving.`);
      $('requestName').textContent = `${message.deviceName || 'A device'} wants to connect`;
      $('requestAvatar').textContent = (message.deviceName || 'D').slice(0, 1).toUpperCase();
      $('incomingRequest').classList.remove('hidden');
      return;
    }

    if (message.type === 'approved') {
      clearInterval(state.roomTimer);
      $('roomExpiry').textContent = 'Connected';
      state.peerName = state.role === 'guest' ? (message.hostName || 'Connected device') : (state.incomingRequest?.deviceName || 'Connected device');
      setActivity('Device approved. Negotiating a secure direct route…');
      $('incomingRequest').classList.add('hidden');
      $('roomInstruction').textContent = 'Device approved. Establishing a direct connection…';
      setConnectionStatus('Connecting…');
      if (state.role === 'guest') startPeerConnection(true).catch(showToast);
      else startPeerConnection(false).catch(showToast);
      return;
    }

    if (message.type === 'rejected') {
      $('incomingRequest').classList.add('hidden');
      try { state.roomSocket?.close(); } catch { /* already closed */ }
      cleanupPeer(false);
      showToast('The other device declined the connection.');
      return;
    }

    if (message.type === 'signal') {
      handleSignal(message.payload).catch((error) => showToast(error.message));
      return;
    }

    if (message.type === 'peer-left') {
      showToast('The other device disconnected.');
      cleanupPeer(false);
    }
  }

  async function createRoom() {
    try {
      $('createRoomButton').disabled = true;
      state.role = 'host';
      state.deviceName = state.deviceName || localStorage.getItem(DEVICE_STORAGE_KEY) || makeDeviceName();
      localStorage.setItem(DEVICE_STORAGE_KEY, state.deviceName);
      const result = await api('/api/room/create', { method: 'POST', body: JSON.stringify({ deviceName: state.deviceName }) });
      state.code = result.code;
      state.roomToken = result.token;
      state.roomExpiresAt = Date.now() + ROOM_CODE_MS;
      $('roomCode').textContent = result.code;
      $('roomPanel').classList.remove('hidden');
      $('roomInstruction').textContent = 'Enter this code on the other device, or scan the QR code.';
      drawRoomQr(result.code);
      updateRoomExpiry();
      state.roomTimer = setInterval(updateRoomExpiry, 1000);
      await connectRoomSocket();
      setConnectionStatus('Waiting for device');
      setActivity('Your code is active. Keep this screen open while the other device joins.');
      showToast('Connection code created.');
      setActivity('Code created. Waiting for another device to scan or join.');
    } catch (error) {
      cleanupPeer(true);
      showToast(error.message, 4000);
    } finally {
      $('createRoomButton').disabled = false;
    }
  }

  async function joinRoom(code) {
    try {
      const normalized = String(code || '').replace(/\D/g, '').slice(0, 6);
      if (normalized.length !== 6) throw new Error('Enter all six digits of the connection code.');
      $('joinForm').querySelector('button').disabled = true;
      state.role = 'guest';
      state.deviceName = state.deviceName || localStorage.getItem(DEVICE_STORAGE_KEY) || makeDeviceName();
      localStorage.setItem(DEVICE_STORAGE_KEY, state.deviceName);
      const result = await api('/api/room/join', { method: 'POST', body: JSON.stringify({ code: normalized, deviceName: state.deviceName }) });
      state.code = normalized;
      state.roomToken = result.token;
      state.roomExpiresAt = Date.now() + ROOM_CODE_MS;
      await connectRoomSocket();
      $('roomPanel').classList.add('hidden');
      setConnectionStatus('Waiting for approval');
      showToast('Request sent. Approve it on the other device.');
    } catch (error) {
      cleanupPeer(true);
      showToast(error.message, 4000);
    } finally {
      $('joinForm').querySelector('button').disabled = false;
    }
  }

  function drawRoomQr(code) {
    const holder = $('roomQr');
    holder.innerHTML = '';
    if (!window.QRCode || typeof window.QRCode.toCanvas !== 'function') {
      holder.innerHTML = '<span class="qr-placeholder">QR</span>';
      return;
    }
    const joinUrl = new URL('/', getWebBase());
    joinUrl.searchParams.set('join', code);
    const canvas = document.createElement('canvas');
    holder.appendChild(canvas);
    window.QRCode.toCanvas(canvas, joinUrl.toString(), { width: 100, margin: 0, errorCorrectionLevel: 'M', color: { dark: '#101d30', light: '#ffffff' } }, (error) => {
      if (error) holder.innerHTML = '<span class="qr-placeholder">QR</span>';
    });
  }

  function updateRoomExpiry() {
    const remaining = Math.max(0, state.roomExpiresAt - Date.now());
    const minutes = Math.floor(remaining / 60000).toString().padStart(2, '0');
    const seconds = Math.floor((remaining % 60000) / 1000).toString().padStart(2, '0');
    $('roomExpiry').textContent = remaining > 0 ? `Expires in ${minutes}:${seconds}` : 'Code expired';
    if (remaining <= 0) {
      clearInterval(state.roomTimer);
      showToast('Connection code expired. Create a new one.');
    }
  }

  async function startPeerConnection(createOffer) {
    if (state.peerConnection) state.peerConnection.close();
    const iceServers = window.LOB_CONFIG?.ICE_SERVERS || window.FLICK_CONFIG?.ICE_SERVERS || [{ urls: 'stun:stun.l.google.com:19302' }];
    const pc = new RTCPeerConnection({ iceServers });
    state.peerConnection = pc;
    state.pendingCandidates = state.pendingCandidates || [];
    state.remoteMaxReceive = null;

    pc.onicecandidate = (event) => {
      if (event.candidate && state.roomSocket?.readyState === WebSocket.OPEN) {
        sendRoomMessage({ type: 'signal', payload: { kind: 'candidate', candidate: event.candidate } });
      }
    };
    pc.ondatachannel = (event) => bindDataChannel(event.channel);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        $('transferCard').classList.remove('hidden');
        $('peerTitle').textContent = 'Ready to send';
        $('peerDeviceName').textContent = state.peerName || 'Connected device';
        $('peerAvatar').textContent = $('peerDeviceName').textContent.slice(0, 1).toUpperCase();
        setConnectionStatus('Connected', true);
        $('roomPanel').classList.add('hidden');
        $('connectionCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
        keepScreenAwake();
        showToast('Direct connection established.');
        setActivity(`Connected to ${state.peerName}. Choose files to send directly.`);
      } else if (pc.connectionState === 'failed') {
        setConnectionStatus('Connection failed');
        showToast('A direct route could not be established. This network may block peer-to-peer traffic.');
        setActivity('Direct connection failed. Try another network or use a download link.');
      } else if (pc.connectionState === 'disconnected') {
        setConnectionStatus('Reconnecting…');
      }
    };
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed') setConnectionStatus('Direct route unavailable');
    };

    if (createOffer) {
      const channel = pc.createDataChannel('lob-files', { ordered: true });
      bindDataChannel(channel);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      sendRoomMessage({ type: 'signal', payload: { kind: 'description', description: pc.localDescription } });
    }
  }

  async function handleSignal(payload) {
    if (!payload) return;
    if (payload.kind === 'description' && payload.description) {
      if (!state.peerConnection) await startPeerConnection(false);
      const pc = state.peerConnection;
      await pc.setRemoteDescription(payload.description);
      for (const candidate of state.pendingCandidates.splice(0)) {
        try { await pc.addIceCandidate(candidate); } catch (error) { console.warn('Could not add queued ICE candidate', error); }
      }
      if (payload.description.type === 'offer') {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendRoomMessage({ type: 'signal', payload: { kind: 'description', description: pc.localDescription } });
      }
      return;
    }
    if (payload.kind === 'candidate' && payload.candidate) {
      if (!state.peerConnection || !state.peerConnection.remoteDescription) { state.pendingCandidates.push(payload.candidate); return; }
      try { await state.peerConnection.addIceCandidate(payload.candidate); }
      catch (error) { console.warn('Could not add ICE candidate', error); }
    }
  }

  function bindDataChannel(channel) {
    state.dataChannel = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = 1024 * 1024;
    channel.onopen = () => {
      const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.innerWidth < 700;
      channel.send(JSON.stringify({ type: 'hello', maxReceive: mobile ? MAX_DIRECT_MOBILE : MAX_DIRECT_DESKTOP }));
      $('sendFilesButton').disabled = true;
      $('transferCard').classList.remove('hidden');
      setConnectionStatus('Connected', true);
    };
    channel.onclose = () => {
      $('sendFilesButton').disabled = true;
      setConnectionStatus('Disconnected');
    };
    channel.onerror = () => showToast('The file channel encountered an error.');
    channel.onmessage = receiveDataMessage;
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
      if (message.type === 'file-start') {
        const storage = (window.LobNative || window.FlickNative)?.isNativePlatform?.() ? (window.LobStorage || window.FlickStorage) : null;
        const receiving = {
          name: safeName(message.name),
          size: Number(message.size) || 0,
          mime: message.mime || 'application/octet-stream',
          chunks: storage ? null : [],
          received: 0,
          startedAt: performance.now(),
          nativeStorage: storage,
          nativeId: null,
          writePromise: Promise.resolve()
        };
        if (storage) {
          receiving.writePromise = storage.begin({ name: receiving.name, mimeType: receiving.mime }).then((result) => {
            receiving.nativeId = result.id;
          });
        }
        state.receiving = receiving;
        $('transferProgress').classList.remove('hidden');
        setProgress(0, `Receiving ${receiving.name}`, 'Preparing the download…', `0 / ${formatBytes(receiving.size)}`);
        return;
      }
      if (message.type === 'file-end' && state.receiving) {
        const file = state.receiving;
        state.receiving = null;
        finishReceivedFile(file);
        return;
      }
      if (message.type === 'transfer-complete') {
        showToast('All files received.');
        $('progressDetail').textContent = 'Transfer complete';
        return;
      }
      if (message.type === 'transfer-error') {
        showToast(message.message || 'The sender could not complete the transfer.', 4000);
      }
      return;
    }

    if (state.receiving && (event.data instanceof ArrayBuffer || event.data instanceof Blob)) {
      const file = state.receiving;
      const part = event.data;
      const partSize = part.byteLength ?? part.size ?? 0;
      if (file.nativeStorage) {
        file.writePromise = file.writePromise.then(async () => {
          const buffer = part instanceof Blob ? await part.arrayBuffer() : part;
          await file.nativeStorage.append({ id: file.nativeId, base64: arrayBufferToBase64(buffer) });
        });
      } else {
        file.chunks.push(part);
      }
      file.received += partSize;
      const pct = file.size ? file.received / file.size * 100 : 100;
      const elapsed = Math.max(0.25, (performance.now() - file.startedAt) / 1000);
      const rate = `${formatBytes(file.received / elapsed)}/s`;
      setProgress(pct, `Receiving ${file.name}`, file.nativeStorage ? 'Saving directly to your phone…' : 'Receiving directly from the other device…', `${formatBytes(file.received)} / ${formatBytes(file.size)}`, rate);
    }
  }

  function finishReceivedFile(file) {
    if (file.nativeStorage) {
      file.writePromise.then(async () => {
        const saved = await file.nativeStorage.finish({ id: file.nativeId });
        setProgress(100, 'File received', saved.location || 'Saved in Downloads/Lob', formatBytes(file.received), 'Complete');
        showToast(`Saved ${file.name} to your phone.`);
      }).catch(async (error) => {
        try { if (file.nativeId) await file.nativeStorage.cancel({ id: file.nativeId }); } catch { /* ignore cleanup errors */ }
        showToast(`Could not save ${file.name}: ${error.message}`, 6000);
      });
      return;
    }

    const blob = new Blob(file.chunks, { type: file.mime });
    downloadBlob(blob, file.name).then((location) => {
      setProgress(100, 'File received', location || 'Saved to your downloads', formatBytes(blob.size), 'Complete');
      showToast(`Received ${file.name}`);
    }).catch((error) => {
      showToast(`Received ${file.name}, but could not save it: ${error.message}`, 6000);
    });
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

  function downloadBlob(blob, name) {
    return new Promise((resolve, reject) => {
      try {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = name;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        resolve('Saved to your downloads');
      } catch (error) {
        reject(error);
      }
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
    holder.innerHTML = '';
    if (!state.selectedFiles.length) {
      holder.classList.add('hidden');
      $('sendFilesButton').disabled = true;
      return;
    }
    holder.classList.remove('hidden');
    state.selectedFiles.forEach((file, index) => {
      const row = document.createElement('div');
      row.className = 'file-row';
      row.innerHTML = `<span class="file-glyph">↗</span><span class="file-details"><strong></strong><span></span></span><button class="file-remove" type="button" aria-label="Remove file">×</button>`;
      row.querySelector('strong').textContent = file.name;
      row.querySelector('.file-details span').textContent = formatBytes(file.size);
      row.querySelector('button').addEventListener('click', () => {
        state.selectedFiles.splice(index, 1);
        renderSelectedFiles();
      });
      holder.appendChild(row);
    });
    $('sendFilesButton').disabled = !state.dataChannel || state.dataChannel.readyState !== 'open' || state.remoteMaxReceive == null || state.isSending;
  }

  function waitForBuffer(channel) {
    if (channel.bufferedAmount <= SEND_BUFFER_LIMIT) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Transfer timed out while waiting for the connection.')), 30000);
      const onLow = () => { clearTimeout(timeout); channel.removeEventListener('bufferedamountlow', onLow); resolve(); };
      channel.addEventListener('bufferedamountlow', onLow, { once: true });
    });
  }

  async function sendFiles() {
    if (!state.dataChannel || state.dataChannel.readyState !== 'open' || state.isSending) return;
    const files = [...state.selectedFiles];
    if (!files.length) return;
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.innerWidth < 700;
    const localMax = isMobile ? MAX_DIRECT_MOBILE : MAX_DIRECT_DESKTOP;
    const maxDirect = Math.min(localMax, state.remoteMaxReceive || localMax);
    if (totalBytes > maxDirect) {
      showToast(`For this device, keep direct transfers below ${formatBytes(maxDirect)}. Use a download link for larger files.`, 4500);
      return;
    }

    state.isSending = true;
    $('sendFilesButton').disabled = true;
    let sentBytes = 0;
    const transferStartedAt = performance.now();
    setActivity(`Sending ${files.length} file${files.length === 1 ? '' : 's'} to ${state.peerName}…`);
    try {
      for (let fileIndex = 0; fileIndex < files.length; fileIndex += 1) {
        const file = files[fileIndex];
        const channel = state.dataChannel;
        if (!channel || channel.readyState !== 'open') throw new Error('The other device disconnected during transfer.');
        channel.send(JSON.stringify({ type: 'file-start', name: file.name, size: file.size, mime: file.type || 'application/octet-stream', index: fileIndex, total: files.length }));
        let offset = 0;
        while (offset < file.size) {
          await waitForBuffer(channel);
          if (channel.readyState !== 'open') throw new Error('The other device disconnected during transfer.');
          const end = Math.min(offset + CHUNK_BYTES, file.size);
          const chunk = await file.slice(offset, end).arrayBuffer();
          channel.send(chunk);
          offset = end;
          sentBytes += chunk.byteLength;
          const pct = totalBytes ? sentBytes / totalBytes * 100 : 100;
          const elapsed = Math.max(0.25, (performance.now() - transferStartedAt) / 1000);
          const rate = `${formatBytes(sentBytes / elapsed)}/s`;
          setProgress(pct, `Sending ${file.name}`, `File ${fileIndex + 1} of ${files.length}`, `${formatBytes(sentBytes)} / ${formatBytes(totalBytes)}`, rate);
        }
        channel.send(JSON.stringify({ type: 'file-end' }));
      }
      state.dataChannel.send(JSON.stringify({ type: 'transfer-complete' }));
      setProgress(100, 'Transfer sent', 'Sent over the direct connection.', formatBytes(totalBytes), 'Complete');
      state.selectedFiles = [];
      renderSelectedFiles();
      showToast('Files sent directly.');
      setActivity(`Sent ${files.length} file${files.length === 1 ? '' : 's'} · ${formatBytes(totalBytes)} transferred.`);
    } catch (error) {
      try { state.dataChannel?.send(JSON.stringify({ type: 'transfer-error', message: error.message })); } catch { /* channel may be closed */ }
      showToast(error.message, 4500);
    } finally {
      state.isSending = false;
      $('sendFilesButton').disabled = !state.dataChannel || state.dataChannel.readyState !== 'open' || state.remoteMaxReceive == null || state.selectedFiles.length === 0;
    }
  }

  async function keepScreenAwake() {
    try {
      if ('wakeLock' in navigator) state.transferWakeLock = await navigator.wakeLock.request('screen');
    } catch { /* Wake lock is optional and browser dependent. */ }
  }

  async function releaseScreenAwake() {
    try { await state.transferWakeLock?.release(); } catch { /* ignored */ }
    state.transferWakeLock = null;
  }

  function cleanupPeer(closeRoom = true) {
    if (state.roomSocket) {
      if (closeRoom && state.roomSocket.readyState === WebSocket.OPEN) {
        try { state.roomSocket.send(JSON.stringify({ type: 'leave' })); } catch { /* ignored */ }
      }
      try { state.roomSocket.close(); } catch { /* ignored */ }
    }
    try { state.dataChannel?.close(); } catch { /* ignored */ }
    try { state.peerConnection?.close(); } catch { /* ignored */ }
    state.roomSocket = null;
    state.dataChannel = null;
    state.peerConnection = null;
    state.roomToken = null;
    state.code = null;
    state.role = null;
    state.incomingRequest = null;
    state.receiving = null;
    state.pendingCandidates = [];
    state.remoteMaxReceive = null;
    state.peerName = 'Connected device';
    clearInterval(state.roomTimer);
    $('incomingRequest').classList.add('hidden');
    $('roomPanel').classList.add('hidden');
    $('transferCard').classList.add('hidden');
    $('transferProgress').classList.add('hidden');
    $('roomCode').textContent = '------';
    $('sendFilesButton').disabled = true;
    setConnectionStatus('Not connected');
    releaseScreenAwake();
  }

  async function createShareLink() {
    const file = $('linkFileInput').files?.[0];
    if (!file) return;
    if (file.size > MAX_LINK_BYTES) {
      showToast('The current maximum link upload size is 4 GB.', 4000);
      return;
    }
    $('createLinkButton').disabled = true;
    $('linkProgress').classList.remove('hidden');
    $('linkResult').classList.add('hidden');
    $('linkProgressTitle').textContent = 'Preparing upload';
    $('linkProgressPercent').textContent = '0%';
    $('linkProgressBar').style.width = '0%';
    const uploadStartedAt = performance.now();
    setActivity(`Uploading ${file.name} for a temporary download link. This is the only flow that stores your file.`);
    try {
      const init = await api('/api/share/init', {
        method: 'POST',
        body: JSON.stringify({ name: file.name, size: file.size, type: file.type || 'application/octet-stream' })
      });
      const chunkSize = Number(init.chunkSize) || LINK_CHUNK_BYTES;
      const totalChunks = Math.ceil(file.size / chunkSize);
      for (let index = 0; index < totalChunks; index += 1) {
        const start = index * chunkSize;
        const end = Math.min(start + chunkSize, file.size);
        const chunk = file.slice(start, end);
        await fetch(`${state.apiBase}/api/share/chunk?id=${encodeURIComponent(init.id)}&token=${encodeURIComponent(init.token)}&index=${index}`, {
          method: 'PUT',
          body: chunk,
          headers: { 'Content-Type': 'application/octet-stream' }
        }).then(async (response) => {
          if (!response.ok) {
            let body = {};
            try { body = await response.json(); } catch { /* non-json error */ }
            throw new Error(body.error || `Upload failed (${response.status})`);
          }
        });
        const pct = (end / file.size) * 100;
        $('linkProgressTitle').textContent = 'Uploading file';
        $('linkProgressPercent').textContent = `${Math.round(pct)}%`;
        $('linkProgressBar').style.width = `${pct}%`;
        const elapsed = Math.max(0.25, (performance.now() - uploadStartedAt) / 1000);
        $('linkProgressRate').textContent = `${formatBytes(end / elapsed)}/s`;
        $('linkProgressSize').textContent = `${formatBytes(end)} / ${formatBytes(file.size)}`;
      }
      const complete = await api('/api/share/complete', { method: 'POST', body: JSON.stringify({ id: init.id, token: init.token }) });
      $('linkProgressTitle').textContent = 'Upload complete';
      $('linkProgressPercent').textContent = '100%';
      $('linkProgressBar').style.width = '100%';
      $('shareUrlText').textContent = complete.url;
      $('linkResult').classList.remove('hidden');
      showToast('Download link created. It expires in 3 days.');
      setActivity(`Download link created for ${file.name}. It expires in 3 days.`);
    } catch (error) {
      $('linkProgressTitle').textContent = 'Upload failed';
      showToast(error.message, 4500);
    } finally {
      $('createLinkButton').disabled = false;
    }
  }

  function openSettings() {
    $('deviceNameInput').value = state.deviceName || '';
    $('apiBaseInput').value = localStorage.getItem(API_STORAGE_KEY) || window.LOB_CONFIG?.API_BASE || window.FLICK_CONFIG?.API_BASE || '';
    $('settingsModal').classList.remove('hidden');
    $('settingsModal').setAttribute('aria-hidden', 'false');
    $('deviceNameInput').focus();
  }

  function saveSettings() {
    const nextName = cleanDeviceName($('deviceNameInput').value);
    if (!nextName || nextName.length < 2) {
      showToast('Choose a device name with at least 2 characters.');
      $('deviceNameInput').focus();
      return;
    }
    const value = $('apiBaseInput').value.trim().replace(/\/$/, '');
    if (value) {
      try {
        const url = new URL(value);
        if (!['https:', 'http:'].includes(url.protocol)) throw new Error();
      } catch {
        showToast('Enter a valid http or https server URL.');
        return;
      }
      localStorage.setItem(API_STORAGE_KEY, value);
    } else {
      localStorage.removeItem(API_STORAGE_KEY);
    }
    state.apiBase = getApiBase();
    state.deviceName = nextName;
    localStorage.setItem(DEVICE_STORAGE_KEY, nextName);
    localStorage.removeItem('flick.deviceName');
    updateIdentity();
    checkServerHealth();
    setActivity(`This device will appear as ${nextName}.`);
    $('settingsModal').classList.add('hidden');
    $('settingsModal').setAttribute('aria-hidden', 'true');
    showToast('Settings saved.');
  }

  function bindEvents() {
    $('createRoomButton').addEventListener('click', createRoom);
    $('joinForm').addEventListener('submit', (event) => {
      event.preventDefault();
      joinRoom($('joinCodeInput').value);
    });
    $('joinCodeInput').addEventListener('input', (event) => { event.target.value = event.target.value.replace(/\D/g, '').slice(0, 6); });
    $('acceptRequestButton').addEventListener('click', () => {
      try {
        sendRoomMessage({ type: 'approve' });
        setConnectionStatus('Connecting…');
        $('incomingRequest').classList.add('hidden');
        $('roomInstruction').textContent = 'Device approved. Establishing a direct connection…';
        startPeerConnection(false).catch((error) => showToast(error.message));
      } catch (error) { showToast(error.message); }
    });
    $('denyRequestButton').addEventListener('click', () => {
      try { sendRoomMessage({ type: 'reject' }); } catch { /* session may have closed */ }
      $('incomingRequest').classList.add('hidden');
      showToast('Connection request declined.');
    });
    $('copyCodeButton').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(state.code || ''); showToast('Code copied.'); }
      catch { showToast(`Connection code: ${state.code}`); }
    });
    $('cancelRoomButton').addEventListener('click', () => cleanupPeer(true));
    $('disconnectButton').addEventListener('click', () => { cleanupPeer(true); showToast('Disconnected.'); });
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
    $('closeSettingsButton').addEventListener('click', () => $('settingsModal').classList.add('hidden'));
    $('settingsModal').addEventListener('click', (event) => { if (event.target === $('settingsModal')) $('settingsModal').classList.add('hidden'); });
    $('saveSettingsButton').addEventListener('click', saveSettings);
    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState === 'visible') {
        checkServerHealth();
        updateNetworkInfo();
        if (state.peerConnection?.connectionState === 'connected' && !state.transferWakeLock) keepScreenAwake();
      }
    });
    window.addEventListener('online', () => { updateNetworkInfo(); checkServerHealth(); setActivity('Internet connection restored. Checking the signal service…'); });
    window.addEventListener('offline', () => { updateNetworkInfo(); setActivity('You are offline. Reconnect to continue pairing or creating links.'); });
    const connectionInfo = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    connectionInfo?.addEventListener?.('change', updateNetworkInfo);
    window.addEventListener('beforeunload', () => cleanupPeer(true));
  }

  function init() {
    state.apiBase = getApiBase();
    state.deviceName = localStorage.getItem(DEVICE_STORAGE_KEY) || localStorage.getItem('flick.deviceName') || makeDeviceName();
    state.deviceName = cleanDeviceName(state.deviceName) || makeDeviceName();
    localStorage.setItem(DEVICE_STORAGE_KEY, state.deviceName);
    localStorage.removeItem('flick.deviceName');
    updateIdentity();
    updateNetworkInfo();
    initializeAndroidDownload();
    bindEvents();
    checkServerHealth();
    state.healthTimer = setInterval(checkServerHealth, 20000);
    const codeFromQr = new URLSearchParams(window.location.search).get('join');
    if (codeFromQr) {
      $('joinCodeInput').value = codeFromQr.replace(/\D/g, '').slice(0, 6);
      history.replaceState({}, '', window.location.pathname);
      setTimeout(() => $('joinForm').requestSubmit(), 250);
    }
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('/sw.js').catch((error) => console.warn('Service worker registration skipped', error));
    }
  }

  init();
})();
