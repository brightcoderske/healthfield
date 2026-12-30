# Healthfield Android app

The website, running full screen as an Android app (a "Trusted Web Activity"). Every customer
feature is the website's own page, so **a normal website deploy updates the app**. A new version
has to go to Google Play only when something in this folder changes: the icon, the name, the
Android version.

What the website adds for the app:

- `public/sw.js`, `public/offline.html`: notifications and the offline screen
- `api-service/src/push.ts`, `lib/push-messages.ts`: who is notified, and the wording
- `app/app-shell.tsx`, `app/app-nav.tsx`: 30-day sign-in and the bottom menu, in the app only
- `/account/delete`, `/delete-account`: account deletion, which Google Play requires
- `public/.well-known/assetlinks.json`: proves the app and the website belong together

## The signing key

`android-signing/` (ignored by git) holds the key and its password. **Keep a copy somewhere safe:**
updates have to be signed with it.

## Build

Needs Android Studio's Java and SDK 37. Raise `versionCode` and `versionName` in `app/build.gradle`, then:

```
gradlew.bat assembleRelease bundleRelease
```

- `app/build/outputs/apk/release/app-release.apk`: to install on a phone
- `app/build/outputs/bundle/release/app-release.aab`: to upload to Google Play

Copies of the latest build are kept in `builds/`, which git ignores.

## After the first upload to Google Play

Google signs the app again with its own key. Copy the SHA-256 fingerprint from Play Console
(App signing) into the `sha256_cert_fingerprints` list in `public/.well-known/assetlinks.json`,
next to the one already there, and deploy. Without it the app shows a browser address bar.
