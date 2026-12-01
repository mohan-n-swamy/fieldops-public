import { defineConfig } from 'vitest/config';
// C04 tests sit next to the adapters (contract rule 4). C01's vitest.config.ts only includes test/**, so C04 has its own config.
export default defineConfig({ test: { include: ['src/adapters/__tests__/**/*.test.ts'], fileParallelism: false, testTimeout: 30000 } });
