import type { Language } from '../settings.ts';

/** Why a printer does not take an action now, in the codes of the control routes. */
export type PrintRefusal =
  | 'offline'
  | 'not_ready'
  | 'start_in_progress'
  | 'action_in_progress'
  | 'action_waiting'
  | 'stop_in_progress'
  | 'needs_check'
  | 'no_print'
  | 'not_paused'
  | 'already_paused'
  | 'not_at_change'
  | 'filament_change_open';

/** The permissions a command may lack, by the names the app gives them. */
export type CommandPermission =
  | 'prints.pause'
  | 'prints.cancel'
  | 'prints.start'
  | 'queues.rows'
  | 'queues.manage'
  | 'orders.manage';

/** What the farm says while it proposes something and does it (bot commands spec). */
export interface CommandTexts {
  somethingElse: string;
  cancel: string;
  no: string;
  missing(permission: CommandPermission): string;
  whichPrinter(words: string): string;
  noPrinter(words: string): string;
  prints: {
    pause: string;
    resume: string;
    goOn: string;
    cancel: string;
    /** "Tiger: nothing prints there." */
    refused(name: string, why: PrintRefusal): string;
    /** Why the app refused a command, by its code; `answer` stands in for a code without words. */
    refusedAs(name: string, code: string, answer: string): string;
    /** The printer took the command and did not do it. */
    failed(name: string, answer: string): string;
    /** What a printer prints, and when it ends. */
    prints(what: string, endsAt: string | null): string;
    pauseOne(name: string, what: string): string;
    pauseMany(count: number): string;
    resumeOne(name: string, what: string): string;
    resumeMany(count: number): string;
    heats: string;
    pauseFirst(name: string, what: string): string;
    pausedNow(name: string): string;
    oneCancel: string;
    paused(name: string): string;
    resumed(name: string): string;
    cancelled(name: string): string;
    /** Klipper runs another command first. */
    waits(name: string): string;
    /** The print ended before Klipper took the command. */
    ended(name: string): string;
    unknown(name: string): string;
  };
}

const PERMISSIONS: Record<Language, Record<CommandPermission, string>> = {
  en: {
    'prints.pause': 'Pause and resume prints',
    'prints.cancel': 'Cancel prints',
    'prints.start': 'Start prints',
    'queues.rows': 'Add rows to queues',
    'queues.manage': 'Manage queues',
    'orders.manage': 'Manage orders',
  },
  uk: {
    'prints.pause': 'Ставити друк на паузу й продовжувати',
    'prints.cancel': 'Скасовувати друк',
    'prints.start': 'Запускати друк',
    'queues.rows': 'Додавати рядки в черги',
    'queues.manage': 'Керувати чергами',
    'orders.manage': 'Керувати замовленнями',
  },
};

const REFUSALS: Record<Language, Record<PrintRefusal, string>> = {
  en: {
    offline: 'the farm cannot reach it now',
    not_ready: 'Klipper is not ready there',
    start_in_progress: 'a print is starting there, try again when it runs',
    action_in_progress: 'another action is under way there',
    action_waiting: 'an earlier pause or cancel still waits there',
    stop_in_progress: 'an emergency stop or a restart is finishing there',
    needs_check: 'it waits for a check',
    no_print: 'nothing prints there',
    not_paused: 'its print is not paused',
    already_paused: 'its print is already paused',
    not_at_change: 'its pause is not a filament change, and you may go on only from one',
    filament_change_open: 'a filament change is open there, finish it at the printer or in the app',
  },
  uk: {
    offline: 'ферма зараз не має з ним зв’язку',
    not_ready: 'Klipper там не готовий',
    start_in_progress: 'там саме запускається друк, спробуйте, коли він піде',
    action_in_progress: 'там саме виконується інша дія',
    action_waiting: 'там ще чекає попередня пауза чи скасування',
    stop_in_progress: 'там саме завершується аварійна зупинка чи перезапуск',
    needs_check: 'він чекає перевірки',
    no_print: 'там нічого не друкується',
    not_paused: 'його друк не на паузі',
    already_paused: 'його друк уже на паузі',
    not_at_change: 'це не пауза на заміну філаменту, а вам можна продовжувати лише з такої',
    filament_change_open:
      'там триває заміна філаменту, завершіть її біля принтера або в застосунку',
  },
};

const TEXTS: Record<Language, CommandTexts> = {
  en: {
    somethingElse: 'Something else',
    cancel: 'Cancel',
    no: 'No',
    missing: (permission) =>
      `You may not do this: it takes the permission “${PERMISSIONS.en[permission]}”.`,
    whichPrinter: (words) => `Which printer is “${words}”?`,
    noPrinter: (words) => `I know no printer “${words}”. Which one is it?`,
    prints: {
      pause: 'Pause',
      resume: 'Resume',
      goOn: 'Continue the print',
      cancel: 'Cancel the print',
      refused: (name, why) => `${name}: ${REFUSALS.en[why]}.`,
      refusedAs: (name, code, answer) => {
        const why = REFUSALS.en[code as PrintRefusal];
        return why === undefined ? `${name} did not do it. It says: ${answer}` : `${name}: ${why}.`;
      },
      failed: (name, answer) => `${name} did not do it. It says: ${answer}`,
      prints: (what, endsAt) =>
        endsAt === null ? `It prints ${what}.` : `It prints ${what}, until about ${endsAt}.`,
      pauseOne: (name, what) => `Pause ${name}? ${what}`,
      pauseMany: (count) => `Pause ${count} printers?`,
      resumeOne: (name, what) => `Go on with the print on ${name}? ${what}`,
      resumeMany: (count) => `Go on with the prints on ${count} printers?`,
      heats: 'The nozzle heats up first.',
      pauseFirst: (name, what) => `Pause ${name} first? ${what}`,
      pausedNow: (name) => `${name} is paused. What next?`,
      oneCancel: 'One message cancels one print. Write which printer first.',
      paused: (name) => `${name} is paused.`,
      resumed: (name) => `${name} prints on.`,
      cancelled: (name) => `The print on ${name} is cancelled.`,
      waits: (name) =>
        `${name} has not taken it yet: Klipper finishes another command first. I will write here when it does.`,
      ended: (name) => `${name}: the print ended before that.`,
      unknown: (name) => `${name} has not answered. Look at the printer.`,
    },
  },
  uk: {
    somethingElse: 'Інше',
    cancel: 'Скасувати',
    no: 'Ні',
    missing: (permission) => `Вам цього не можна: потрібен дозвіл «${PERMISSIONS.uk[permission]}».`,
    whichPrinter: (words) => `Який принтер «${words}»?`,
    noPrinter: (words) => `Не знаю принтера «${words}». Який це?`,
    prints: {
      pause: 'Пауза',
      resume: 'Продовжити',
      goOn: 'Продовжити друк',
      cancel: 'Скасувати друк',
      refused: (name, why) => `${name}: ${REFUSALS.uk[why]}.`,
      refusedAs: (name, code, answer) => {
        const why = REFUSALS.uk[code as PrintRefusal];
        return why === undefined
          ? `${name} цього не зробив. Відповідь принтера: ${answer}`
          : `${name}: ${why}.`;
      },
      failed: (name, answer) => `${name} цього не зробив. Відповідь принтера: ${answer}`,
      prints: (what, endsAt) =>
        endsAt === null ? `Друкує ${what}.` : `Друкує ${what}, приблизно до ${endsAt}.`,
      pauseOne: (name, what) => `Поставити ${name} на паузу? ${what}`,
      pauseMany: (count) => `Поставити на паузу принтери (${count})?`,
      resumeOne: (name, what) => `Продовжити друк на ${name}? ${what}`,
      resumeMany: (count) => `Продовжити друк на принтерах (${count})?`,
      heats: 'Спершу нагріється сопло.',
      pauseFirst: (name, what) => `Спершу поставити ${name} на паузу? ${what}`,
      pausedNow: (name) => `${name} на паузі. Що далі?`,
      oneCancel: 'Одне повідомлення скасовує один друк. Напишіть, на якому принтері спершу.',
      paused: (name) => `${name} на паузі.`,
      resumed: (name) => `${name} друкує далі.`,
      cancelled: (name) => `Друк на ${name} скасовано.`,
      waits: (name) =>
        `${name} ще не взяв команду: Klipper спершу завершує іншу. Напишу тут, коли візьме.`,
      ended: (name) => `${name}: друк закінчився раніше.`,
      unknown: (name) => `${name} не відповів. Гляньте на принтер.`,
    },
  },
};

export function commandTexts(language: Language): CommandTexts {
  return TEXTS[language];
}
