import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  define: {
    __APP_BUILD__: JSON.stringify({
      at: new Date().toISOString(),
      commit: (process.env.VERCEL_GIT_COMMIT_SHA ?? 'local').slice(0, 7),
    }),
  },
  plugins: [react(), tailwindcss()],
  build: {
    outDir: 'dist-customer',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      input: { index: 'customer.html' },
    },
  },
});
