# Lob deployment

This repository contains the website, Worker backend, and Android app. You upload it once to GitHub, then connect that same repository to Cloudflare Pages and Cloudflare Workers Builds.

## 1. GitHub repository

1. Create a new public repository named `lob-gpt` under `sanchar303`: `https://github.com/sanchar303/lob-gpt`.
2. Extract the project ZIP.
3. Upload the **contents** of the `lob-project` folder to the repository root. Do not upload the outer folder itself.
4. Make sure `.github`, `android-icons`, `public`, `worker`, `scripts`, `package.json`, `capacitor.config.ts` and `wrangler.jsonc` are at the top level.
5. Commit to the `main` branch.

## 2. Create the R2 bucket

In Cloudflare Dashboard:

1. Open **R2 Object Storage**.
2. Create a private bucket named exactly `lob-share-files`.
3. Keep it private. The Worker serves authorised, unexpired share links.

## 3. Deploy the Worker

In Cloudflare Dashboard:

1. Open **Workers & Pages** → **Create** → **Worker** / **Connect to Git** (Workers Builds).
2. Connect GitHub and select the same repository.
3. Use these settings:

| Setting | Value |
|---|---|
| Worker name | `lob-api` |
| Production branch | `main` |
| Root directory | `/` |
| Build command | `npm install` |
| Deploy command | `npm run deploy:worker` |

4. Save and deploy. `wrangler.jsonc` creates the Durable Object bindings and references the `lob-share-files` R2 bucket.
5. Your Worker URL will look like:

`https://lob-api.koirala57111.workers.dev`

6. Test it by opening `/api/health` at that Worker URL. It should return JSON containing `"ok":true`.

If Cloudflare asks you to choose a framework preset, choose **None**. The Worker deploy command is controlled by `npm run deploy:worker`, not a Vite preset.

## 4. Deploy the website with Pages

In Cloudflare Dashboard:

1. Open **Workers & Pages** → **Create** → **Pages** → **Connect to Git**.
2. Select the same GitHub repository.
3. Configure:

| Setting | Value |
|---|---|
| Project name | `lob-gpt` |
| Production branch | `main` |
| Framework preset | `None` |
| Build command | `npm run pages:build` |
| Build output directory | `dist` |
| Root directory | `/` |

4. Save and deploy.

Your site will be:

`https://lob-gpt.pages.dev`

## 5. Set the three public URLs

Open `public/config.js` in GitHub and replace the example values:

```js
window.LOB_CONFIG = {
  API_BASE: 'https://lob-api.koirala57111.workers.dev',
  WEB_BASE: 'https://lob-gpt.pages.dev',
  APK_URL: 'https://github.com/sanchar303/lob-gpt/releases/latest/download/Lob.apk',
  ICE_SERVERS: [
    { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:443'] },
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }
  ]
};
```

Use the exact Worker hostname Cloudflare assigned. The APK URL is already configured for `sanchar303/lob-gpt`. The Pages project name is separate from the GitHub repository name: choose `lob-gpt` as the Pages project name if you want `https://lob-gpt.pages.dev`. Commit the actual Worker URL in `public/config.js`; Cloudflare will redeploy the website and Worker from the same repository.

## 6. Optional but strongly recommended: enable TURN for cross-network reliability

STUN-only connections cannot cross every NAT/firewall. Cloudflare TURN provides a relay fallback. The relay carries WebRTC-encrypted traffic and does not store the file. TURN is only used when a direct path cannot be negotiated.

1. In Cloudflare, open **Realtime → TURN Server** and create a TURN key (production).
2. Copy the returned key ID and secret. Store the secret securely; do not commit it to GitHub or `public/config.js`.
3. Open **Workers & Pages → lob-api → Settings → Variables and Secrets**.
4. Add these two values as encrypted secrets:
   - `TURN_KEY_ID` = the TURN key ID (`uid`).
   - `TURN_KEY_API_TOKEN` = the TURN key secret (`secret`).
5. Save and redeploy the Worker.
6. Open `https://lob-api.koirala57111.workers.dev/api/ice`. With TURN configured, the response should have `"turnAvailable":true` and an `iceServers` array containing TURN URLs.

Without these secrets, Lob still uses STUN but some different-network connections may fail. The Worker rate-limits credential generation per public IP and issues short-lived credentials to the app. Cloudflare currently lists TURN usage at $0.05 per real-time GB outbound when used without the Realtime SFU, so enable it with that usage charge in mind.

## Android build dependency

The project includes TypeScript as a development dependency because Capacitor reads `capacitor.config.ts`. After pulling this update, run `npm install` before `npx cap add android` or `npm run android:setup`.

## 7. Automatic Android APK

The workflow is at `.github/workflows/android-apk.yml`.

1. Open your GitHub repository → **Actions**.
2. Choose **Build Lob Android APK**.
3. It runs automatically on relevant commits to `main`; you can also select **Run workflow**.
4. After a successful build, the workflow uploads a short-term backup artifact and publishes a GitHub Release containing `Lob.apk`.
5. The website's APK button uses this stable direct URL:

`https://github.com/sanchar303/lob-gpt/releases/latest/download/Lob.apk`

The configured APK download URL is `https://github.com/sanchar303/lob-gpt/releases/latest/download/Lob.apk`. For anonymous downloads, the GitHub repository must be **public**. GitHub Actions artifacts are not suitable for a public website download button because downloading artifacts normally requires repository access and the artifact expires. A Release asset is the convenient public option.

The workflow uses GitHub's built-in `GITHUB_TOKEN` with `contents: write`; no extra GitHub secret is required. The APK is debug-signed for sideload testing. It is not a Play Store release.

## 8. R2 file cleanup

Share links become unavailable after three days. To physically remove the file objects as well, configure an R2 lifecycle rule for prefix `shares/` and expire objects after 3 days. Configure a second rule for prefix `uploads/` at 1 day to clean up abandoned upload sessions.

## 9. Test the project

1. Open `https://lob-gpt.pages.dev` on two devices using the same home Wi-Fi/router. Keep Lob open on both. Devices sharing the same public internet egress should appear in the nearby list within a few seconds.
2. Select the other device by its displayed name. The peer identity appears on both screens when paired.
3. On the sending device, choose a small test file and send it.
4. On the receiving device, review the sender, filename and size. Tap **Accept file** or **Decline**. No file bytes are sent before acceptance.
5. For devices on different networks, open **Use a PIN**, create a four-digit PIN on one device, and enter it on the other. There is no QR-code flow.
6. Confirm the receiving device downloads the file. On Android app builds it is saved into `Downloads/Lob`.
7. Test optional download links separately after R2 is bound.
8. Test the APK download from the website after the first GitHub Actions run succeeds.

## Troubleshooting

- **Server offline in the site header:** check `API_BASE`, confirm the Worker deployment completed, then open `https://YOUR-WORKER/api/health`.
- **Share links fail:** confirm the `SHARES` R2 binding points to `lob-share-files`.
- **Durable Object deploy error:** confirm both Durable Object bindings and migrations in `wrangler.jsonc` are included.
- **APK button disabled:** check that `APK_URL` is a valid HTTPS GitHub Release asset URL and that the first Android build has completed.
- **Cannot download APK anonymously:** make the repository public or host the APK at another public HTTPS URL and put that URL in `APK_URL`.
- **Direct connection fails on a strict network:** configure Cloudflare Realtime TURN as described below. Some NATs, VPNs, school networks and mobile carriers block direct peer-to-peer traffic. When TURN is configured, the client can use an encrypted relay route if a direct route is unavailable.
