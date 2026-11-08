import { fileURLToPath } from 'node:url';
import { lingui } from '@lingui/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Found by path, so the config works when vitest runs from the repository root.
const linguiConfig = fileURLToPath(new URL('./lingui.config.ts', import.meta.url));

export default defineConfig({
  plugins: [lingui({ macroTransform: true, configPath: linguiConfig }), react()],
  test: {
    name: 'web',
    environment: 'happy-dom',
    setupFiles: ['./src/test/setup.ts'],
    // Clock times in web tests are written in UTC, whatever the machine's zone. Set for this
    // project's workers only: vitest loads every config in one process.
    env: { TZ: 'UTC' },
    // Whole-app tests click through dialogs; with every worker busy some pass 5 s.
    testTimeout: 15_000,
  },
});
