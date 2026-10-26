import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';
import { activateLocale } from '../i18n/i18n.ts';

// The router restores scroll positions; jsdom does not implement scrolling.
window.scrollTo = () => {};

// Whole-app renders wait for several fake requests; with every worker busy one second is too tight.
configure({ asyncUtilTimeout: 3000 });

activateLocale('en');

afterEach(() => {
  cleanup();
  activateLocale('en');
});
