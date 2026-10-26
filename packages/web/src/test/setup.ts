import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { activateLocale } from '../i18n/i18n.ts';

// The router restores scroll positions; jsdom does not implement scrolling.
window.scrollTo = () => {};

activateLocale('en');

afterEach(() => {
  cleanup();
  activateLocale('en');
});
