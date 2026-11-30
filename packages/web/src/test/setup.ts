import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';
import { activateLocale, loadLocale } from '../i18n/i18n.ts';

// happy-dom leaves `display` empty on elements a browser shows inline. Accessible names add a space
// around every element that is not inline, so "Farm, 2 printers" would read "Farm , 2 printers".
const inline = document.createElement('style');
inline.textContent =
  'a, abbr, b, bdi, bdo, cite, code, data, del, dfn, em, i, img, ins, kbd, label, mark, q, s, samp, ' +
  'small, span, strong, sub, sup, svg, time, u, var { display: inline; }';
document.head.append(inline);

// happy-dom has an IntersectionObserver but no layout, so nothing ever comes into view. Without one
// the app counts every element as seen.
Reflect.deleteProperty(globalThis, 'IntersectionObserver');

// happy-dom's document is not an instance of its own window's Document, so React Aria takes every
// focus as outside a dialog and moves it to the dialog itself.
if (!(document instanceof Document)) {
  Object.defineProperty(Document, Symbol.hasInstance, {
    value: (value: unknown) => value instanceof Node && value.nodeType === Node.DOCUMENT_NODE,
  });
}

// Whole-app renders wait for several fake requests; with every worker busy one second is too tight.
configure({ asyncUtilTimeout: 3000 });

// The app loads one language's messages on demand; tests switch freely, so both are here up front.
await Promise.all([loadLocale('en'), loadLocale('uk')]);
activateLocale('en');

afterEach(() => {
  cleanup();
  // The farm page remembers its filters per browser; each test starts without any.
  localStorage.removeItem('pb.farm.filters');
  activateLocale('en');
});
