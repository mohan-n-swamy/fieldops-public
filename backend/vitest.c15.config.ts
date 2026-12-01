import { defineConfig } from 'vitest/config';
// C15 graph test only. It commits rows (a whole working day), so it runs on its own database, never in the shared `npx vitest run`.
export default defineConfig({ test: { include: ['test/c15-graph.it.ts'], fileParallelism: false, testTimeout: 30000 } });
