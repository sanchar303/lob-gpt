# Lob — CORS and R2 upload fix

This update fixes the CORS response from `/api/nearby/leave`, fixes R2 chunk uploads by passing a bounded `Uint8Array` with a known length, moves upload/share metadata into a Durable Object, and removes partial chunks when an upload fails.

## Files to replace/add

1. Replace `worker/index.js` with this folder's `worker/index.js`.
2. Add `worker/share-store.js`.
3. Replace the repository-root `wrangler.jsonc` with this folder's `wrangler.jsonc`.
4. Replace the repository-root `package.json` with this folder's `package.json` (it adds the new Worker module to the project syntax-check command).
5. Keep `worker/room.js`, `worker/guard.js`, `public/app.js`, and `public/config.js` unchanged.

## Deploy

Commit all three files to `main`. The existing Cloudflare Worker Git integration should automatically deploy the new commit. No Pages settings, R2 bucket name, Worker name, or secrets need to change.

The Wrangler migration adds a new Durable Object class named `ShareStore` as migration `v2`; the existing `Room` and `UploadGuard` classes remain intact.

## What changes in R2

New uploads put only binary objects under `shares/<share-id>/chunks/<index>`. Upload session data and the final manifest are stored in Durable Object storage. No new `.json` objects are written into R2.

If a chunk upload fails, the Worker deletes every chunk for that upload and drops the upload session. The upload expiry is extended as each part arrives, so slower transfers can continue. If a browser closes or loses network before cancellation can reach the server, the Durable Object alarm removes the abandoned upload three hours after its last accepted part. Completed shares are deleted after three days.

The Worker retains read-only compatibility for old, already-created `shares/<id>/manifest.json` files so existing old share links can continue to work until their expiry. Old failed `uploads/<id>.json` objects are not read by the new code; those old objects can be deleted manually in R2 after deployment. Do not delete old `shares/<id>/manifest.json` objects while you still need their existing links.

## Verify after deployment

1. Open `https://lob-api.koirala57111.workers.dev/api/health` and confirm `ok: true`.
2. Open browser DevTools → Network and trigger normal discovery. `POST /api/nearby/leave` should have `Access-Control-Allow-Origin: *` in Response Headers.
3. Try a small temporary-link upload. The `/api/share/chunk` response should be JSON with `ok: true` and the received byte count. A failed chunk should return a clear error and remove the partial upload.
4. In R2, a new upload should create binary chunk objects only; it should not create `uploads/*.json` or `shares/*/manifest.json` objects.

## TURN and direct transfers

This patch leaves the WebRTC signaling and peer transfer code unchanged. If a PIN pairs the devices but the data channel never becomes ready across different networks, check `/api/health` for `turnConfigured`. When it is `false`, the Worker has only STUN configured. Create a Cloudflare Realtime TURN key and add its ID as `TURN_KEY_ID` and its secret as `TURN_KEY_API_TOKEN` in the `lob-api` Worker secrets. See the official [Cloudflare TURN credential guide](https://developers.cloudflare.com/realtime/turn/generate-credentials/). TURN can relay encrypted WebRTC data when a direct route is blocked; it is separately billed when used without Realtime SFU.

## Important

The browser's existing code is compatible with the new upload API; it does not need changes for this fix. The direct peer-to-peer transfer flow is unchanged. This update cannot guarantee direct WebRTC connectivity on restrictive networks; that requires working TURN credentials.
