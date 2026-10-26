import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@plastic-barrel/db',
    // Migration tests create and migrate a second database; with every worker busy that passes 5 s.
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
