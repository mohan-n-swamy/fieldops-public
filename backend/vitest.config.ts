import { defineConfig } from 'vitest/config';
// One database, one connection at a time: run test files one after another.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], fileParallelism: false, testTimeout: 30000 } });
