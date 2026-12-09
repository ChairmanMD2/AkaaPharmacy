# AKAA PHARMACY Customer Android App

The Android wrapper is configured as **AKAA PHARMACY**, package ID `com.akaapharmacy.customer`. It packages the actual customer storefront route (`/shop`) as local WebView assets; it does not open the staff dashboard and does not rely on a remote website URL as its application shell.

## Build architecture

- Capacitor 8.6.3 with the Android platform and App plugin 8.1.2.
- Vite restores the checked-in compressed customer storefront source before building.
- Native launch is redirected to `/shop`.
- The compiled customer storefront is bundled into the APK. Product browsing UI and cached browser data can load without a connection; account authentication, live stock, order submission, Paystack, delivery updates and location synchronization still need connectivity.
- The native Android Back action navigates back through WebView history and returns to the shop home before exiting.
- Paystack continues using the existing server-side `paystack-init`, verification and webhook flow. No Paystack secret key is included in the APK.
- The public Supabase client key is used in the client bundle; database access continues to depend on Supabase RLS and server-side permission checks.

## Automated test APK

GitHub Actions workflow: `.github/workflows/build-customer-android.yml`.

It restores the customer source, runs the normal project build (Vitest, TypeScript and Vite), creates/synchronizes the Capacitor Android project and builds a debug APK. The APK is uploaded as a downloadable workflow artifact named `akaa-pharmacy-customer-debug-apk`.

Trigger it from GitHub → Actions → **Build AKAA PHARMACY Customer Android** → Run workflow, or push a change to the Android/customer storefront files on the feature branch.

The debug APK is suitable for internal installation/testing; it is not a Play Store release.

## Signing and Google Play

A release AAB must be signed with the pharmacy's upload key before Play Console submission. The keystore and passwords must remain under the pharmacy owner's control and must never be committed to Git. The current workflow does not invent or embed release signing credentials. Once the owner creates/provides a release keystore through a secure GitHub Actions secret setup, a separate signed-release job can be enabled.

Google Play publication also requires the final store listing, privacy policy, Data safety declaration, screenshots, content rating, testing track and Play Console approval.

## Device test checklist

1. Install on a real Android device (Android 8+).
2. Confirm the app opens directly at the AKAA PHARMACY shop, not staff login.
3. Register/sign in, preserve the session, reopen the app and check saved addresses/cart.
4. Place a customer order and verify it appears in the main staff Orders screen.
5. Test pharmacist approval/stock reservation, Paystack success, cancel/failure, return to the app and server verification.
6. Test bank transfer instructions and authorised bank-transfer verification.
7. Test Android Back from account, checkout, order detail and Paystack return.
8. Test GPS permission, courier tracking and customer delivery reviews.
9. Test airplane mode, offline cache, reconnect and order-sync behaviour. Never treat an offline payment as paid.

The app is packaged; Play Store release signing and real-device payment/location acceptance tests remain release gates.
