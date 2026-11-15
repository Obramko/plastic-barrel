import { defineConfig } from '@lingui/conf';
import { formatter } from '@lingui/format-po';

// No Russian locale, ever (AGENTS.md).
export default defineConfig({
  sourceLocale: 'en',
  locales: ['en', 'uk'],
  fallbackLocales: false,
  // Without line numbers the catalogs only change when a message does.
  format: formatter({ lineNumbers: false }),
  // One catalog per language for translators; a build splits it along its chunks, so each page
  // loads only the messages its code can show (vite-plugins/message-parts.ts).
  catalogs: [
    {
      path: '<rootDir>/src/i18n/locales/{locale}/messages',
      include: ['<rootDir>/src'],
      exclude: ['**/*.test.*', '<rootDir>/src/test/**'],
    },
  ],
});
