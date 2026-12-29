# Lob — CORS and temporary-link storage

The previous upload-storage update fixes CORS on API responses, sends bounded byte arrays to R2 (so each put has a known size), stores upload metadata in the `ShareStore` Durable Object, and deletes partial chunks on cancellation or expiry.

This project update keeps that storage design and adds a SHA-256 checksum to every new 8 MiB upload part. The Worker validates the received byte count and digest before storing the part in R2. At completion it checks every part's saved size and checksum metadata before publishing the three-day link. When downloading a new link, the Worker reads and verifies one stored part at a time before streaming it. Old links without checksum metadata remain readable through the legacy compatibility path until their original expiry.

## R2 layout for new uploads

New uploads store only binary objects under:

`shares/<share-id>/chunks/<index>`

Upload-session and final manifest metadata are held in the `ShareStore` Durable Object, not as new JSON objects in R2. Failed uploads remove their chunk objects. An abandoned upload expires three hours after its last accepted part; completed shares expire after three days.

Do not delete old `shares/<id>/manifest.json` objects while you still need their old links. Old failed `uploads/*.json` objects from earlier versions are not read by the new application; review before manually cleaning old objects. Do not delete the R2 bucket.

## Verify after deployment

1. Open `https://lob-api.koirala57111.workers.dev/api/health` and confirm `ok: true` and `turnConfigured: true`.
2. In DevTools → Network, trigger discovery. `POST /api/nearby/leave` should have `Access-Control-Allow-Origin: *` in its Response Headers.
3. Upload a small file as a temporary link. Each `PUT /api/share/chunk` response should include `ok: true` and the received byte count.
4. Download and open the file on another device. A failed stored-chunk integrity check should interrupt the download instead of silently treating the chunk as valid.
5. In R2, new uploads should create binary chunk objects only, not `uploads/*.json` or `shares/*/manifest.json` objects.

## Direct transfers

Direct WebRTC transfers do not store file bytes in R2. The sender sends per-chunk length and SHA-256 metadata over the encrypted data channel. The receiver verifies every chunk plus the total size and count, then acknowledges the completed save. The sender waits for that acknowledgement before reporting the file as sent.

Cloudflare TURN remains configured through Worker secrets `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`. Check `/api/ice` for `turnAvailable: true` and TURN URLs. TURN is a relay fallback for restrictive NAT/firewall paths; it does not fix local discovery by itself.
