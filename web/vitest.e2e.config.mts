import { defineConfig } from 'vitest/config';
import path from 'node:path';
// Phone end-to-end: the real phone code (composePhone) against a REAL running server. Started by tools/e2e/e2e.mjs, never by `vitest run`.
export default defineConfig({
  test: { environment: 'node', include: ['test/e2e-phone.e2e.ts'], testTimeout: 300000, hookTimeout: 60000 },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@backend': path.resolve(__dirname, '../backend/src'),
      '@shared': path.resolve(__dirname, '../backend/src/shared'),
    },
  },
});
