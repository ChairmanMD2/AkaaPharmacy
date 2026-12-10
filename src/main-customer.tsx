import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Capacitor } from '@capacitor/core';
import { App as NativeApp } from '@capacitor/app';
import './index.css';
import { AuthProvider } from './lib/auth';
import { ToastProvider } from './components/toast';
import { startConnectivity } from './lib/connectivity';
import { startBackStack } from './lib/backstack';
import CustomerShop from './pages/CustomerShop';

// The Android package is a separate customer-only build. It mounts the actual
// shop component directly and deliberately does not import the staff App/router.
const isNativeAndroid = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

if (isNativeAndroid && (window.location.pathname === '/' || window.location.pathname === '/index.html')) {
  window.history.replaceState(null, '', '/shop' + window.location.search + window.location.hash);
}

// Keep reconnect/outbox sync behaviour that the online customer storefront uses.
startConnectivity();
startBackStack();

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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <AuthProvider>
        <CustomerShop />
      </AuthProvider>
    </ToastProvider>
  </StrictMode>,
);
