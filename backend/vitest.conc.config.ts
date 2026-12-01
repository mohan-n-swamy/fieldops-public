import { defineConfig } from 'vitest/config';
// Concurrency on real PostgreSQL with separate connections. Own database (bootstraps its own org): tools/run-all.sh gives it fo_conc.
export default defineConfig({ test: { include: ['test/concurrency.it.ts'], fileParallelism: false, testTimeout: 60000, hookTimeout: 60000 } });
