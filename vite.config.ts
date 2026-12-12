import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  define: { __APP_BUILD__: JSON.stringify({ at: new Date().toISOString(), commit: (process.env.VERCEL_GIT_COMMIT_SHA ?? 'local').slice(0, 7) }) },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        navigateFallback: '/index.html',
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        importScripts: ['push-sw.js'],
      },
      manifest: {
        name: 'AKAA PHARMACY',
        short_name: 'AKAA PHARMACY',
        description: 'AKAA PHARMACY — trusted pharmaceutical and allied services.',
        id: '/',
        lang: 'en',
        categories: ['medical', 'health', 'business'],
        display: 'standalone',
        start_url: '/',
        scope: '/',
        theme_color: '#078b50',
        background_color: '#ffffff',
        icons: [
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/pwa-maskable-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
    }),
  ],
  build: { chunkSizeWarningLimit: 1000 },
});
