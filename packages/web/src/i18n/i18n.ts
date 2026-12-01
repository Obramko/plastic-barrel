import { i18n, type Messages } from '@lingui/core';

/** The languages the app ships. There is no Russian translation and there will be none. */
export const LOCALES = ['en', 'uk'] as const;
export type Locale = (typeof LOCALES)[number];

const STORAGE_KEY = 'pb.locale';
/** The language shown last, chosen or not: an installed app offline has only its messages kept. */
const SHOWN_KEY = 'pb.locale.shown';

declare global {
  /**
   * The messages files each chunk of a build loaded so far has named, one per language; a build
   * splits the catalog along its chunks (`vite-plugins/message-parts.ts`). Absent on the dev server
   * and in tests.
   */
  var __pbMessageParts: Record<string, string>[] | undefined;
  /** What a chunk of a build awaits after naming its messages files, before its code runs. */
  var __pbLoadMessageParts: (() => Promise<void>) | undefined;
}

/**
 * The whole catalog of each language, for the dev server and the tests. A build has none: it loads
 * the messages each chunk names instead, so a page loads only the messages its code can show.
 */
const WHOLE_CATALOGS: Record<Locale, () => Promise<{ messages: Messages }>> | undefined =
  import.meta.env.PROD
    ? undefined
    : {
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

function readStored(key = STORAGE_KEY): string | null {
  try {
    return localStorage.getItem(key);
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

/**
 * The language of the first screen; the farm is asked only when this browser remembers none. When
 * the farm does not answer, such as offline, the language shown last stands in for it.
 */
export async function initialLocale(
  farmLanguage: () => Promise<string | null> = fetchFarmLanguage,
): Promise<Locale> {
  const stored = readStored();
  const farm = isLocale(stored) ? null : ((await farmLanguage()) ?? readStored(SHOWN_KEY));
  return pickLocale(stored, farm, typeof navigator === 'undefined' ? [] : navigator.languages);
}

/** Messages files loading or loaded, by address. */
const partLoads = new Map<string, Promise<void>>();

/**
 * Adds a chunk's messages without the change event `i18n.load` sends. Nothing on screen shows them
 * yet: the chunk waits for them before its code runs. The event would redraw every translated text
 * of the page at once, which on a phone held up the tap that opens a printer for a third of a
 * second. A switch of language still redraws: `i18n.activate` sends its own event.
 */
function addMessages(locale: Locale, messages: Messages): void {
  const emit = i18n.emit;
  i18n.emit = () => {};
  try {
    i18n.load(locale, messages);
  } finally {
    i18n.emit = emit;
  }
}

/** Loads one messages file of a chunk once; a failed one is tried again on the next request. */
function loadPart(locale: Locale, url: string): Promise<void> {
  let pending = partLoads.get(url);
  if (pending === undefined) {
    pending = fetch(url)
      .then(async (response) => {
        if (!response.ok) throw new Error(`${url} answered ${response.status}`);
        const { messages } = (await response.json()) as { messages: Messages };
        addMessages(locale, messages);
      })
      .catch((error: unknown) => {
        partLoads.delete(url);
        throw error;
      });
    partLoads.set(url, pending);
  }
  return pending;
}

/** Loads a language's messages of every chunk loaded so far, and of those that arrive meanwhile. */
async function loadParts(locale: Locale): Promise<void> {
  for (let done = 0; done < (globalThis.__pbMessageParts?.length ?? 0); ) {
    const parts = globalThis.__pbMessageParts?.slice(done) ?? [];
    done += parts.length;
    await Promise.all(parts.map((part) => (part[locale] ? loadPart(locale, part[locale]) : null)));
  }
}

/**
 * A chunk the app loads later waits here before its code runs, until its messages are loaded in
 * the language shown. It waits for as long as that takes, showing what stands in for it meanwhile:
 * a chunk whose code failed to run would stay broken until the page reloads. A language switch
 * under way loads the chunk's messages in the new language before it completes.
 */
globalThis.__pbLoadMessageParts = async () => {
  for (let wait = 500; ; wait = Math.min(wait * 2, 8000)) {
    const locale = i18n.locale;
    if (!isLocale(locale)) return;
    try {
      return await loadParts(locale);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
};

/**
 * Loads a language's messages; the app shows a language only after this. A build loads those of
 * every chunk loaded so far, the dev server and the tests the whole catalog once.
 */
export function loadLocale(locale: Locale): Promise<void> {
  if (globalThis.__pbMessageParts !== undefined || WHOLE_CATALOGS === undefined)
    return loadParts(locale).then(() => {
      loaded.add(locale);
    });
  let pending = loading.get(locale);
  if (pending === undefined) {
    pending = WHOLE_CATALOGS[locale]().then(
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
  try {
    localStorage.setItem(SHOWN_KEY, locale);
    if (remember) localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // Storage can be blocked; the choice then lasts for this page only.
  }
}

export { i18n };
