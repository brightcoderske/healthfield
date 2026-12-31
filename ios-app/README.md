# Healthfield iPhone app

The website inside a native iPhone app. Products, checkout, M-Pesa, prescriptions, consultations and
the account are the website's own pages, so **a normal website deploy updates the app**. A new version
has to go to Apple only when something in this folder changes.

- Bundle ID: `ke.co.healthfieldpharmacy.app` (the same name as the Android app)
- iPhone only, iOS 16 or newer. Swift, no outside libraries.

What the app itself does: the bottom menu with the number in the cart, the opening animation, "You're
offline" with Try again, the Face ID lock, Apple notifications, links and Home Screen shortcuts that open
the right page, pull down to refresh, swipe back, and the phone's own viewer for prescriptions and files.
Staff tools (`/admin`, `/staff`, `/pos`) are kept out.

| Where | What |
| --- | --- |
| `project.yml` | The project: name, version, permissions. XcodeGen makes the Xcode project from it |
| `Healthfield/Site.swift` | The website's address, and what may open inside the app |
| `Healthfield/ShopViewController.swift` | The screen: page, menu, messages, lock |
| `Healthfield/PrivacyInfo.xcprivacy` | What Apple is told about data |
| `test-site/` | A private copy of the website for the tests. No real mail, SMS or M-Pesa |

On the website's side: `app/iphone-app.ts` (talks to the app), `app/phone-notifications.ts`,
`app/account/app-lock-card.tsx`, `app/app-experience.css` (hides the website's own bottom menu),
`app/.well-known/apple-app-site-association/` and `api-service/src/apns.ts` (sends to Apple).

## Building and testing without a Mac

GitHub does it. Every push that changes `ios-app/` runs **iPhone app** (`.github/workflows/ios-app.yml`):
it builds the app, uses it in an iPhone simulator like a customer would, and takes pictures.

- Pictures and logs of the last run: the branch `ios-results` on GitHub (open `screenshots/`)
- By hand: GitHub > Actions > iPhone app > Run workflow
- To try the app yourself in a web browser: the branch `ios-copy` holds `Healthfield-simulator.zip`, which
  can be uploaded to appetize.io without unzipping. It opens the **live** website, so orders and payments are real.

On a Mac: `brew install xcodegen`, then in this folder `xcodegen generate` and open `Healthfield.xcodeproj`.

## No advertising trackers

`PrivacyInfo.xcprivacy` tells Apple that the app does not track. That is true because `Healthfield/Trackers.swift`
blocks the website's Meta and Google advertising tags inside the app, and `app/meta-pixel.tsx` does not load Meta's
in either phone app. If a tag is ever let in, the app must first ask with Apple's tracking question, and
the privacy file and labels must change. A new advertising service on the website has to be added to `Trackers.swift`.

## Before the first release

### 1. Apple account

The account should belong to the company that runs the pharmacy: Apple wants health apps to come from the
legal entity that provides the service (guideline 5.1.1(ix)). An organization account needs a registered
company, its D-U-N-S number, and a work email at the company's domain. Apple does not accept a business
name (sole proprietor) as an organization.

With somebody else's account: the App Store shows their name as the seller, Apple may refuse a health app from
them, and the app stops when they stop paying. They invite you under Users and Access; never share a password.
The app can be transferred to Healthfield's own account later. The Team ID and both keys then change, so
`APPLE_TEAM_ID` and the keys have to be replaced on the server and on GitHub.

### 2. Settings on the server

In Apple's developer website, under Certificates, Identifiers & Profiles:

1. **Identifiers** > + > App IDs > App. Bundle ID `ke.co.healthfieldpharmacy.app`. Tick
   **Push Notifications** and **Associated Domains**.
2. **Keys** > + > tick **Apple Push Notifications service (APNs)**. Choose *Sandbox & Production*.
   Download the `.p8` file. Apple lets you download it once, so keep a copy somewhere safe.

Then add three lines to `~/health_field/.env` on the server, and deploy:

```
APPLE_TEAM_ID=the 10 letters and numbers under Membership
APNS_KEY_ID=the 10 letters and numbers of the key
APNS_PRIVATE_KEY=the .p8 file as one line
```

To get the `.p8` file as one line, run this on the server where the file is:

```
base64 -w0 AuthKey_XXXXXXXXXX.p8; echo
```

Until these are set, notifications stay hidden in the app and links open in Safari. Nothing else changes.

After the deploy, check that Apple can read the link file:
`https://app-site-association.cdn-apple.com/a/v1/www.healthfieldpharmacy.co.ke` must show
`ke.co.healthfieldpharmacy.app`. If it shows an error, the hosting company's bot check ("One moment,
please...") may be stopping Apple: ask them to allow `/.well-known/` through.

### 3. Settings on GitHub

In App Store Connect > Users and Access > Integrations, make an **App Store Connect API** key with the
**Admin** role (it has to be able to make the signing certificate). This is a different key from the one above.

In GitHub > Settings > Environments, make an environment named `app-store`, add yourself as a required
reviewer, and add these secrets to it:

| Secret | Value |
| --- | --- |
| `APPLE_TEAM_ID` | the same as above |
| `APP_STORE_CONNECT_KEY_ID` | the key's ID |
| `APP_STORE_CONNECT_ISSUER_ID` | shown above the list of keys |
| `APP_STORE_CONNECT_KEY` | the whole text of that key's `.p8` file |

Never put a `.p8` file or its text in the code: the repository can be read by anyone.

### 4. The app in App Store Connect

Apps > + > New App: iOS, name **Healthfield Pharmacy**, the bundle ID above.

## Sending a version to Apple

1. Raise `MARKETING_VERSION` in `project.yml` (not for the first one) and push to `main`.
2. GitHub > Actions > **iPhone app release** > Run workflow. It signs the app and sends it to Apple.
3. After some minutes it is in App Store Connect under TestFlight. **Install it from there on a real
   iPhone first** and check what a simulator cannot: a real notification, the camera, an M-Pesa payment,
   and a link from an order message.
4. Then add the version under App Store, and send it for review.

`ios-release.yml` has not been run yet, because it needs the Apple account. Expect to fix something the first time.

### What Apple asks

- **A sign-in for the reviewer**: a customer account made for this, with a past order in it.
- **Review notes**, for example: "Healthfield Pharmacy is a licensed pharmacy in Kenya (licence number ...).
  Native features: notifications, Face ID lock (Account), offline screen, document viewer, shortcuts.
  Prescription medicines are sold only after a pharmacist has checked a prescription. Accounts are deleted
  under Account > Delete my account."
- **Privacy labels**: the same list as `PrivacyInfo.xcprivacy`, all "linked to you", none for tracking.
- **The pharmacy's licence**, and the countries: Kenya only.
- Screenshots: the `ios-results` branch has the right pictures for an ordinary iPhone; take the final ones
  from TestFlight with real products.

Apple may still say the app is too much like a website (guideline 4.2). The native features above are the answer to that.

## Dates

- April 2027: Apple wants apps built with Xcode 27. Change `DEVELOPER_DIR` and the simulator in both workflows.
- The Apple account is renewed every year. If it lapses, the app leaves the App Store.
