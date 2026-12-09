import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.akaapharmacy.customer',
  appName: 'AKAA PHARMACY',
  webDir: 'dist-customer',
  backgroundColor: '#ffffff',
  server: {
    // Capacitor serves the bundled web assets from its secure local HTTPS origin.
    // CustomerShop builds its Paystack callback URL from this same origin.
    androidScheme: 'https',
  },
};

export default config;
