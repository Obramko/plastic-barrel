import type { Language } from '@plastic-barrel/core';

/**
 * Every code a start of a one-off file with nobody at the start dialog can give (plain printing
 * 3.5): the hurdles, the refusals of the file and the printer, a print block in force and what the
 * start finds meanwhile.
 */
export const ONE_OFF_REFUSALS = [
  'needs_check',
  'not_cleared',
  'restart_waiting',
  'no_filament',
  'other_profile',
  'bed_too_small',
  'too_many_tools',
  'copy_mode',
  'mode_mismatch',
  'one_off_pause_change',
  'offline',
  'printing',
  'paused',
  'heating',
  'out_of_service',
  'start_in_progress',
  'print_writes_off',
  'print_blocked',
  'printer_not_found',
  'upload_not_one_off',
] as const;

type Words = Record<(typeof ONE_OFF_REFUSALS)[number], string> & {
  unknown: string;
  blockUntil: (end: string) => string;
  blockUntilLifted: string;
};

/**
 * Short, as a printer list beside a file shows them: "Plate not cleared", "Offline". The Ukrainian
 * words are the web catalog's (`packages/web/src/i18n/locales/uk/messages.po`) for the same states
 * and refusals, so the plugin and the farm's start dialog say the same thing; change them together.
 */
const WORDS: Record<Language, Words> = {
  en: {
    needs_check: 'Needs a check',
    not_cleared: 'Plate not cleared',
    restart_waiting: 'Restarts after the print',
    no_filament: 'No filament',
    other_profile: 'Sliced for another printer profile',
    bed_too_small: 'The objects do not fit the bed',
    too_many_tools: 'Needs more tools than the printer has',
    copy_mode: 'Sliced for copy or mirror mode',
    mode_mismatch: 'The file is for another printer mode',
    one_off_pause_change: 'Filament changes at a pause need a plate',
    offline: 'Offline',
    printing: 'Printing',
    paused: 'Paused',
    heating: 'Heating for something else',
    out_of_service: 'Out of service',
    start_in_progress: 'A start is under way',
    print_writes_off: 'Printing from the farm is off on this server',
    print_blocked: 'Print block in force',
    printer_not_found: 'No such printer',
    upload_not_one_off: 'The file is no longer among one-off files',
    unknown: 'Cannot start this file',
    blockUntil: (end) => `Print block until ${end}`,
    blockUntilLifted: 'Print block until someone lifts it',
  },
  uk: {
    needs_check: 'Потрібна перевірка',
    not_cleared: 'Друк не знято',
    restart_waiting: 'Перезапуск після друку',
    no_filament: 'Немає філаменту',
    other_profile: 'Нарізано для іншого профілю принтера',
    bed_too_small: 'Обʼєкти не вміщаються на стіл',
    too_many_tools: 'Потрібно більше інструментів, ніж має принтер',
    copy_mode: 'Нарізано для режиму копіювання чи дзеркала',
    mode_mismatch: 'Файл для іншого режиму принтера',
    one_off_pause_change: 'Зміни філаменту на паузі потребують плити',
    offline: 'Не на зв’язку',
    printing: 'Друкує',
    paused: 'На паузі',
    heating: 'Гріється для чогось іншого',
    out_of_service: 'Не працює',
    start_in_progress: 'Уже йде запуск',
    print_writes_off: 'Друк із ферми вимкнено на цьому сервері',
    print_blocked: 'Діє блокування друку',
    printer_not_found: 'Такого принтера немає',
    upload_not_one_off: 'Цього файлу вже немає серед разових файлів',
    unknown: 'Не може почати цей файл',
    blockUntil: (end) => `Діє блокування друку до ${end}`,
    blockUntilLifted: 'Діє блокування друку, доки хтось його не зніме',
  },
};

/**
 * When a print block ends, as its words say it in `timeZone`: "08:00" today, "17.11 08:00" on
 * another day.
 */
export function blockEndText(end: Date, now: Date, timeZone: string): string {
  const part = (options: Intl.DateTimeFormatOptions, at: Date) =>
    new Intl.DateTimeFormat('en-GB', { timeZone, ...options }).format(at);
  const day = { day: '2-digit', month: '2-digit' } as const;
  const time = part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, end);
  const date = part(day, end).replace('/', '.');
  return date === part(day, now).replace('/', '.') ? time : `${date} ${time}`;
}

/**
 * What a start refusal code means, in `language`, for a client that shows the farm's words rather
 * than its own, such as a slicer plugin. `print_blocked` with `blockEnd` says until when: the text
 * of `blockEndText`, or null for a block that lasts until someone lifts it. A code it does not know
 * says the printer cannot start the file.
 */
export function startRefusalWords(
  code: string,
  language: Language,
  detail: { blockEnd?: string | null } = {},
): string {
  const words = WORDS[language];
  if (code === 'print_blocked' && detail.blockEnd !== undefined) {
    return detail.blockEnd === null ? words.blockUntilLifted : words.blockUntil(detail.blockEnd);
  }
  if (code === 'blockUntil' || code === 'blockUntilLifted' || !Object.hasOwn(words, code)) {
    return words.unknown;
  }
  return words[code as (typeof ONE_OFF_REFUSALS)[number] | 'unknown'];
}
