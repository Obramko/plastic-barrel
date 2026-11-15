// The catalog of a small cat toy app for the message-parts plugin's test.
export default {
  sourceLocale: 'en',
  locales: ['en', 'uk'],
  fallbackLocales: false,
  catalogs: [{ path: '<rootDir>/locales/{locale}/messages', include: ['<rootDir>'] }],
};
