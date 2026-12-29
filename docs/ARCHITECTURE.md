# Lob architecture

```text
GitHub: sanchar303/lob-gpt
  ├── public/                 Web client, responsive styles, PWA assets and config
  ├── worker/                 Cloudflare Worker and Durable Objects
  ├── scripts/                Pages bundling and Android native storage bridge
  ├── android-icons/          Android launcher assets
  └── .github/workflows/      Android build and Release publishing

Cloudflare Pages: lob-gpt.pages.dev
Cloudflare Worker: lob-api.koirala57111.workers.dev
R2 bucket: lob-share-files

Web / Android device A <==== DTLS WebRTC data channel ====> device B
            \_____ Cloudflare Worker signaling _____/

Optional: Cloudflare TURN relay for restrictive NAT/firewall paths
Optional: R2 for sender-requested 3-day share links only
```

The website and Android app share one client. Pages serves `dist/`; Worker Builds deploys `worker/index.js` from `wrangler.jsonc`; GitHub Actions builds the Android APK and publishes `Lob.apk` as a GitHub Release asset.

The Worker groups nearby-presence listings by a hash of the request's Cloudflare-observed public IP address. Presence is refreshed every three seconds and stale devices expire after twenty seconds. Devices sharing a home router's public egress typically discover one another. This is not a true Wi-Fi/SSID scan and can be affected by VPNs, mobile carrier NAT, guest networks, or shared public networks.

Pairing from another network uses a four-digit PIN. The Worker exchanges only room metadata and WebRTC signaling. The receiver sees a file offer and must explicitly accept or decline before the sender transmits file bytes.

Direct transfer uses DTLS-protected WebRTC DataChannels. STUN helps peers discover NAT mappings; optional Cloudflare TURN credentials allow encrypted traffic to be relayed when direct routes fail. Files are not stored by TURN. Link sharing is a separate, explicit upload into R2 and creates a three-day download link.

The Android app uses Capacitor's CSS safe-area insets and a native storage plugin to stream accepted files into `Downloads/Lob`. Progress updates are throttled to avoid unnecessary WebView rendering during large transfers. The Android shell uses Capacitor CSS safe-area insets and suppresses expensive decorative animation layers; dynamic device-list changes disable browser scroll anchoring.
