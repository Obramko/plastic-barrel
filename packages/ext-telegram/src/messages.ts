/** Bot texts. Ukrainian and English ship together (spec 2.1.7); there is no Russian. */
export type Language = 'en' | 'uk';

export function languageOf(code: string | undefined): Language {
  return code?.toLowerCase().startsWith('uk') ? 'uk' : 'en';
}

const STATES: Record<Language, Record<string, string>> = {
  en: {
    printing: 'printing',
    heating: 'heating',
    paused: 'paused',
    awaiting_clear: 'waiting to be cleared',
    idle: 'idle',
    error: 'error',
    offline: 'offline',
  },
  uk: {
    printing: 'друкують',
    heating: 'гріються',
    paused: 'на паузі',
    awaiting_clear: 'чекають зняття',
    idle: 'вільні',
    error: 'помилка',
    offline: 'офлайн',
  },
};

const PRINTERS: Record<Language, Record<Intl.LDMLPluralRule, string>> = {
  en: {
    zero: 'printers',
    one: 'printer',
    two: 'printers',
    few: 'printers',
    many: 'printers',
    other: 'printers',
  },
  uk: {
    zero: 'принтерів',
    one: 'принтер',
    two: 'принтери',
    few: 'принтери',
    many: 'принтерів',
    other: 'принтера',
  },
};

/** "3 printers", "21 принтер": a count of printers with the language's plural. */
function printers(language: Language, count: number): string {
  return `${count} ${PRINTERS[language][new Intl.PluralRules(language).select(count)]}`;
}

const TEXT = {
  en: {
    help: 'I send notifications from your plastic-barrel farm. Create a Telegram link code in plastic-barrel and send it here: /link CODE',
    linked: (username: string) => `Linked to ${username}. Notifications will arrive in this chat.`,
    badCode: 'That code is unknown, used or expired. Create a new one in plastic-barrel.',
    unlinked: 'Unlinked. This chat gets no more notifications.',
    noPrinters: 'Your account cannot see printers.',
    apiDown: 'plastic-barrel did not answer. Try again later.',
    status: (parts: string[]) => `Printers: ${parts.length === 0 ? 'none' : parts.join(', ')}`,
    needsCheck: (count: number) => `${count} need a check`,
    group: (count: number) => `${count} notifications:`,
    more: (count: number) => `…and ${count} more`,
    visitReminder: (names: string[]) =>
      `Time to go to the farm: ${names.join(', ')} (${printers('en', names.length)})`,
  },
  uk: {
    help: 'Я надсилаю сповіщення з вашої ферми plastic-barrel. Створіть у plastic-barrel код для Telegram і надішліть його сюди: /link КОД',
    linked: (username: string) => `Прив'язано до ${username}. Сповіщення приходитимуть у цей чат.`,
    badCode: 'Код невідомий, уже використаний або прострочений. Створіть новий у plastic-barrel.',
    unlinked: "Відв'язано. Сповіщення сюди більше не приходитимуть.",
    noPrinters: 'Вашому акаунту не можна дивитися принтери.',
    apiDown: 'plastic-barrel не відповідає. Спробуйте пізніше.',
    status: (parts: string[]) => `Принтери: ${parts.length === 0 ? 'жодного' : parts.join(', ')}`,
    needsCheck: (count: number) => `потребують перевірки: ${count}`,
    group: (count: number) => `Сповіщень: ${count}`,
    more: (count: number) => `…і ще ${count}`,
    visitReminder: (names: string[]) =>
      `Пора йти на ферму: ${names.join(', ')} (${printers('uk', names.length)})`,
  },
} as const;

export function text(language: Language) {
  return TEXT[language];
}

export function stateLabel(language: Language, state: string): string {
  return STATES[language][state] ?? state;
}

const NOTIFICATIONS: Record<Language, Record<string, (printer: string) => string>> = {
  en: {
    print_finished: (printer) => `${printer}: print finished`,
    print_failed: (printer) => `${printer}: print failed`,
    print_cancelled: (printer) => `${printer}: print cancelled`,
    needs_check: (printer) => `${printer}: needs a check`,
    printer_offline: (printer) => `${printer}: went offline`,
    printer_online: (printer) => `${printer}: back online`,
  },
  uk: {
    print_finished: (printer) => `${printer}: друк завершено`,
    print_failed: (printer) => `${printer}: друк не вдався`,
    print_cancelled: (printer) => `${printer}: друк скасовано`,
    needs_check: (printer) => `${printer}: потрібна перевірка`,
    printer_offline: (printer) => `${printer}: зник зі зв'язку`,
    printer_online: (printer) => `${printer}: знову на зв'язку`,
  },
};

/** Notifications about the farm rather than one printer, by kind and reason. */
const FARM_NOTIFICATIONS: Record<Language, Record<string, (reason: string | null) => string>> = {
  en: {
    catalog_rate_limited: (reason) =>
      reason === 'token'
        ? 'Printer database: GitHub limited the import, even with the farm’s GitHub token. Try again later.'
        : 'Printer database: GitHub limited the import. A GitHub token in Farm settings raises the limit.',
  },
  uk: {
    catalog_rate_limited: (reason) =>
      reason === 'token'
        ? 'База принтерів: GitHub обмежив імпорт навіть із токеном GitHub ферми. Спробуйте пізніше.'
        : 'База принтерів: GitHub обмежив імпорт. Токен GitHub у налаштуваннях ферми піднімає обмеження.',
  },
};

export function notificationLine(
  language: Language,
  kind: string,
  printer: string,
  reason: string | null = null,
): string {
  const farm = FARM_NOTIFICATIONS[language][kind];
  if (farm !== undefined) return farm(reason);
  return NOTIFICATIONS[language][kind]?.(printer) ?? `${printer}: ${kind}`;
}
