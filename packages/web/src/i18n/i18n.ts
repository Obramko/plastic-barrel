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

/**
 * The remembered choice first, then the farm language, then the first browser language we have,
 * then English.
 */
export function pickLocale(
  stored: string | null,
  farm: string | null,
  languages: readonly string[],
): Locale {
  if (isLocale(stored)) return stored;
  if (isLocale(farm)) return farm;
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

/**
 * The farm language without sign-in (`GET /api/settings/language`), or null when the server does
 * not answer within `timeoutMs`: the first screen then waits no longer and follows the browser.
 */
export async function fetchFarmLanguage(
  fetcher: (url: string, init?: RequestInit) => Promise<Response> = fetch,
  timeoutMs = 2000,
): Promise<string | null> {
  try {
    const response = await fetcher('/api/settings/language', {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null && 'language' in body
      ? String(body.language)
      : null;
  } catch {
    return null;
  }
}

/** The language of the first screen; the farm is asked only when this browser remembers none. */
export async function initialLocale(
  farmLanguage: () => Promise<string | null> = fetchFarmLanguage,
): Promise<Locale> {
  const stored = readStored();
  const farm = isLocale(stored) ? null : await farmLanguage();
  return pickLocale(stored, farm, typeof navigator === 'undefined' ? [] : navigator.languages);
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
