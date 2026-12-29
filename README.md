# Lob

Lob is one GitHub project for a fast, direct file-sharing website and its Android app.

- **Website:** Cloudflare Pages (`lob-gpt.pages.dev`)
- **Backend:** Cloudflare Worker + Durable Objects (`lob-api`)
- **Optional share links:** Cloudflare R2 (`lob-share-files`)
- **Android:** Capacitor app, built automatically by GitHub Actions
- **Android build tooling:** TypeScript is included because Capacitor loads `capacitor.config.ts`.

## What it does

- Pair devices with a six-digit code or QR code.
- Ask the receiving device to approve a connection.
- Send multiple files directly over an encrypted WebRTC data channel.
- Show live server availability, ping, network state, transfer progress and transfer rate.
- Let users choose their own device name.
- Optionally upload a file to R2 to create a three-day download link.
- Save received files into `Downloads/Lob` in the Android app.
- Publish a public `Lob.apk` GitHub Release asset after each successful Android build.

Direct transfers do not upload file contents to Lob's Worker. The Worker only coordinates pairing and WebRTC signaling. The share-link option is different: files selected for links are stored in R2 temporarily.

## Quick start

1. Create the public GitHub repository `https://github.com/sanchar303/lob-gpt`.
2. Upload the contents of this folder to the repository root and commit to `main`.
3. Create the R2 bucket `lob-share-files`.
4. Connect this repository to a Cloudflare Worker named `lob-api` and deploy with `npm run deploy:worker`.
5. Connect the same repository to Cloudflare Pages project `lob-gpt`, using `npm run pages:build` and output directory `dist`.
6. Edit `public/config.js` with your actual Worker URL, Pages URL and GitHub Releases APK URL. Commit the change.
7. GitHub Actions will build the Android APK and publish it as `Lob.apk` in a new latest Release.

Follow [DEPLOY.md](DEPLOY.md) for the exact settings.

## Android download URL

The `APK_URL` in `public/config.js` is already set for the public repository `sanchar303/lob-gpt`:

`https://github.com/sanchar303/lob-gpt/releases/latest/download/Lob.apk`

The Android workflow uploads that exact filename to a new GitHub Release after a successful build. The `/releases/latest/download/Lob.apk` URL stays stable as new builds are published. Keep the repository public for anonymous downloads. GitHub Actions artifacts are retained separately as a short-term build backup; they are not the public download link.

## Important limitations

- The current Android workflow creates a debug-signed APK for direct testing and sideloading, not a Play Store production release. For future production distribution, use a private release-signing key.
- Direct transfers depend on the receiving browser's memory and on the two networks allowing WebRTC connectivity. This version does not include a TURN relay or automatic resume after a full connection loss.
- Link metadata expires after three days; configure the R2 lifecycle rule described in `DEPLOY.md` to physically remove uploaded objects too.

## License

MIT. See [LICENSE](LICENSE).
