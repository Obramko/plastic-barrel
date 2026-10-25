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

export function notificationLine(language: Language, kind: string, printer: string): string {
  return NOTIFICATIONS[language][kind]?.(printer) ?? `${printer}: ${kind}`;
}
