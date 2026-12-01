/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Dev: VITE_API=http://127.0.0.1:PORT npm run dev proxies /v1 to the fieldops server (same origin, so no CORS and the SSE feed works).
export default defineConfig(({ mode }) => {
  const api = loadEnv(mode, here('.'), 'VITE_').VITE_API;
  return {
    base: './',
    plugins: [react()],
    resolve: { alias: { '@': here('src'), '@backend': here('../backend/src') } },
    server: { port: 58201, fs: { allow: [here('..')] }, proxy: api ? { '/v1': { target: api, changeOrigin: true } } : undefined },
    build: { outDir: 'dist', sourcemap: false },
    test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
  };
});
