# AKAA PHARMACY Customer Android App

The Android application ID is `com.akaapharmacy.customer` and the app name is **AKAA PHARMACY**. The Android build uses a dedicated customer-only Vite entry and does not mount or import the staff dashboard route tree.

## Build architecture

- Capacitor 8.6.3, Android platform 8.6.3, App plugin 8.1.2.
- Android compile SDK API 36; minimum supported Android version follows the Capacitor 8 default (Android 8 / API 23).
- The customer screen source is restored from the checked-in compressed payload before build.
- `customer.html` and `src/main-customer.tsx` mount only `CustomerShop`, wrapped by the existing `AuthProvider` and `ToastProvider`. Shared customer dependencies include Supabase, IndexedDB/Dexie, offline outbox/reconnect sync and the delivery map.
- The Android build outputs to `dist-customer`; Capacitor packages that folder. The normal staff web application continues to build to `dist`.
- The app uses a bundled local storefront shell. Customer accounts, live stock, order submission, Paystack, delivery updates and live GPS still require connectivity.
- The native Android Back button navigates the WebView history, returns to the shop home, then exits.
- Paystack uses the existing server-side `paystack-init`, verification and webhook flow. No Paystack secret is included in the APK. The app contains only the public Supabase client key; access remains enforced by Supabase RLS and server-side checks.

## Automated debug APK

GitHub Actions workflow: `.github/workflows/build-customer-android.yml`.

The workflow restores the customer source, runs unit tests, TypeScript and the standard Vite build, creates the isolated customer-only Vite bundle, checks that the staff-page chunks are absent, creates/synchronizes the Capacitor Android project, configures the branded Android manifest/resources, builds `assembleDebug`, and uploads the APK as `akaa-pharmacy-customer-debug-apk`.

Open GitHub → Actions → **Build AKAA PHARMACY Customer Android** to download the latest successful artifact. The artifact is a ZIP containing the debug APK and is retained for 14 days. A debug APK is for internal testing, not Play Store submission.

## Signing and Google Play

A release AAB must be signed with the pharmacy's upload key before Play Console submission. The keystore and passwords must remain under the pharmacy owner's control and must never be committed to Git. The current workflow does not create, expose or embed release signing credentials. A signed-release workflow can be enabled through owner-managed encrypted GitHub Actions secrets after the owner creates the upload keystore.

Google Play publication also requires the final store listing, privacy policy, Data safety declaration, screenshots, content rating, testing track and Play Console approval.

## Device test checklist

1. Install the APK on a real Android device.
2. Confirm it opens directly into the AKAA PHARMACY customer shop, not the staff login/dashboard.
3. Register/sign in, preserve the session, reopen the app and check saved addresses/cart.
4. Place an order and verify that it appears in the main staff Orders screen.
5. Test pharmacist approval/stock reservation, Paystack success, cancellation/failure, return to the app and server verification.
6. Test bank transfer instructions and authorised bank-transfer verification.
7. Test Android Back from account, checkout, order detail and Paystack return.
8. Test location permission, delivery updates and customer delivery reviews.
9. Test airplane mode, offline cache, reconnect and order-sync behaviour. Never treat an offline payment as paid.

The debug APK can be installed and tested without release signing keys. Real-device checkout/payment/location acceptance and owner-held release signing remain Play Store release gates.
