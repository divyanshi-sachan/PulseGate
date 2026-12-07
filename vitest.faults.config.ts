import { defineConfig } from 'vitest/config';

// Opt-in fault-injection suite (`pnpm test:faults`, ADR-0052). Never part of `pnpm test` or PR CI:
// its files end in .faults.ts, which the default config's globs don't match.
export default defineConfig({
  test: {
    include: ['tests/faults/**/*.faults.ts'],
    environment: 'node',
    // Sequential by design: each scenario owns the shared stack while it runs.
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
    reporters: ['verbose', ['json', { outputFile: 'test-results/faults.json' }]],
  },
});
