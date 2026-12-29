# Lob

Lob shares files directly between devices whenever a WebRTC route is available. The receiver approves every file before its bytes are sent. A separate temporary-link option stores a file in private R2 storage for three days.

## Repository

- `public/` — responsive website, CSS, PWA shell and client logic.
- `worker/` — Cloudflare Worker API, WebSocket signaling and Durable Objects.
- `scripts/` — Pages bundling and Android native plugins.
- `android-icons/` — Android launcher assets.
- `.github/workflows/` — Android build and GitHub Release publishing.

## Nearby discovery and pairing

- **Android app to Android app on the same Wi-Fi:** the native Android Network Service Discovery (mDNS/NSD) plugin advertises a temporary room locator and discovers other Lob apps. Tap a device to pair without typing a PIN. The Worker verifies the advertised device ID against the room before joining.
- **Web browser:** nearby discovery uses the public network address seen by Cloudflare. Devices behind the same public IPv4 address or the same IPv6 `/64` prefix can usually see one another. VPNs, guest Wi-Fi, carrier NAT and separate internet routes may prevent a match. A normal browser page cannot scan the Wi-Fi network or read its SSID.
- **Different networks:** use the four-digit PIN. There is no QR-code pairing flow.
- Nearby presence refreshes every three seconds and expires after twenty seconds without a refresh.
- The other device's name is shown before sending. The receiver must accept or decline each file offer before any file bytes are transmitted.

Native Wi-Fi discovery uses Android's `NsdManager`. Older Android versions also acquire a Wi-Fi multicast lock while discovery is active. Android 17 devices targeting API 37 or later require local-network permission for automatic discovery. Discovery requires both devices to be running the Lob Android app and connected to the same local network; the browser version uses public-network matching instead.

## Network transport

The Worker exchanges WebRTC signaling only. File contents move through a DTLS-protected WebRTC data channel. Clients request short-lived ICE credentials from `/api/ice`. Add Cloudflare Realtime TURN credentials to the Worker as `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` to provide an encrypted relay fallback for restrictive NATs and firewalls. TURN relays traffic; it does not store the file.

## File integrity

- Direct transfers include SHA-256 metadata for every data chunk. The receiver checks each chunk's size and hash, verifies the final byte and chunk counts, saves the completed file, then sends a success acknowledgement. The sender does not mark the file as sent until it receives that acknowledgement.
- Temporary-link uploads send an SHA-256 checksum for each 8 MiB chunk. The Worker verifies the checksum and exact length before storing each chunk in R2. On download, the Worker verifies the stored chunk again before streaming it. Incomplete uploads are cancelled and their partial chunks are removed.
- Existing older share links remain readable during their original expiry period. New links use chunk-integrity metadata.

## Build

```bash
npm install
npm run check
npm run pages:build
npm run android:setup
npm run android:build
```

The Android app is built from the same web client with Capacitor. The native storage bridge saves verified received files into `Downloads/Lob`. The shell uses safe-area insets and suppresses unnecessary scroll anchoring and decorative animation during transfers.
