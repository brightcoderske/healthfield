# Healthfield Pharmacy app

One app for Android and iPhone, built with Expo (React Native). It uses the same server as the
website, through `/v1/app/*`. The only routes and fields the app can reach are listed in
`api-service/src/app-gateway.ts`. No secret is kept in the app.

**In the app:** browse, search, cart, cash-on-delivery checkout, sending and following
prescriptions, orders.
**On the website, opened by a link:** registration, password reset, M-Pesa payment.

## Run it

```
npm install
npm start
```

Install it from this folder with npm, not from the website's folder. The app uses the live site
unless `EXPO_PUBLIC_API_URL` is set: copy `.env.example` to `.env.development.local` to use a
local API.

## Check it

```
npm run typecheck
npm run lint
npm test
npx expo-doctor
```

## Build for the stores

The website must be deployed with `/v1/app/*` first, or the app has nothing to talk to. The host's
"One moment, please" bot check must also let `/v1/app/*` through, because an app cannot pass it.

```
npx eas-cli login
npx eas-cli build --platform android --profile preview
npx eas-cli build --platform android --profile production
npx eas-cli build --platform ios --profile production
npx eas-cli submit --platform android
npx eas-cli submit --platform ios
```

`preview` gives an APK to install directly on a phone: test that before a store build.
Expo builds the iPhone app in the cloud, so no Mac is needed.

- The ID `ke.co.healthfieldpharmacy.app` can never change once the app is published.
- Keep the signing keys Expo creates. Raise `version` in `app.json` for each release.
- Before upgrading Expo, read its upgrade notes, then run every check above and test on a phone.

## Building an APK on Windows

Windows limits file paths to 260 characters, and the native build goes past that. After
`npx expo prebuild --platform android`, add this to the end of `android/app/build.gradle`:

```gradle
android {
    defaultConfig { externalNativeBuild { cmake { arguments "-DCMAKE_OBJECT_PATH_MAX=215" } } }
    externalNativeBuild { cmake { buildStagingDirectory = file("D:/hfapp/c") } }
}
```

Use any short folder for the staging directory. Keep finished APKs in `builds/`, which git ignores.
APKs built this way are signed with a test key: fine for your own phone, not for the Play Store.
