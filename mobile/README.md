# Razorpay mobile app

An Expo (React Native, TypeScript) app for Android and iOS that pays through
Razorpay's native checkout, using [react-native-razorpay](https://github.com/razorpay/react-native-razorpay)
and the API in [`../server`](../server). Test mode only.

The app holds no keys. The public key id arrives with each order, and the server
sets the price and verifies the payment signature.

## Requirements

- Node.js 22.13 or newer
- Android: Android Studio with an emulator or a phone
- iOS: a Mac with Xcode 26.4 or newer and CocoaPods
- The API running with test keys in `server/.env`: from the repository root, `npm run dev`

**Expo Go will not work**, because checkout is native code. The commands below
build a development app instead.

## Run

This folder is not part of the root npm workspaces: React Native needs its own
React version. Install here separately.

```bash
cd mobile
npm install
npx expo install --check   # confirms versions match the Expo SDK
npm run android            # or: npm run ios
```

The first run generates `android/` and `ios/` from `app.json`. Both are
gitignored. After changing `app.json` or native dependencies, regenerate them
with `npx expo prebuild --clean`.

### Server address

| Running on | Address used |
| --- | --- |
| Android emulator | `http://10.0.2.2:4000` (default) |
| iOS simulator | `http://localhost:4000` (default) |
| A real phone | Your computer's LAN address, set as below |

```bash
EXPO_PUBLIC_API_URL=http://<your-lan-ip>:4000 npm run android
```

`EXPO_PUBLIC_` values are compiled into the app, so never put a secret in one.
Plain `http` works in development builds only; a release build needs an `https`
address.

## Test it

1. Choose a product and tap **Pay**.
2. Pay by card with `4100 2800 0000 1007`, any future expiry, any CVV, and a
   4 to 10 digit OTP.
3. The app shows "Payment successful" only after `POST /api/payments/verify`
   confirms the signature. `GET /api/orders/<order id>` then has `"status":"paid"`.

Also try:

- **Decline:** card `4100 2800 0006 0003`, then try again. The order id stays the same.
- **Cancel:** close checkout. You return to the order with no error message.
- **Lost confirmation:** stop the API while checkout is open, then pay. The app
  offers **Check again** rather than a second payment. (With the memory store,
  restarting the API forgets the order, so use MongoDB to see it recover.)

## How failures are handled

`src/checkout.ts` turns the SDK's error codes into one set of outcomes. The same
number means different things on each platform:

| Outcome | iOS code | Android code | What the app does |
| --- | --- | --- | --- |
| Cancelled | 2 | 0 | Returns to the order silently |
| Network error | 0 | 2 | Offers to try again |
| Invalid options | 1 | 3 | Logs an integration defect |
| TLS error | n/a | 6 | Says the device is not supported |
| Anything else | | | Shows Razorpay's description |

Razorpay documents the iOS numbers. For Android it documents only the constant
names, so confirm those numbers against the code the app logs. `/api/payments/verify`
is never called after a failure.

## Native settings

All of these live in `app.json`; there is nothing to edit in Xcode or Gradle.

- **ProGuard/R8:** Razorpay's keep rules, with minification on for release builds.
  After generating the project, check they appear in `android/app/proguard-rules.pro`.
- **Internet permission** for Android.
- **UPI apps on iOS:** `LSApplicationQueriesSchemes`, from Razorpay's iOS guide.
- **Embed & Sign:** CocoaPods normally embeds the Razorpay framework. If the iOS
  app crashes at launch, open `ios/*.xcworkspace` and check Target → General →
  Frameworks, Libraries, and Embedded Content.

## Limits

- Razorpay's sources disagree about Expo. The library's README supports it through
  prebuild, which is what this app does; a Razorpay troubleshooting page says Expo
  is not supported.
- If the phone kills the app during payment, only a webhook marks the order paid.
  See the webhook section of the main README.
- Google Pay and other UPI apps need a real phone with the app installed.
