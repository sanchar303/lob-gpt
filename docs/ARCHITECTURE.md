# Lob architecture

```text
GitHub: sanchar303/lob-gpt
  ├── public/                 Web client, responsive styles, PWA assets and config
  ├── worker/                 Cloudflare Worker and Durable Objects
  ├── scripts/                Pages bundling and Android native plugins
  ├── android-icons/          Android launcher assets
  └── .github/workflows/      Android build and Release publishing

Cloudflare Pages: lob-gpt.pages.dev
Cloudflare Worker: lob-api.koirala57111.workers.dev
R2 bucket: lob-share-files

Android A <-- local mDNS/NSD discovery --> Android B
   |                                      |
   +----------- Worker signaling --------+
   +========== DTLS WebRTC data channel ==+

Optional: Cloudflare TURN relay when direct WebRTC paths fail
Optional: R2 only for sender-requested 3-day temporary links
```

The website and Android app share one client. Pages serves `dist/`; Worker Builds deploy `worker/index.js` from `wrangler.jsonc`; GitHub Actions builds the Android APK and publishes `Lob.apk` as a GitHub Release asset.

## Discovery

Android-to-Android same-Wi-Fi discovery uses the native `NsdManager` service `_lob._tcp.`. The TXT record advertises a temporary four-digit room locator, device ID and display name. The Worker verifies the device ID and room pairing before creating a guest token. The mDNS record is a discovery hint only; file data is never transferred over mDNS.

For browser clients, the Worker groups nearby listings by a hash of Cloudflare's observed public IP. IPv4 addresses are matched exactly; IPv6 addresses are grouped by `/64` to tolerate privacy-address rotation. The browser cannot scan the local Wi-Fi network or inspect the SSID. VPNs, guest networks, carrier NAT and separate internet routes can still prevent browser discovery.

Presence refreshes every three seconds and expires after twenty seconds. Pairing from another network uses a four-digit PIN. The Worker exchanges room metadata and WebRTC signaling; the receiver must explicitly accept or decline each file offer before the sender transmits bytes.

## Direct transport and integrity

Direct transfer uses a DTLS-protected WebRTC DataChannel. STUN helps peers discover NAT mappings; short-lived Cloudflare TURN credentials allow encrypted traffic to be relayed when direct routes fail. Each file is sent in 48 KiB chunks, with an immediately preceding JSON integrity record containing the chunk index, byte length and SHA-256 digest. The receiver validates the record, byte count, hash, total size and total chunk count before completing the download. The receiver acknowledges success only after the browser download is assembled or Android has finished saving it. The sender reports a successful send only after receiving this acknowledgement.

## Temporary link storage

Share links are a separate explicit upload flow. Each 8 MiB chunk is buffered to a known byte length, checked against the browser-provided SHA-256 digest and stored in R2 with the digest in custom metadata. Upload and manifest metadata are stored in the `ShareStore` Durable Object. The Worker checks chunk metadata before publishing a link and reads/verifies each chunk again during download. New incomplete uploads are cancelled on error and abandoned sessions are removed by a three-hour alarm; completed shares expire after three days. Old legacy manifests remain read-only compatible until expiry.

## Android storage and permissions

The Android Capacitor app uses native plugins for saving accepted files into `Downloads/Lob` and for same-Wi-Fi mDNS discovery. The discovery plugin holds a Wi-Fi multicast lock while active for Android versions that need it, and requests `ACCESS_LOCAL_NETWORK` on Android 17+ when the app targets API 37+. Native discovery is only active while the Lob app is open.
