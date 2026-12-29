# Updating the existing Lob repository

This ZIP updates the existing repository `sanchar303/lob-gpt`. It is not a new repository.

## Apply the update

1. Download a backup of the current repository before replacing files.
2. Extract this ZIP. Its project files are already at the archive root (`public/`, `worker/`, `scripts/`, `package.json`, and so on).
3. Open your existing local `lob-gpt` repository folder. Copy the extracted ZIP contents into that folder and choose **Replace files in the destination** when Windows asks. Do not delete the existing `.git` folder.
4. In GitHub Desktop, review the changed files, commit to `main`, then click **Push origin**. Cloudflare Pages and the Worker should redeploy from the new commit. The Android workflow should also start.
5. Wait until the Cloudflare deployments and the Android GitHub Actions run have finished successfully before testing the new app.

The configured production addresses remain:

- Website: `https://lob-gpt.pages.dev`
- Worker: `https://lob-api.koirala57111.workers.dev`
- R2 bucket: `lob-share-files`
- Latest APK: `https://github.com/sanchar303/lob-gpt/releases/latest/download/Lob.apk`

## Changes in this update

- Replaced generated animal names with the fixed default **My device**. A saved custom device name remains unchanged; old generated names from the previous app are migrated to the new default.
- Nearby matching now groups IPv6 privacy addresses within the same `/64`, while keeping IPv4 matching exact.
- Added native Android mDNS/NSD discovery for two Android Lob apps on the same Wi-Fi. Tap a discovered device to connect without entering a PIN. Browser discovery continues to use public-network matching because websites cannot scan the local Wi-Fi network.
- Local Android pairing validates the advertised device ID against the short-lived room, not just the four-digit room locator.
- Kept Cloudflare TURN support; the Worker issues temporary ICE credentials using the existing `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` secrets.
- Added per-chunk SHA-256 checks for direct WebRTC transfers and temporary R2 share links.
- Direct-transfer sender waits for the receiver to confirm that the complete file was verified and saved before marking it as sent.
- R2 uploads reject incorrect chunk length or hash, and downloads verify newly created share-link chunks before streaming. Existing old links remain readable until their original expiration.
- Bumped the service-worker shell cache to avoid retaining the previous client script.

## Deployment notes

No new Cloudflare secret, R2 bucket, Pages project, or Worker name is needed. Keep the two existing TURN secrets in the `lob-api` Worker. The existing `ShareStore` Durable Object binding and migration from the previous upload-fix version remain in `wrangler.jsonc`.

The Android app must be rebuilt and reinstalled for native mDNS discovery to be available. A website refresh cannot add native Android discovery to an already installed APK. The GitHub Actions workflow should produce a new `Lob.apk` after the commit.

## Test the update

1. Open `/api/ice` on the existing Worker and confirm `turnAvailable: true`.
2. Open the website on two browsers using the same home network. If their public network addresses match, they should appear in the nearby list.
3. Install the new APK on two Android phones connected to the same Wi-Fi. Open Lob on both and keep it in the foreground. Each phone should appear as a local nearby device without typing a PIN.
4. Connect, select a small file, accept it on the receiving device, and confirm both devices report completion only after the receiver verifies and saves the file.
5. Test a temporary link separately with a small file. Download it on another device and open it. New R2 objects should be binary chunks under `shares/<id>/chunks/`; new uploads should not add JSON session/manifest objects to R2.

This update has been syntax-checked and its project assertions pass. A live production transfer, a Cloudflare deployment, and a compiled Android APK still need to be tested from the user's GitHub/Cloudflare environment.
