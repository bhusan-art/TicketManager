import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

// Every build gets its own id. The app compares the id it was built with against
// /version.json on the server, and offers a reload when a newer build is there.
const BUILD_ID = process.env.APP_BUILD_ID || new Date().toISOString();

function versionFile(): Plugin {
  return {
    name: 'tm-version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ build: BUILD_ID }),
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), versionFile()],
  define: {
    __APP_BUILD__: JSON.stringify(BUILD_ID),
  },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': process.env.VITE_API_PROXY ?? 'http://localhost:4000',
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
  },
});
