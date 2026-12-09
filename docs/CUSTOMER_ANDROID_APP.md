# AKAA PHARMACY customer app for Android

The customer storefront currently runs as a responsive web app/PWA at `/shop`. It can be packaged as an Android app; it is not an APK/AAB yet.

## Recommended route: Capacitor

1. Keep the customer storefront as its own app entry/route and confirm checkout, Paystack return/deep links, profile, delivery status, and browser/Android Back behaviour first.
2. Add Capacitor to the Vite project, create a dedicated Android application ID (for example `com.akaapharmacy.customer`), and generate the native Android project.
3. Configure the customer app launch route, app name, green Rx-cross icon, splash screen, status/navigation bars, Android Back handling, and HTTPS app links for Paystack callbacks.
4. Build the web assets, sync them into Android, and open the Android project in Android Studio. Add Firebase Cloud Messaging only if push notifications are required.
5. Test on real Android phones: fresh install, sign-in, saved address, cart persistence, bank transfer, Paystack success/cancel/failure, order status, and offline/no-signal states.
6. Produce a signed APK for direct testing. For Google Play, generate a signed Android App Bundle (AAB), protect the upload keystore, complete the Play Console store listing, privacy/data-safety declarations, screenshots, and testing track.

## Alternative: Trusted Web Activity (TWA)

A TWA can wrap the hosted PWA with less native code, but it depends on a well-configured web manifest, HTTPS, Android Digital Asset Links (`/.well-known/assetlinks.json`), and a compatible browser. It is suitable when the customer app remains primarily web-based.

## Current status

- The responsive customer website/PWA exists.
- No Android Studio project, Capacitor configuration, signing key, APK, or AAB is currently present in the repository.
- I can carry out the Capacitor packaging and prepare the signed build workflow. The keystore must remain under the pharmacy owner's control; Play Console submission and signing access require the owner's approval.
