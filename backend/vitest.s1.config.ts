import { defineConfig } from 'vitest/config';
// Pass 6 route groups against real PostgreSQL through the real dispatcher. Bootstraps its own org, so it needs its own database (soleOrg: one org per database).
export default defineConfig({ test: { include: ['test/s1/**/*.s1.ts'], fileParallelism: false, testTimeout: 60000, hookTimeout: 60000 } });
