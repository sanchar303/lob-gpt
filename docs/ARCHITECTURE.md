# Lob architecture

```text
One GitHub repository
  ├── public/                 Website UI, styles, config and PWA shell
  ├── worker/                 Cloudflare Worker and Durable Objects
  ├── android-icons/          Lob launcher icon assets
  ├── scripts/                Pages bundling and Android native bridge
  └── .github/workflows/      Android build and GitHub Release publishing

Cloudflare Pages (lob-gpt.pages.dev)
  └── serves dist/ generated from public/

Cloudflare Worker (lob-api.<account>.workers.dev)
  ├── Durable Object Room      pairing and WebRTC signaling
  ├── Durable Object UploadGuard anonymous share-link quotas
  └── R2 bucket                optional 3-day link storage

Browser / Android device A  <==== DTLS-protected WebRTC data channel ====>  device B
```

The same GitHub repository is connected to Cloudflare Pages and Workers Builds. Pages runs `npm run pages:build` and publishes `dist/`. Workers Builds runs `npm run deploy:worker` using `wrangler.jsonc`. GitHub Actions builds Android from the same client and publishes a `Lob.apk` asset to the latest public GitHub Release.

The web client polls `/api/health` every 20 seconds while visible and shows measured response latency. Device names are stored locally and supplied during pairing. The activity line reports connection, transfer and upload state; active transfers show progress, bytes and estimated throughput.

Direct file bytes stay within the WebRTC data channel. The Worker handles only room creation, connection approval and WebRTC signaling. The optional share-link route is different: the sender intentionally uploads a file to R2, and the Worker streams it for download while its manifest is unexpired.

The Android app uses Capacitor and a small native storage plugin to stream received file chunks to `Downloads/Lob` instead of constructing a large in-memory Blob.
