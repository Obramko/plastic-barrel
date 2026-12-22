import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@plastic-barrel/api',
    // Most tests here run a whole server with simulated printers: a print from start to end is a
    // dozen round trips, and building the server alone takes seconds of CPU on a busy machine.
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
