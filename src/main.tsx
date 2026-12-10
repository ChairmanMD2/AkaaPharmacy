import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Capacitor } from '@capacitor/core';
import { App as NativeApp } from '@capacitor/app';
import './index.css';
import App from './App';
import { registerSW } from 'virtual:pwa-register';
import { startConnectivity } from './lib/connectivity';
import { startBackStack } from './lib/backstack';

const isNativeAndroid = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

// The native customer application opens the same customer storefront as /shop on the web.
// The deployment restore step supplies the dedicated CustomerShop route before this entry runs.
if (isNativeAndroid && (window.location.pathname === '/' || window.location.pathname === '/index.html')) {
  window.history.replaceState(null, '', '/shop' + window.location.search + window.location.hash);
}

// Capacitor packages the built assets inside the APK, so a second service worker is unnecessary.
if (!isNativeAndroid) registerSW({ immediate: true });

if (isNativeAndroid) {
  void NativeApp.addListener('backButton', ({ canGoBack }) => {
    if (canGoBack && window.history.length > 1) {
      window.history.back();
      return;
    }
    if (window.location.pathname !== '/shop') {
      window.location.replace('/shop');
      return;
    }
    NativeApp.exitApp();
  });
}

startConnectivity();
startBackStack();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
