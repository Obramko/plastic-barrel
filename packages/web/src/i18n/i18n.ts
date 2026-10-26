import { i18n } from '@lingui/core';
import { messages as en } from './locales/en/messages.po';
import { messages as uk } from './locales/uk/messages.po';

/** The languages the app ships. There is no Russian translation and there will be none. */
export const LOCALES = ['en', 'uk'] as const;
export type Locale = (typeof LOCALES)[number];

const STORAGE_KEY = 'pb.locale';

i18n.load({ en, uk });

function isLocale(value: string | null | undefined): value is Locale {
  return LOCALES.some((locale) => locale === value);
}

/** The remembered choice first, then the first browser language we have, then English. */
export function pickLocale(stored: string | null, languages: readonly string[]): Locale {
  if (isLocale(stored)) return stored;
  for (const language of languages) {
    const base = language.toLowerCase().split('-')[0];
    if (isLocale(base)) return base;
  }
  return 'en';
}

function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function initialLocale(): Locale {
  return pickLocale(readStored(), typeof navigator === 'undefined' ? [] : navigator.languages);
}

/** Switches the app language and remembers it in this browser. */
export function activateLocale(locale: Locale, remember = false): void {
  i18n.activate(locale);
  document.documentElement.lang = locale;
  if (!remember) return;
  try {
    localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // Storage can be blocked; the choice then lasts for this page only.
  }
}

export { i18n };
