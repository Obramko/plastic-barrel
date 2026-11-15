import { i18n, type Messages } from '@lingui/core';

/** The languages the app ships. There is no Russian translation and there will be none. */
export const LOCALES = ['en', 'uk'] as const;
export type Locale = (typeof LOCALES)[number];

const STORAGE_KEY = 'pb.locale';

/** Each language's messages are a chunk of their own, so a page loads only the language it shows. */
const CATALOGS: Record<Locale, () => Promise<{ messages: Messages }>> = {
  en: () => import('./locales/en/messages.po'),
  uk: () => import('./locales/uk/messages.po'),
};

const loading = new Map<Locale, Promise<void>>();
const loaded = new Set<Locale>();
/** The language asked for last, so a slow load cannot switch back to a language left since. */
let wanted: Locale | undefined;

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

/** The messages of the System tab of the farm settings, a catalog of its own (see lingui.config.ts). */
const SYSTEM_CATALOGS: Record<Locale, () => Promise<{ messages: Messages }>> = {
  en: () => import('./locales/en/system.po'),
  uk: () => import('./locales/uk/system.po'),
};

const systemLoading = new Map<Locale, Promise<void>>();
const systemLoaded = new Set<Locale>();

/** Whether the System tab's messages of a language are loaded. */
export function systemMessagesLoaded(locale: string): boolean {
  return isLocale(locale) && systemLoaded.has(locale);
}

/** Loads the System tab's messages of a language once, next to the app's own. */
export function loadSystemMessages(locale: string): Promise<void> {
  if (!isLocale(locale)) return Promise.resolve();
  let pending = systemLoading.get(locale);
  if (pending === undefined) {
    pending = SYSTEM_CATALOGS[locale]().then(
      ({ messages }) => {
        i18n.load(locale, messages);
        systemLoaded.add(locale);
      },
      (error: unknown) => {
        systemLoading.delete(locale);
        throw error;
      },
    );
    systemLoading.set(locale, pending);
  }
  return pending;
}

/** Loads a language's messages once; the app shows a language only after this. */
export function loadLocale(locale: Locale): Promise<void> {
  let pending = loading.get(locale);
  if (pending === undefined) {
    pending = CATALOGS[locale]().then(
      ({ messages }) => {
        i18n.load(locale, messages);
        loaded.add(locale);
      },
      (error: unknown) => {
        // A failed load is tried again on the next request, such as when the network is back.
        loading.delete(locale);
        throw error;
      },
    );
    loading.set(locale, pending);
  }
  return pending;
}

/** Loads the language, then switches to it and remembers it when asked. */
export async function switchLocale(locale: Locale, remember = false): Promise<void> {
  wanted = locale;
  await loadLocale(locale);
  if (wanted === locale) activateLocale(locale, remember);
}

/**
 * Switches the app to a language whose messages are loaded, and remembers it in this browser when
 * asked. Throws for a language not loaded yet; `switchLocale` loads first.
 */
export function activateLocale(locale: Locale, remember = false): void {
  if (!loaded.has(locale)) throw new Error(`The messages of ${locale} are not loaded`);
  wanted = locale;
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
