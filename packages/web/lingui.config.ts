import { defineConfig } from '@lingui/conf';
import { formatter } from '@lingui/format-po';

// No Russian locale, ever (AGENTS.md).
export default defineConfig({
  sourceLocale: 'en',
  locales: ['en', 'uk'],
  fallbackLocales: false,
  // Without line numbers the catalogs only change when a message does.
  format: formatter({ lineNumbers: false }),
  catalogs: [
    {
      path: '<rootDir>/src/i18n/locales/{locale}/messages',
      include: ['<rootDir>/src'],
      exclude: [
        '**/*.test.*',
        '<rootDir>/src/test/**',
        '<rootDir>/src/features/settings/system/**',
        '<rootDir>/src/features/files/orca-plugin/**',
      ],
    },
    // The System tab of the farm settings is for admins only: its messages load with the tab, so
    // the first screen of everyone else stays as light as before.
    {
      path: '<rootDir>/src/i18n/locales/{locale}/system',
      include: ['<rootDir>/src/features/settings/system'],
      exclude: ['**/*.test.*'],
    },
    // The OrcaSlicer plugin's setup steps show only in the slicer address dialog, so they load with it
    // and every first screen stays as light as before.
    {
      path: '<rootDir>/src/i18n/locales/{locale}/orca-plugin',
      include: ['<rootDir>/src/features/files/orca-plugin'],
      exclude: ['**/*.test.*'],
    },
  ],
});
