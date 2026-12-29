# Updating the existing Lob repository

This ZIP is an update for the existing repository `sanchar303/lob-gpt`; it is not a new repository.

1. Extract the ZIP.
2. Copy the **contents** of the `lob-project` folder into the root of your existing local `lob-gpt` repository, replacing files with the same paths. Do not create a nested `lob-project/lob-project` directory.
3. Commit and push the changes to `main`.
4. Cloudflare Pages and Cloudflare Workers Builds should redeploy from the `main` branch automatically.
5. The Android GitHub Actions workflow should run because the updated files are in its watched paths. Wait for the build and release job to finish before trying to install the new APK.

The configured production addresses remain:

- Website: `https://lob-gpt.pages.dev`
- Worker: `https://lob-api.koirala57111.workers.dev`
- R2 bucket: `lob-share-files`
- Latest APK: `https://github.com/sanchar303/lob-gpt/releases/latest/download/Lob.apk`

## What changed

- Fixed the mismatch that rejected four-digit PIN WebSocket sessions.
- Nearby device presence is refreshed every three seconds and expires after twenty seconds.
- File offers require the receiver to accept or decline before any file bytes are sent.
- ICE credentials are loaded from the Worker; optional Cloudflare TURN secrets provide relay fallback.
- Live status reports Worker latency, TURN configuration and the selected direct/relay route.
- Native Android layout uses Capacitor 9 safe-area insets, avoids browser scroll anchoring and reduces expensive decorative animation during transfers.
- Removed QR-code pairing dependencies and kept remote pairing to a four-digit PIN.

## Important discovery limitation

The browser-based nearby feature groups devices by their Cloudflare-observed public IP address. This typically matches devices on the same home router, but it does not inspect Wi-Fi SSIDs or perform a local LAN scan. VPNs, guest Wi-Fi, shared office networks and mobile-carrier NAT can change discovery results.

## TURN usage cost

Cloudflare currently lists TURN usage at USD $0.05 per real-time GB outbound when used without the Realtime SFU. Configure TURN credentials only after reviewing the current Cloudflare pricing for your account.
