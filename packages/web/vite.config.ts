import { fileURLToPath } from 'node:url';
import { lingui } from '@lingui/vite-plugin';
import optimizeLocales from '@react-aria/optimize-locales-plugin';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { buildId, readGit, resolveBuildId } from './vite-plugins/build-id.ts';
import { messageParts } from './vite-plugins/message-parts.ts';

// Found by path, so the config works when vitest runs from the repository root.
const linguiConfig = fileURLToPath(new URL('./lingui.config.ts', import.meta.url));

/** The server `pnpm dev:server` starts; `PB_API_URL` points the dev server elsewhere. */
const api = process.env.PB_API_URL ?? 'http://127.0.0.1:18080';

/** Names this build; open screens compare it with the server's to find they run an older one. */
const id = resolveBuildId({
  commit: process.env.PB_COMMIT,
  git: () => readGit(fileURLToPath(new URL('.', import.meta.url))),
  now: () => Date.now(),
});

export default defineConfig({
  plugins: [
    lingui({ macroTransform: true, configPath: linguiConfig }),
    // A build splits the messages along its chunks, so a page loads only those it can show.
    messageParts({ configPath: linguiConfig }),
    buildId(id),
    react(),
    tailwindcss(),
    // React Aria ships screen-reader strings for 34 locales; keep only the app's languages.
    // Strings of any other browser locale fall back to en-US.
    optimizeLocales.vite({ locales: ['en-US', 'uk-UA'] }),
  ],
  server: {
    port: 5173,
    strictPort: true,
    // The Host header is passed through unchanged, so the event stream's same-origin check holds.
    proxy: { '/api': { target: api, ws: true } },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // No data: URIs, so fonts and images load under the server's CSP of 'self' only.
    assetsInlineLimit: 0,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              // Libraries the sign-in page already loads in full, kept in one chunk: left alone the
              // bundler cuts them into pieces along the lazy pages, and every page pays for the
              // glue. React Aria and the icons stay out, as most of them only later pages need.
              name: 'framework',
              test: /node_modules[\\/](react|react-dom|scheduler|use-sync-external-store|@tanstack|@lingui|openapi-fetch)[\\/]/,
            },
          ],
        },
      },
    },
  },
});
