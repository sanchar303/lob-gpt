# Lob

Lob moves files directly between devices when a peer-to-peer route is available. The receiver approves each file before any file bytes are sent. When the other device is not available, a sender can choose to upload a temporary download link to R2.

## Repository

- `public/` — responsive website, CSS, PWA shell and client logic.
- `worker/` — Cloudflare Worker API, WebSocket signaling and Durable Objects.
- `scripts/` — Pages bundling and Android native storage integration.
- `android-icons/` — Android launcher assets.
- `.github/workflows/` — Android build and GitHub Release publishing.

## Pairing

- Nearby devices are listed automatically when they share the same public internet egress IP. This usually happens when both devices use the same home Wi-Fi/router. It is not a guaranteed local Wi-Fi scan: VPNs, guest Wi-Fi, carrier NAT and shared office networks can affect matching. Ordinary browser pages cannot scan the local Wi-Fi network or read its SSID.
- Devices on different networks pair with a four-digit PIN. There is no QR-code pairing flow. Nearby presence refreshes every three seconds, and devices that stop refreshing expire from the list after twenty seconds.
- The remote peer's name is shown after pairing. The receiver must accept or decline each file offer before the sender begins sending file data.

## Network transport

The live status area reports Worker latency and TURN configuration. Once connected, the transfer status identifies the selected path as direct or TURN-relayed. The Worker introduces peers and exchanges WebRTC signaling messages. File bytes use a DTLS-protected WebRTC data channel. STUN is configured as the fallback. For reliable connections across restrictive NATs and firewalls, add Cloudflare Realtime TURN credentials to the Worker as `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`; the Worker then issues short-lived ICE credentials to clients. TURN relays encrypted traffic only when a direct route cannot be used.

## Build

```bash
npm install
npm run check
npm run pages:build
npm run android:setup
npm run android:build
```

The Android app is built from the same web client with Capacitor. Capacitor 9 CSS safe-area insets keep content clear of Android status/navigation bars; the native shell reduces decorative animation and scroll anchoring to keep file-transfer performance smooth. On Android, the native storage bridge saves received files into `Downloads/Lob`.
