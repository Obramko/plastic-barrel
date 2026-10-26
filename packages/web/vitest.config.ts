import { fileURLToPath } from 'node:url';
import { lingui } from '@lingui/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Clock times in tests are written in UTC, whatever the machine's zone.
process.env.TZ = 'UTC';

// Found by path, so the config works when vitest runs from the repository root.
const linguiConfig = fileURLToPath(new URL('./lingui.config.ts', import.meta.url));

export default defineConfig({
  plugins: [lingui({ macroTransform: true, configPath: linguiConfig }), react()],
  test: {
    name: 'web',
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // Whole-app tests click through dialogs; with every worker busy some pass 5 s.
    testTimeout: 15_000,
  },
});
