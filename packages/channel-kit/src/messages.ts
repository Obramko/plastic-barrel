import { endSentence } from '@plastic-barrel/core';
import type { BedNotice, UploadNotice } from './events-client.ts';

/** Bot texts. Ukrainian and English ship together (spec 2.1.7); there is no Russian. */
export type Language = 'en' | 'uk';

export function languageOf(code: string | undefined): Language {
  return code?.toLowerCase().startsWith('uk') ? 'uk' : 'en';
}

const STATES: Record<Language, Record<string, string>> = {
  en: {
    printing: 'printing',
    heating: 'heating',
    stray_heat: 'heating with no print',
    waiting_to_start: 'waiting to start',
    paused: 'paused',
    awaiting_clear: 'waiting to be cleared',
    idle: 'idle',
    error: 'error',
    offline: 'offline',
  },
  uk: {
    printing: 'друкують',
    heating: 'гріються',
    stray_heat: 'гріються без друку',
    waiting_to_start: 'чекають старту',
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

/** The presence commands of a private chat (scheduler spec 4.2), and free or busy (spec 17.4). */
export type PresenceCommand =
  | 'leaving'
  | 'break'
  | 'staying'
  | 'skip'
  | 'coming'
  | 'dropby'
  | 'free'
  | 'busy';

/** What each presence command takes, as the answer to a command that was not understood. */
const USAGE: Record<Language, Record<PresenceCommand, string>> = {
  en: {
    leaving: 'Say when you leave: /leaving or /leaving 18:00.',
    break: 'Say when your break ends: /break 14:00.',
    staying: 'Say how long you stay: /staying 23:00.',
    skip: 'Say which part of a day you skip: /skip tomorrow, /skip tomorrow morning or /skip tomorrow afternoon.',
    coming: 'Say when you come: /coming tomorrow 10:00-20:00.',
    dropby: 'Say when you drop by: /dropby 20:00-20:45 or /dropby 20:00 22:00.',
    free: 'Say until when you have time for plates that take attention: /free 14:00.',
    busy: 'Say /busy when you have no time for plates that take attention.',
  },
  uk: {
    leaving: 'Скажіть, коли ви йдете: /leaving або /leaving 18:00.',
    break: 'Скажіть, до котрої у вас перерва: /break 14:00.',
    staying: 'Скажіть, до котрої ви залишаєтеся: /staying 23:00.',
    skip: 'Скажіть, яку частину дня вас не буде: /skip tomorrow, /skip tomorrow morning або /skip tomorrow afternoon.',
    coming: 'Скажіть, коли ви прийдете: /coming tomorrow 10:00-20:00.',
    dropby: 'Скажіть, коли ви заглянете: /dropby 20:00-20:45 або /dropby 20:00 22:00.',
    free: 'Скажіть, до котрої у вас є час на плити з морокою: /free 14:00.',
    busy: 'Напишіть /busy, коли часу на плити з морокою немає.',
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
    visitReminder: (names: string[], location: string | null = null) =>
      `Time to go to the farm${location === null ? '' : ` (${location})`}: ${names.join(', ')} (${printers('en', names.length)})`,
    goingButton: 'I’m going',
    notGoingButton: 'Not going',
    onTheWay: (name: string, since: string) => `${name} is on the way (since ${since}).`,
    onTheWayNotice: (name: string, since: string, location: string | null) =>
      `${name} is on the way${location === null ? '' : ` to ${location}`} (since ${since}), no need to go.`,
    youAreOnYourWay: (until: string) =>
      `You are on your way. If nobody confirms a check or clears a plate by ${until}, everyone is reminded again.`,
    goingAnswer: 'Everyone else now sees that you are on your way.',
    notGoingAnswer: 'Taken back. Everyone is reminded again.',
    notOnYourWay: 'You are not on your way right now.',
    noVisit: 'The farm needs no visit right now.',
    locationRequired: 'Choose a location: the farm has more than one.',
    locationGone: 'That location no longer exists.',
    cannotOperate: 'Your account cannot clear plates or confirm checks.',
    cannotStart: 'Your account cannot start prints.',
    cannotReject: 'Your account cannot report rejected parts.',
    doneButton: 'Done',
    backButton: 'Back',
    stepperPart: (part: string, count: number, max: number) => `${part}: ${count}/${max}`,
    aPart: 'A part',
    tooManyParts:
      'Too many parts to count here. Enter the numbers in the app, or answer All rejected or Some rejected.',
    rejectsAnswer: (count: number) => `Cleared, ${count} rejected.`,
    clearedButton: 'Cleared',
    clearedRepeatButton: 'Cleared, repeat',
    rejectsButton: 'Rejects…',
    allRejectedButton: 'All rejected',
    someRejectedButton: 'Some rejected',
    spoolReplacedButton: 'Spool replaced',
    switchOffButton: 'Switch off',
    backToAutoButton: 'Back to auto',
    switchedOffAnswer: 'Switched off.',
    backToAutoAnswer: 'Back in auto.',
    mayNotDoThat: 'You may not do that.',
    stillPrinting: 'A print is on, so nothing was switched off.',
    yesButton: 'Yes',
    noButton: 'No',
    printerButton: (printer: string, label: string) => `${printer}: ${label}`,
    clearedAnswer: 'Cleared.',
    clearedRepeatAnswer: 'Cleared, and the print started again.',
    repeatNotStartedAnswer:
      'Cleared, but the print did not start again. I sent you the reason in our private chat.',
    allRejectedAnswer: 'Cleared, all parts rejected.',
    someRejectedAnswer: 'Cleared. The number of rejects is still needed.',
    alreadyCleared: 'The plate is already cleared.',
    plateInUse: 'A print is on this plate, so it cannot be cleared.',
    spoolReplacedAnswer: 'Spool replaced.',
    spoolKeptAnswer: 'Noted: the same spool.',
    noSpoolQuestion: 'Nobody asks about this spool any more.',
    noFilamentKnown: 'The printer’s filament is not known, so nothing was changed.',
    noUnusedSpool: 'Spoolman has no unused spool of this filament left.',
    spoolmanDown: 'Spoolman cannot be reached.',
    printerGone: 'That printer no longer exists.',
    linkYourOwnChat: 'Link your own chat with this bot first, then press the button again.',
    notLinked: 'This chat is no longer linked. Link it again in plastic-barrel.',
    presenceGroup:
      'Say this in your private chat with the bot: a presence change is about one person.',
    presenceUsage: (command: PresenceCommand, withLocation: boolean) =>
      `${USAGE.en[command]}${withLocation ? ' With several locations, end with the location name.' : ''}`,
    unknownLocation: (name: string, names: string[]) =>
      `There is no location called ${name}. Locations: ${names.join(', ')}.`,
    locationNeeded: (names: string[]) =>
      `The farm has several locations; end the command with one of them: ${names.join(', ')}.`,
    until: (time: string) => `until ${time}`,
    atTime: (time: string) => `at ${time}`,
    span: (from: string, to: string) => `from ${from} to ${to}`,
    staying: (when: string) => `you stay ${when}`,
    leaving: (when: string | null) => (when === null ? 'you are leaving now' : `you leave ${when}`),
    onBreak: (when: string) => `you are on a break ${when}`,
    skipping: (when: string) => `you are not coming ${when}`,
    coming: (when: string) => `you are coming ${when}`,
    droppingBy: (when: string) => `you drop by ${when}`,
    free: (when: string) => `you have time ${when}`,
    busy: 'you are busy',
    presenceNoted: (what: string, location: string | null, yours: string | null) =>
      `Noted: ${what}${location === null ? '' : ` (${location})`}.${yours === null ? '' : ` That is ${yours} for you.`}`,
    askLocation: 'Which location?',
    askLeaving: 'When do you leave?',
    askStaying: 'Until when do you stay?',
    askBreak: 'Until when is your break?',
    askFree: 'Until when do you have time?',
    askSkip: 'When are you not coming?',
    askComingDay: 'Which day do you come?',
    askDropbyDay: 'Which day do you drop by?',
    askTime: 'At what time?',
    optionNow: 'Now',
    optionIn30: 'In 30 minutes',
    optionIn60: 'In an hour',
    optionFor30: 'For 30 minutes',
    optionFor60: 'For an hour',
    optionFor120: 'For two hours',
    optionMore60: 'One more hour',
    optionMore120: 'Two more hours',
    optionUntil: (time: string) => `Until ${time}`,
    optionToday: 'Today',
    optionTodayAfternoon: 'This afternoon',
    optionTomorrow: 'Tomorrow',
    optionTomorrowMorning: 'Tomorrow morning',
    optionTomorrowAfternoon: 'Tomorrow afternoon',
    optionUsual: (from: string, to: string) => `As usual, ${from}–${to}`,
    optionStaffed: (from: string, to: string) => `Opening hours, ${from}–${to}`,
    optionOther: 'Other time…',
    typePrompt: (command: PresenceCommand) =>
      command === 'coming' || command === 'dropby'
        ? 'Write the time, for example 18:00-21:00.'
        : command === 'staying'
          ? 'Write until when you stay, for example 23:00.'
          : command === 'break'
            ? 'Write when your break ends, for example 14:00.'
            : command === 'free'
              ? 'Write until when you have time, for example 14:00.'
              : 'Write when you leave, for example 18:00.',
    questionExpired: 'This question has expired. Send the command again.',
    linkPrompt: 'Send the link code from plastic-barrel.',
    confirmNone: 'No start waits for a confirmation.',
    confirmHeader: 'Starts that wait for a confirmation:',
    confirmLine: (printer: string, plate: string, heat: string) =>
      `${printer}: ${plate}, heat-up ${heat}`,
    confirmBlock: 'after a print block',
    confirmPauseChange: 'the plate changes filament at a pause, someone has to be there',
    confirmSpoolFirst: 'change the spool first',
    confirmUnmapped: (profiles: string[], spool: string) =>
      `the filament profile ${profiles.map((name) => `“${name}”`).join(', ')} is linked to no filament yet; the printer holds ${spool}`,
    confirmSpool: (material: string, colour: string, spoolId: string | null) =>
      `${material || 'filament'}${colour === '' ? '' : ` #${colour}`}${spoolId === null ? '' : `, spool ${spoolId}`}`,
    confirmNoSpool: 'no known spool',
    confirmShadow: 'The scheduler runs in shadow mode: a confirmation reaches no printer.',
    confirmButton: 'Confirm start',
    confirmOnceButton: 'This time only',
    confirmSaveButton: 'Save this compatibility',
    confirmedAnswer: 'Start confirmed.',
    confirmedSavedAnswer: 'Start confirmed, compatibility saved.',
    confirmedNamed: (printer: string) => `${printer}: start confirmed.`,
    nothingToConfirm: (printer: string) => `${printer}: nothing waits for a start confirmation.`,
    nothingToConfirmAnswer: 'Nothing on this printer waits for a confirmation.',
    cannotConfirm: 'Your account cannot confirm starts.',
    cannotMap: 'Your account cannot link filaments.',
    unknownPrinter: (name: string, names: string[]) =>
      `There is no printer called “${name}”. Printers: ${names.join(', ')}.`,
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
    visitReminder: (names: string[], location: string | null = null) =>
      `Пора йти на ферму${location === null ? '' : ` (${location})`}: ${names.join(', ')} (${printers('uk', names.length)})`,
    goingButton: 'Я йду',
    notGoingButton: 'Не йду',
    onTheWay: (name: string, since: string) => `${name} уже в дорозі (з ${since}).`,
    onTheWayNotice: (name: string, since: string, location: string | null) =>
      `${name} уже в дорозі${location === null ? '' : ` на локацію ${location}`} (з ${since}), йти не треба.`,
    youAreOnYourWay: (until: string) =>
      `Ви в дорозі. Якщо до ${until} ніхто не підтвердить перевірку і не зніме друк, нагадування отримають усі знову.`,
    goingAnswer: 'Усі інші тепер бачать, що ви в дорозі.',
    notGoingAnswer: 'Скасовано. Нагадування отримають усі знову.',
    notOnYourWay: 'Зараз ви не в дорозі.',
    noVisit: 'Зараз на ферму йти не потрібно.',
    locationRequired: 'Виберіть локацію: на фермі їх більше однієї.',
    locationGone: 'Цієї локації більше немає.',
    cannotOperate: 'Ваш акаунт не має права знімати друк і підтверджувати перевірки.',
    cannotStart: 'Ваш акаунт не має права запускати друк.',
    cannotReject: 'Ваш акаунт не має права вказувати брак.',
    doneButton: 'Готово',
    backButton: 'Назад',
    stepperPart: (part: string, count: number, max: number) => `${part}: ${count}/${max}`,
    aPart: 'Деталь',
    tooManyParts:
      'Забагато деталей, щоб рахувати тут. Введіть кількість у застосунку або відповідайте «Усе в брак» чи «Частковий брак».',
    rejectsAnswer: (count: number) => `Знято, у браку: ${count}.`,
    clearedButton: 'Знято',
    clearedRepeatButton: 'Знято, повторити',
    rejectsButton: 'Брак…',
    allRejectedButton: 'Усе в брак',
    someRejectedButton: 'Частковий брак',
    spoolReplacedButton: 'Котушку замінено',
    switchOffButton: 'Вимкнути',
    backToAutoButton: 'Повернути в авто',
    switchedOffAnswer: 'Вимкнено.',
    backToAutoAnswer: 'Знову в режимі «Авто».',
    mayNotDoThat: 'Вам не можна цього робити.',
    stillPrinting: 'Іде друк, тож нічого не вимкнено.',
    yesButton: 'Так',
    noButton: 'Ні',
    printerButton: (printer: string, label: string) => `${printer}: ${label}`,
    clearedAnswer: 'Знято.',
    clearedRepeatAnswer: 'Знято, друк почався знову.',
    repeatNotStartedAnswer:
      'Знято, але друк не почався знову. Причину я надіслав вам в особисті повідомлення.',
    allRejectedAnswer: 'Знято, усі деталі в браку.',
    someRejectedAnswer: 'Знято. Кількість браку ще треба вказати.',
    alreadyCleared: 'Плиту вже знято.',
    plateInUse: 'На плиті йде друк, тож її не можна знімати.',
    spoolReplacedAnswer: 'Котушку замінено.',
    spoolKeptAnswer: 'Записано: котушка та сама.',
    noSpoolQuestion: 'Про цю котушку вже не питають.',
    noFilamentKnown: 'Невідомо, який філамент у принтері, тож нічого не змінено.',
    noUnusedSpool: 'У Spoolman не лишилося невикористаної котушки цього філаменту.',
    spoolmanDown: 'Spoolman недоступний.',
    printerGone: 'Цього принтера вже немає.',
    linkYourOwnChat:
      "Спершу прив'яжіть до цього бота свій особистий чат, потім натисніть кнопку ще раз.",
    notLinked: "Цей чат більше не прив'язано. Прив'яжіть його знову в plastic-barrel.",
    presenceGroup:
      'Напишіть це в особистому чаті з ботом: зміна присутності стосується однієї людини.',
    presenceUsage: (command: PresenceCommand, withLocation: boolean) =>
      `${USAGE.uk[command]}${withLocation ? ' Якщо локацій кілька, в кінці вкажіть назву локації.' : ''}`,
    unknownLocation: (name: string, names: string[]) =>
      `Локації «${name}» немає. Локації: ${names.join(', ')}.`,
    locationNeeded: (names: string[]) =>
      `На фермі кілька локацій; в кінці команди вкажіть одну з них: ${names.join(', ')}.`,
    until: (time: string) => `до ${time}`,
    atTime: (time: string) => `о ${time}`,
    span: (from: string, to: string) => `з ${from} до ${to}`,
    staying: (when: string) => `ви залишаєтеся ${when}`,
    leaving: (when: string | null) => (when === null ? 'ви йдете зараз' : `ви йдете ${when}`),
    onBreak: (when: string) => `у вас перерва ${when}`,
    skipping: (when: string) => `вас не буде ${when}`,
    coming: (when: string) => `ви будете ${when}`,
    droppingBy: (when: string) => `ви заглянете ${when}`,
    free: (when: string) => `у вас є час ${when}`,
    busy: 'ви зайняті',
    presenceNoted: (what: string, location: string | null, yours: string | null) =>
      `Прийнято: ${what}${location === null ? '' : ` (${location})`}.${yours === null ? '' : ` Для вас це ${yours}.`}`,
    askLocation: 'Яка локація?',
    askLeaving: 'Коли ви йдете?',
    askStaying: 'До котрої ви лишаєтеся?',
    askBreak: 'До котрої у вас перерва?',
    askFree: 'До котрої у вас є час?',
    askSkip: 'Коли вас не буде?',
    askComingDay: 'Коли ви прийдете?',
    askDropbyDay: 'Коли ви заглянете?',
    askTime: 'О котрій?',
    optionNow: 'Зараз',
    optionIn30: 'Через 30 хв',
    optionIn60: 'Через годину',
    optionFor30: 'На 30 хв',
    optionFor60: 'На годину',
    optionFor120: 'На 2 години',
    optionMore60: 'Ще годину',
    optionMore120: 'Ще 2 години',
    optionUntil: (time: string) => `До ${time}`,
    optionToday: 'Сьогодні',
    optionTodayAfternoon: 'Сьогодні після обіду',
    optionTomorrow: 'Завтра',
    optionTomorrowMorning: 'Завтра зранку',
    optionTomorrowAfternoon: 'Завтра після обіду',
    optionUsual: (from: string, to: string) => `Як зазвичай, ${from}–${to}`,
    optionStaffed: (from: string, to: string) => `Години роботи, ${from}–${to}`,
    optionOther: 'Інший час…',
    typePrompt: (command: PresenceCommand) =>
      command === 'coming' || command === 'dropby'
        ? 'Напишіть час, наприклад 18:00-21:00.'
        : command === 'staying'
          ? 'Напишіть, до котрої ви лишаєтеся, наприклад 23:00.'
          : command === 'break'
            ? 'Напишіть, до котрої у вас перерва, наприклад 14:00.'
            : command === 'free'
              ? 'Напишіть, до котрої у вас є час, наприклад 14:00.'
              : 'Напишіть, о котрій ви йдете, наприклад 18:00.',
    questionExpired: 'Це питання вже застаріло. Надішліть команду ще раз.',
    linkPrompt: "Надішліть код прив'язки з plastic-barrel.",
    confirmNone: 'Жоден старт не чекає підтвердження.',
    confirmHeader: 'Чекають підтвердження старту:',
    confirmLine: (printer: string, plate: string, heat: string) =>
      `${printer}: ${plate}, нагрів ${heat}`,
    confirmBlock: 'після блокування друку',
    confirmPauseChange: 'плита міняє філамент на паузі, хтось має бути поруч',
    confirmSpoolFirst: 'спершу треба замінити котушку',
    confirmUnmapped: (profiles: string[], spool: string) =>
      `профіль філаменту ${profiles.map((name) => `«${name}»`).join(', ')} ще не пов’язаний із жодним філаментом; на принтері ${spool}`,
    confirmSpool: (material: string, colour: string, spoolId: string | null) =>
      `${material || 'філамент'}${colour === '' ? '' : ` #${colour}`}${spoolId === null ? '' : `, котушка ${spoolId}`}`,
    confirmNoSpool: 'невідома котушка',
    confirmShadow: 'Планувальник працює в тіньовому режимі: підтвердження не дійде до принтера.',
    confirmButton: 'Підтвердити старт',
    confirmOnceButton: 'Лише цього разу',
    confirmSaveButton: 'Зберегти сумісність',
    confirmedAnswer: 'Старт підтверджено.',
    confirmedSavedAnswer: 'Старт підтверджено, сумісність збережено.',
    confirmedNamed: (printer: string) => `${printer}: старт підтверджено.`,
    nothingToConfirm: (printer: string) => `${printer}: ніщо не чекає підтвердження старту.`,
    nothingToConfirmAnswer: 'На цьому принтері ніщо не чекає підтвердження.',
    cannotConfirm: 'Ваш акаунт не має права підтверджувати старт.',
    cannotMap: 'Ваш акаунт не має права пов’язувати філаменти.',
    unknownPrinter: (name: string, names: string[]) =>
      `Принтера «${name}» немає. Принтери: ${names.join(', ')}.`,
  },
} as const;

/** The question until when a person on site stays (shift-end spec 6 to 8). */
const SHIFT_END = {
  en: {
    question: (location: string | null) =>
      `Until when are you staying today${location === null ? '' : ` at ${location}`}?`,
    waiting: (printers: string[], until: string) =>
      `Waiting for your answer until ${until}: ${printers.join(', ')}.`,
    otherButton: 'Other time',
    unknownButton: 'Don’t know yet',
    stopButton: 'Don’t ask today',
    typeTime: 'Send the time, such as 20:15.',
    notATime: 'That is not a time. Send it as 20:15.',
    noted: (until: string) => `Until ${until}, noted.`,
    notedUnknown: 'Noted. I will ask again later.',
    notedStop: 'Noted. No more questions today.',
    closed: 'This question is closed.',
    printLine: (printer: string, plate: string, until: string) =>
      `${printer} prints ${plate} until ${until}`,
    waitLine: (printer: string) => `${printer} waits`,
    noAnswer: (at: string, started: boolean, plannedFor: string, lines: string[]) =>
      `No answer by ${at}. ${started ? 'Started' : 'Planned'} for an end at ${plannedFor}` +
      (lines.length === 0 ? '.' : `: ${lines.join(', ')}.`),
  },
  uk: {
    question: (location: string | null) =>
      `До котрої ви сьогодні залишаєтеся${location === null ? '' : ` (${location})`}?`,
    waiting: (printers: string[], until: string) =>
      `На вашу відповідь до ${until} чекають: ${printers.join(', ')}.`,
    otherButton: 'Інший час',
    unknownButton: 'Ще не знаю',
    stopButton: 'Не питати сьогодні',
    typeTime: 'Надішліть час, наприклад 20:15.',
    notATime: 'Це не час. Надішліть його як 20:15.',
    noted: (until: string) => `До ${until}, записано.`,
    notedUnknown: 'Записано. Спитаю пізніше.',
    notedStop: 'Записано. Сьогодні більше не питатиму.',
    closed: 'Це питання вже закрите.',
    printLine: (printer: string, plate: string, until: string) =>
      `${printer} друкує «${plate}» до ${until}`,
    waitLine: (printer: string) => `${printer} чекає`,
    noAnswer: (at: string, started: boolean, plannedFor: string, lines: string[]) =>
      `Відповіді до ${at} не було. ${started ? 'Запущено' : 'Заплановано'} з розрахунку на ${plannedFor}` +
      (lines.length === 0 ? '.' : `: ${lines.join(', ')}.`),
  },
} as const;

const QUIET = {
  en: {
    quietUntil: (until: string) => `Quiet until ${until}: messages come without a sound.`,
    dangerRings: 'Warnings about danger to the hardware still ring.',
    notQuiet: 'Not quiet now: messages come with a sound.',
    next: (from: string, to: string) => `Next quiet hours: ${from} to ${to}.`,
    hourButton: '1 hour',
    threeHoursButton: '3 hours',
    morningButton: 'Until morning',
    soundButton: 'Turn the sound back on',
    personal: 'Quiet hours are personal. Send /quiet in your own chat with me.',
    failed: 'Could not change it. Try again later.',
  },
  uk: {
    quietUntil: (until: string) => `Тиша до ${until}: повідомлення приходять без звуку.`,
    dangerRings: 'Попередження про небезпеку для обладнання все одно приходять зі звуком.',
    notQuiet: 'Зараз не тихо: повідомлення приходять зі звуком.',
    next: (from: string, to: string) => `Наступні тихі години: з ${from} до ${to}.`,
    hourButton: '1 година',
    threeHoursButton: '3 години',
    morningButton: 'До ранку',
    soundButton: 'Увімкнути звук знову',
    personal: 'Тихі години особисті. Надішліть /quiet у свій чат зі мною.',
    failed: 'Не вдалося змінити. Спробуйте пізніше.',
  },
} as const;

/** A link names at most this many printers; the rest are counted. */
const MAX_LINKED_NAMES = 6;

/** "Luna, Mittens and Tiger", "Luna, Mittens і Tiger": names as the language lists them. */
function listOf(language: Language, names: string[]): string {
  return new Intl.ListFormat(LOCALES[language], { type: 'conjunction' }).format(names);
}

/** The names to list, the seventh and later counted as one more item ("and 2 more"). */
function namedPrinters(language: Language, names: string[]): string {
  const shown = names.slice(0, MAX_LINKED_NAMES);
  const more = names.length - shown.length;
  return listOf(language, more > 0 ? [...shown, CONNECT[language].more(more)] : shown);
}

/**
 * Linking a chat with a button from the bot (Google spec 6.2, 7.4): what a chat the farm does not
 * know is told, and what the bot says once it is linked.
 */
const CONNECT = {
  en: {
    unknownPerson: 'I don’t know who you are on the farm yet.',
    connectButton: 'Connect to the farm',
    orCode:
      'Or create a link code on your account page in plastic-barrel and send it here: /link CODE',
    noButton:
      'The farm’s public address is not set, so I have no button to connect you. Create a link code on your account page in plastic-barrel and send it here: /link CODE',
    more: (count: number) => `${count} more`,
    linked: (printers: string[]) =>
      printers.length === 0
        ? 'Done. Notifications will come here.'
        : `Done. Notifications for ${namedPrinters('en', printers)} will come here.`,
    help: 'I send notifications from your plastic-barrel farm to this chat. To stop them, send /unlink.',
    connectSpace: 'Connect this space to the farm.',
    connectSpaceButton: 'Connect',
    connectPresser: 'Connect your Google Chat to the farm, so the buttons here act for you.',
    connectPresserNoChat:
      'Connect your Google Chat to the farm: write to me in a direct message, then press the button again.',
  },
  uk: {
    unknownPerson: 'Я ще не знаю, хто ви на фермі.',
    connectButton: 'Під’єднатися до ферми',
    orCode:
      'Або створіть код прив’язки на сторінці свого облікового запису в plastic-barrel і надішліть його сюди: /link КОД',
    noButton:
      'Публічну адресу ферми не задано, тому кнопки, щоб під’єднатися, немає. Створіть код прив’язки на сторінці свого облікового запису в plastic-barrel і надішліть його сюди: /link КОД',
    more: (count: number) => `ще ${count}`,
    linked: (printers: string[]) =>
      printers.length === 0
        ? 'Готово. Сповіщення приходитимуть сюди.'
        : `Готово. Сповіщення щодо ${namedPrinters('uk', printers)} приходитимуть сюди.`,
    help: 'Я надсилаю сюди сповіщення з вашої ферми plastic-barrel. Щоб вони більше не приходили, надішліть /unlink.',
    connectSpace: 'Під’єднайте цей простір до ферми.',
    connectSpaceButton: 'Під’єднати',
    connectPresser: 'Під’єднайте свій Google Chat до ферми, щоб кнопки тут діяли від вашого імені.',
    connectPresserNoChat:
      'Під’єднайте свій Google Chat до ферми: напишіть мені в особисті повідомлення, а потім натисніть кнопку ще раз.',
  },
} as const;

/**
 * The day thread of a group chat (Google spec 8.2-8.4): its head message, which the bot keeps up to
 * date, and the bot's replies in the thread. Names come in already written, so a mention reads as
 * the channel writes one.
 */
const DAY = {
  en: {
    subtitle: 'Updates itself; replies are in the thread below.',
    whenToGo: 'When to go',
    visitsToday: 'Visits today',
    whoWillBeThere: 'Who will be there',
    farmNow: 'Farm now',
    nextVisit: (time: string, location: string | null) =>
      `Next visit at ${time}${location === null ? '' : ` at ${location}`}`,
    visitNow: (location: string | null) => `Visit now${location === null ? '' : ` at ${location}`}`,
    noNeed: 'No need to go to the farm now.',
    clear: (names: string) => `${names}: clear the plate`,
    spool: (names: string) => `${names}: load a spool`,
    look: (names: string) => `${names}: see why it is paused`,
    going: (who: string) => `${who} is going`,
    noVisits: 'No visits planned today.',
    span: (from: string, to: string) => `${from}–${to}`,
    onBreak: (from: string, to: string) => `break ${from}–${to}`,
    notComing: 'not coming today',
    nobody: 'Nobody is expected at the farm today.',
    problems: (names: string) => `Problem: ${names}`,
    timeToGo: (time: string | null, location: string | null) =>
      `Time to go: visit ${time === null ? 'now' : `at ${time}`}${location === null ? '' : ` at ${location}`}`,
    stayingButton: 'Staying until…',
    comingButton: 'Coming…',
    breakButton: 'Break…',
    leavingButton: 'Leaving now',
    skipButton: 'Not coming today',
    moreButton: 'More…',
    dropbyButton: 'Dropping by…',
    freeButton: 'Have time until…',
    busyButton: 'Busy',
    chooseTime: 'Choose a time',
    otherTime: 'Or type another',
    location: 'Location',
    more: 'More about today',
    traceStaying: (who: string, time: string) => `${who} stays until ${time}`,
    traceLeavingNow: (who: string) => `${who} is leaving the farm`,
    traceLeaving: (who: string, time: string) => `${who} leaves at ${time}`,
    traceBreak: (who: string, time: string) => `${who} is on a break until ${time}`,
    traceAwayToday: (who: string) => `${who} is not coming today`,
    traceAway: (who: string, from: string, to: string) =>
      `${who} is not coming from ${from} to ${to}`,
    traceComing: (who: string, from: string, to: string) =>
      `${who} is coming from ${from} to ${to}`,
    traceDropby: (who: string, from: string, to: string) => `${who} drops by from ${from} to ${to}`,
    traceFree: (who: string, time: string) => `${who} has time until ${time}`,
    traceBusy: (who: string) => `${who} is busy`,
    traceGoing: (who: string, time: string | null) =>
      time === null ? `${who} is going to the farm` : `${who} is going to the ${time} visit`,
    traceNotGoing: (who: string) => `${who} is not going after all`,
  },
  uk: {
    subtitle: 'Оновлюється само; відповіді в треді нижче.',
    whenToGo: 'Коли йти',
    visitsToday: 'Обходи сьогодні',
    whoWillBeThere: 'Хто буде',
    farmNow: 'Ферма зараз',
    nextVisit: (time: string, location: string | null) =>
      `Наступний обхід о ${time}${location === null ? '' : ` на локації ${location}`}`,
    visitNow: (location: string | null) =>
      `Обхід зараз${location === null ? '' : ` на локації ${location}`}`,
    noNeed: 'Зараз на ферму йти не треба.',
    clear: (names: string) => `${names}: зняти плиту`,
    spool: (names: string) => `${names}: поставити котушку`,
    look: (names: string) => `${names}: подивитися, чому на паузі`,
    going: (who: string) => `Йде ${who}`,
    noVisits: 'Сьогодні обходів не заплановано.',
    span: (from: string, to: string) => `${from}–${to}`,
    onBreak: (from: string, to: string) => `перерва ${from}–${to}`,
    notComing: 'сьогодні не прийде',
    nobody: 'Сьогодні на фермі нікого не чекають.',
    problems: (names: string) => `Проблема: ${names}`,
    timeToGo: (time: string | null, location: string | null) =>
      `Час іти: обхід ${time === null ? 'зараз' : `о ${time}`}${location === null ? '' : ` на локації ${location}`}`,
    stayingButton: 'Буду до…',
    comingButton: 'Прийду…',
    breakButton: 'Перерва…',
    leavingButton: 'Йду з ферми',
    skipButton: 'Сьогодні не прийду',
    moreButton: 'Ще…',
    dropbyButton: 'Загляну…',
    freeButton: 'Є час до…',
    busyButton: 'Немає часу',
    chooseTime: 'Оберіть час',
    otherTime: 'Або впишіть інший',
    location: 'Локація',
    more: 'Ще про сьогодні',
    traceStaying: (who: string, time: string) => `${who} буде до ${time}`,
    traceLeavingNow: (who: string) => `${who} йде з ферми`,
    traceLeaving: (who: string, time: string) => `${who} піде о ${time}`,
    traceBreak: (who: string, time: string) => `${who}: перерва до ${time}`,
    traceAwayToday: (who: string) => `${who} сьогодні не прийде`,
    traceAway: (who: string, from: string, to: string) => `${who} не буде з ${from} до ${to}`,
    traceComing: (who: string, from: string, to: string) => `${who} буде з ${from} до ${to}`,
    traceDropby: (who: string, from: string, to: string) => `${who} загляне з ${from} до ${to}`,
    traceFree: (who: string, time: string) => `${who} має час до ${time}`,
    traceBusy: (who: string) => `${who}: немає часу`,
    traceGoing: (who: string, time: string | null) =>
      time === null ? `${who} йде на ферму` : `${who} йде на обхід о ${time}`,
    traceNotGoing: (who: string) => `${who} таки не йде`,
  },
} as const;

/** The texts of a group chat's day thread, in the chat's language. */
export function dayText(language: Language) {
  return DAY[language];
}

/** "Monday 17 November", "Понеділок, 17 листопада": the date a day thread is about. */
export function dayTitle(language: Language, date: string): string {
  const written = new Intl.DateTimeFormat(LOCALES[language], {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(Date.parse(`${date}T12:00:00Z`));
  return written.charAt(0).toLocaleUpperCase(LOCALES[language]) + written.slice(1);
}

/** The texts of linking a chat with a button from the bot, in the chat's language. */
export function connectText(language: Language) {
  return CONNECT[language];
}

/** The texts of quiet hours (spec 4.8.3a), in the chat's language. */
export function quietText(language: Language) {
  return QUIET[language];
}

/** The texts of the question until when, in the chat's language. */
export function shiftEndText(language: Language) {
  return SHIFT_END[language];
}

export function text(language: Language) {
  return TEXT[language];
}

/** What a press of a button did to a plate or a spool, for the note it leaves on the message. */
export type DoneWhat =
  | 'cleared'
  | 'repeat'
  | 'all_rejected'
  | 'some_rejected'
  | 'rejects'
  | 'spool'
  | 'spool_kept'
  | 'switched_off'
  | 'auto';

const DONE: Record<Language, Record<DoneWhat, (who: string, count: number) => string>> = {
  en: {
    cleared: (who) => `cleared by ${who}`,
    repeat: (who) => `cleared by ${who}, repeat`,
    all_rejected: (who) => `cleared by ${who}, all rejected`,
    some_rejected: (who) => `cleared by ${who}, some rejected`,
    rejects: (who, count) => `cleared by ${who}, ${count} rejected`,
    spool: (who) => `spool replaced by ${who}`,
    spool_kept: (who) => `same spool, said ${who}`,
    switched_off: (who) => `switched off by ${who}`,
    auto: (who) => `back in auto: ${who}`,
  },
  uk: {
    cleared: (who) => `знято: ${who}`,
    repeat: (who) => `знято: ${who}, повтор`,
    all_rejected: (who) => `знято: ${who}, усе в брак`,
    some_rejected: (who) => `знято: ${who}, частковий брак`,
    rejects: (who, count) => `знято: ${who}, у браку: ${count}`,
    spool: (who) => `котушку замінено: ${who}`,
    spool_kept: (who) => `котушка та сама: ${who}`,
    switched_off: (who) => `вимкнено: ${who}`,
    auto: (who) => `знову в «Авто»: ${who}`,
  },
};

/** "cleared by Ann": who did what, as a note after a line of a sent message. */
export function doneNote(language: Language, what: DoneWhat, who: string, count = 0): string {
  return DONE[language][what](who, count);
}

export function stateLabel(language: Language, state: string): string {
  return STATES[language][state] ?? state;
}

/** "cooling 2 (the first ready at 23:55)": plates that wait for cooling to end (spec 4.1.8). */
const COOLING: Record<Language, (count: number, at: string) => string> = {
  en: (count, at) => `cooling ${count} (${count === 1 ? '' : 'the first '}ready at ${at})`,
  uk: (count, at) =>
    new Intl.PluralRules('uk').select(count) === 'one'
      ? `остигає ${count} (${count === 1 ? '' : 'перший '}можна зняти о ${at})`
      : `остигають ${count} (перший можна зняти о ${at})`,
};

const STATE_ORDER = [
  'printing',
  'heating',
  'stray_heat',
  'waiting_to_start',
  'paused',
  'awaiting_clear',
  'idle',
  'error',
  'offline',
];

/** What `statusText` needs of a printer from `GET /api/printers`. */
export interface PrinterStatus {
  state: string;
  needsCheck: unknown;
  coolingUntil: string | null;
  /** Heat with no job and no run of the manager's behind it, counted apart from `heating`. */
  strayHeat?: boolean;
  /** A free printer whose start is reserved or under way (`waitingToStart`), apart from `idle`. */
  waitsToStart?: boolean;
}

/**
 * The answer to /status: printers counted by state, plates still cooling counted apart from those
 * waiting to be cleared with the earliest end of cooling in `timeZone`, then the printers that need
 * a check. `now` is an ISO time.
 */
export function statusText(
  language: Language,
  timeZone: string,
  printers: readonly PrinterStatus[],
  now: string,
  schedulerMode: string | null = null,
): string {
  const nowMs = Date.parse(now);
  const cooling = printers
    .filter((printer) => printer.state === 'awaiting_clear')
    .map((printer) => printer.coolingUntil)
    .filter((until): until is string => until !== null && Date.parse(until) > nowMs)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  const counts = new Map<string, number>();
  for (const printer of printers) {
    const state =
      printer.state === 'heating' && printer.strayHeat === true
        ? 'stray_heat'
        : printer.state === 'idle' && printer.waitsToStart === true
          ? 'waiting_to_start'
          : printer.state;
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  const waiting = (counts.get('awaiting_clear') ?? 0) - cooling.length;
  if (waiting > 0) counts.set('awaiting_clear', waiting);
  else counts.delete('awaiting_clear');
  const parts: string[] = [];
  for (const state of STATE_ORDER) {
    const count = counts.get(state);
    if (count !== undefined) parts.push(`${stateLabel(language, state)} ${count}`);
    if (state === 'awaiting_clear' && cooling[0] !== undefined) {
      parts.push(COOLING[language](cooling.length, endTime(language, timeZone, cooling[0], now)));
    }
  }
  const needsCheck = printers.filter((printer) => printer.needsCheck !== null).length;
  if (needsCheck > 0) parts.push(TEXT[language].needsCheck(needsCheck));
  const mode = schedulerMode === null ? undefined : SCHEDULER_MODE[language][schedulerMode];
  const status = TEXT[language].status(parts);
  return mode === undefined ? status : `${mode}\n${status}`;
}

/** The first line of /status: the scheduler's mode, none while it is off (scheduler switch spec 8.1). */
const SCHEDULER_MODE: Record<Language, Record<string, string>> = {
  en: { on: 'Scheduler: Auto', shadow: 'Scheduler: Shadow' },
  uk: { on: 'Планувальник: Авто', shadow: 'Планувальник: Тіньовий' },
};

/**
 * A switch of the scheduler (scheduler switch spec 7.3) by the mode after it. The Ukrainian names the
 * person in brackets, so it needs no grammatical gender.
 */
const MODE_SWITCHED: Record<Language, Record<string, (by: string) => string>> = {
  en: {
    shadow: (by) =>
      `${by} switched the scheduler to Shadow: the farm suggests plates and starts none.`,
    on: (by) => `${by} switched the scheduler to Auto: the farm starts prints by itself.`,
    off: (by) => `${by} switched the scheduler off.`,
  },
  uk: {
    shadow: (by) =>
      `Планувальник перемкнуто в «Тіньовий» (${by}): ферма підказує плити, але сама не стартує.`,
    on: (by) => `Планувальник перемкнуто в «Авто» (${by}): ферма сама стартує друк.`,
    off: (by) => `Планувальник вимкнено (${by}).`,
  },
};

const NOTIFICATIONS: Record<Language, Record<string, (printer: string) => string>> = {
  en: {
    print_finished: (printer) => `${printer}: print finished`,
    print_failed: (printer) => `${printer}: print failed`,
    print_cancelled: (printer) => `${printer}: print cancelled`,
    print_paused: (printer) => `${printer}: print paused`,
    filament_change_needed: (printer) => `${printer}: load the next filament`,
    needs_check: (printer) => `${printer}: needs a check`,
    printer_offline: (printer) => `${printer}: went offline`,
    printer_online: (printer) => `${printer}: back online`,
    run_needs_details: (printer) => `${printer}: say how many parts were rejected`,
    repeat_not_started: (printer) => `${printer}: the repeat did not start`,
    print_start_failed: (printer) => `${printer}: the print did not start`,
    spool_replaced_question: (printer) =>
      `${printer}: the print went on after a runout. Spool replaced?`,
    manual_left: (printer) => `${printer} is still in manual. Return it to auto?`,
  },
  uk: {
    print_finished: (printer) => `${printer}: друк завершено`,
    print_failed: (printer) => `${printer}: друк не вдався`,
    print_cancelled: (printer) => `${printer}: друк скасовано`,
    print_paused: (printer) => `${printer}: друк на паузі`,
    filament_change_needed: (printer) => `${printer}: вставте наступний філамент`,
    needs_check: (printer) => `${printer}: потрібна перевірка`,
    printer_offline: (printer) => `${printer}: зник зі зв'язку`,
    printer_online: (printer) => `${printer}: знову на зв'язку`,
    run_needs_details: (printer) => `${printer}: вкажіть, скільки деталей у браку`,
    repeat_not_started: (printer) => `${printer}: повтор друку не почався`,
    print_start_failed: (printer) => `${printer}: друк не почався`,
    spool_replaced_question: (printer) =>
      `${printer}: друк продовжився після закінчення філаменту. Котушку замінено?`,
    manual_left: (printer) => `${printer} досі в режимі «Вручну». Повернути в «Авто»?`,
  },
};

/**
 * Why a printer needs a check, after the line of `needs_check` (notifications design 7.1). The
 * checks that go to the log never reach a chat, so they have no words here.
 */
const CHECKS: Record<Language, Record<string, string>> = {
  en: {
    emergency_stop: ' after an emergency stop',
    klipper_error: ' after a Klipper error',
    print_failed: ' after a failed print',
    print_cancelled: ' after a cancelled print',
    reconnected: ' after a lost connection',
    preheat_timeout: ': the bed did not heat in time',
    homing_failed: ': homing failed before a print',
  },
  uk: {
    emergency_stop: ' після аварійної зупинки',
    klipper_error: ' після помилки Klipper',
    print_failed: ' після невдалого друку',
    print_cancelled: ' після скасованого друку',
    reconnected: ' після втрати зв’язку',
    preheat_timeout: ': стіл не нагрівся вчасно',
    homing_failed: ': не вдалося запаркувати осі перед друком',
  },
};

/** Klipper's own words for a stop, after a failure or a check (notifications plan R14). */
const KLIPPER_STOPPED: Record<Language, (words: string) => string> = {
  en: (words) => `Klipper stopped: ${words}`,
  uk: (words) => `Klipper зупинився: ${words}`,
};

/** What a `printer_warning` is about, by its condition (spec 4.13). */
/** Why a print paused, after the line of `print_paused`. */
const PAUSES: Record<Language, Record<string, string>> = {
  en: { runout: 'out of filament', jam: 'filament stuck' },
  uk: { runout: 'закінчився філамент', jam: 'філамент застряг' },
};

/** What to load at a filament change at a pause (M2b spec 6.1). */
const LOAD_FILAMENT: Record<Language, (printer: string, load: string) => string> = {
  en: (printer, load) => `${printer}: load ${load}`,
  uk: (printer, load) => `${printer}: вставте ${load}`,
};

const WARNINGS: Record<Language, Record<string, string>> = {
  en: {
    host_under_voltage: 'low voltage on the host board',
    host_under_voltage_since_boot: 'the host board had low voltage since it started',
    host_throttled: 'the host board is throttling',
    host_overheating: 'the host board is overheating',
    mcu_overheating: 'the MCU board is overheating',
    driver_overheating: 'a stepper driver is overheating',
    driver_overheated: 'a stepper driver overheated',
    driver_short_circuit: 'a stepper driver reports a short circuit',
    software_warning: 'the printer software warns about something',
    light_stuck_on: 'could not switch the light off',
    spoolman_mismatch: 'the printer uses another Spoolman than the farm',
    left_on: 'no print, but a heater or the motors are on',
    paused_hot_nozzle: 'paused for a long time, the nozzle is still hot',
  },
  uk: {
    host_under_voltage: 'низька напруга живлення плати хоста',
    host_under_voltage_since_boot: 'напруга живлення плати хоста просідала після запуску',
    host_throttled: 'плата хоста знижує частоту (тротлінг)',
    host_overheating: 'плата хоста перегрівається',
    mcu_overheating: 'плата MCU перегрівається',
    driver_overheating: 'драйвер крокового двигуна перегрівається',
    driver_overheated: 'драйвер крокового двигуна перегрівся',
    driver_short_circuit: 'драйвер крокового двигуна повідомляє про коротке замикання',
    software_warning: 'програма принтера про щось попереджає',
    light_stuck_on: 'не вдалося вимкнути світло',
    spoolman_mismatch: 'принтер використовує інший Spoolman, ніж ферма',
    left_on: 'немає друку, але ввімкнено нагрівач або мотори',
    paused_hot_nozzle: 'довго на паузі, сопло досі гаряче',
  },
};

/** A long pause with a hot nozzle, with the nozzle's temperature (notifications design 7.4). */
const HOT_NOZZLE: Record<Language, (printer: string, degrees: string) => string> = {
  en: (printer, degrees) => `${printer}: paused for a long time, nozzle still at ${degrees} °C`,
  uk: (printer, degrees) => `${printer}: довго на паузі, сопло досі ${degrees} °C`,
};

const OTHER_WARNING: Record<Language, string> = {
  en: 'a hardware warning',
  uk: 'попередження про обладнання',
};

/**
 * What a print block notification says when it names who changed the block (`by`) and its note
 * (`reason`); one from an older server names neither and keeps the plain text below.
 */
const BLOCK_NOTIFICATIONS: Record<
  Language,
  Record<string, (by: string, note: string) => string>
> = {
  en: {
    print_block_set: (by, note) =>
      `Print block set by ${by}: ${endSentence(note)} New prints will not start during it.`,
    print_block_changed: (by, note) => `Print block changed by ${by}: ${endSentence(note)}`,
    print_block_lifted: (by, note) =>
      `Print block lifted by ${by}: ${endSentence(note)} Prints may start again.`,
  },
  uk: {
    print_block_set: (by, note) =>
      `Блокування друку встановлено користувачем ${by}: ${endSentence(note)} Поки воно діє, нові друки не почнуться.`,
    print_block_changed: (by, note) =>
      `Блокування друку змінено користувачем ${by}: ${endSentence(note)}`,
    print_block_lifted: (by, note) =>
      `Блокування друку знято користувачем ${by}: ${endSentence(note)} Друки знову можуть починатися.`,
  },
};

/** Notifications about the farm rather than one printer, by kind and reason. */
const FARM_NOTIFICATIONS: Record<Language, Record<string, (reason: string | null) => string>> = {
  en: {
    catalog_rate_limited: (reason) =>
      reason === 'token'
        ? 'Printer database: GitHub limited the import, even with the farm’s GitHub token. Try again later.'
        : 'Printer database: GitHub limited the import. A GitHub token in Farm settings raises the limit.',
    print_block_set: () => 'A print block was set: new prints will not start during it.',
    print_block_changed: () => 'A print block was changed.',
    print_block_lifted: () => 'A print block was lifted: prints may start again.',
    deadline_at_risk: () => 'An order may miss its deadline.',
    // The bot words a hold with its note and end, and a file with its name; these stand in when
    // the server sends neither.
    clearing_hold_set: () => 'Clearing on hold. Leave finished prints on the beds.',
    clearing_hold_changed: () => 'Clearing hold changed.',
    clearing_hold_ended: () => 'Clearing hold is over. Plates can be cleared again.',
    upload_waiting: () => 'A file waits to be linked to a plate.',
    one_off_waiting: () => 'A one-off file waits to be printed.',
    plate_version_added: () => 'A plate got a new version.',
    distribution_failed: () => 'A plate version did not reach every printer.',
    scheduler_mode_changed: () => 'The scheduler was switched.',
  },
  uk: {
    catalog_rate_limited: (reason) =>
      reason === 'token'
        ? 'База принтерів: GitHub обмежив імпорт навіть із токеном GitHub ферми. Спробуйте пізніше.'
        : 'База принтерів: GitHub обмежив імпорт. Токен GitHub у налаштуваннях ферми піднімає обмеження.',
    print_block_set: () => 'Встановлено блокування друку: поки воно діє, нові друки не почнуться.',
    print_block_changed: () => 'Блокування друку змінено.',
    print_block_lifted: () => 'Блокування друку знято: друки знову можуть починатися.',
    deadline_at_risk: () => 'Замовлення може не встигнути до терміну.',
    clearing_hold_set: () => 'Діє заборона зняття. Готові друки залишайте на столах.',
    clearing_hold_changed: () => 'Заборону зняття змінено.',
    clearing_hold_ended: () => 'Заборона зняття закінчилася. Друк знову можна знімати.',
    upload_waiting: () => 'Файл чекає на прив’язку до плити.',
    one_off_waiting: () => 'Разовий файл чекає на друк.',
    plate_version_added: () => 'Плита отримала нову версію.',
    distribution_failed: () => 'Версія плити дійшла не до всіх принтерів.',
    scheduler_mode_changed: () => 'Планувальник перемкнуто.',
  },
};

/** The bed numbers of a warning, such as "bed deviation 0.67 mm, limit 0.5 (controlled measurement)". */
const BED: Record<Language, (deviation: string, limit: string, kind: BedNotice['kind']) => string> =
  {
    en: (deviation, limit, kind) =>
      `bed deviation ${deviation} mm, limit ${limit} (${kind === 'quick' ? 'quick mesh' : 'controlled measurement'})`,
    uk: (deviation, limit, kind) =>
      `відхилення столу ${deviation} мм, межа ${limit} (${kind === 'quick' ? 'швидка сітка' : 'контрольне вимірювання'})`,
  };

function bedText(language: Language, bed: BedNotice): string {
  const deviation = new Intl.NumberFormat(language, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(bed.deviationMm);
  const limit = new Intl.NumberFormat(language, { maximumFractionDigits: 3 }).format(bed.limitMm);
  return BED[language](deviation, limit, bed.kind);
}

/** Why an upload waits, as a list item. */
const UPLOAD_REASONS: Record<Language, Record<string, string>> = {
  en: {
    new_plate: 'a new plate',
    changed_objects: 'the objects changed',
    changed_slots: 'the filaments changed',
    unknown_slicer: 'a slicer the manager does not read',
  },
  uk: {
    new_plate: 'нова плита',
    changed_objects: 'змінилися об’єкти',
    changed_slots: 'змінилися філаменти',
    unknown_slicer: 'слайсер, який менеджер не читає',
  },
};

const UPLOADS = {
  en: {
    waiting: (file: string, why: string) =>
      why === ''
        ? `${file} waits to be linked to a plate`
        : `${file} waits to be linked to a plate: ${why}`,
    mismatch: (m: { slicedFor: string; sentThrough: string }) =>
      `sliced for ${m.slicedFor}, sent through ${m.sentThrough}`,
    added: (plate: string, version: number, slicer: string | null) =>
      `${plate}: version ${version}${slicer === null ? '' : ` from ${slicer}`}, maps copied`,
    failed: (plate: string, version: number, printers: string) =>
      `Version ${version} of ${plate} did not reach ${printers}.`,
    oneOff: (file: string) => `${file} waits to be printed once`,
  },
  uk: {
    waiting: (file: string, why: string) =>
      why === ''
        ? `${file} чекає на прив’язку до плити`
        : `${file} чекає на прив’язку до плити: ${why}`,
    mismatch: (m: { slicedFor: string; sentThrough: string }) =>
      `нарізано для ${m.slicedFor}, надіслано через ${m.sentThrough}`,
    added: (plate: string, version: number, slicer: string | null) =>
      `${plate}: версія ${version}${slicer === null ? '' : ` з ${slicer}`}, зіставлення скопійовано`,
    failed: (plate: string, version: number, printers: string) =>
      `Версія ${version} плити ${plate} не дійшла до ${printers}.`,
    oneOff: (file: string) => `${file} чекає на разовий друк`,
  },
};

function uploadLine(
  language: Language,
  kind: string,
  upload: UploadNotice,
  reason: string | null,
): string {
  const words = UPLOADS[language];
  if (kind === 'distribution_failed' && upload.versionNumber !== null) {
    return words.failed(upload.plateName ?? upload.fileName, upload.versionNumber, reason ?? '');
  }
  if (kind === 'plate_version_added' && upload.versionNumber !== null) {
    return words.added(upload.plateName ?? upload.fileName, upload.versionNumber, upload.slicer);
  }
  if (kind === 'one_off_waiting') return words.oneOff(upload.fileName);
  const why = upload.reasons.flatMap((reason) => {
    if (reason === 'profile_mismatch')
      return upload.mismatch === null ? [] : [words.mismatch(upload.mismatch)];
    const said = UPLOAD_REASONS[language][reason];
    return said === undefined ? [] : [said];
  });
  return words.waiting(upload.fileName, why.join(', '));
}

/** Why a repeat of the last print did not start, by the codes the server sends (M2c spec 6). */
const REPEAT_REASONS: Record<Language, Record<string, string>> = {
  en: {
    needs_check: 'the printer needs a check',
    not_cleared: 'the plate is not cleared',
    print_blocked: 'a print block is in force',
    power_busy: 'no power is free to heat the bed',
    other_profile: 'the plate is for another printer profile',
    bed_too_small: 'the plate does not fit the bed',
    too_many_tools: 'the plate needs more tools than the printer has',
    no_file: 'the plate version has no file',
    not_printable: 'the plate version cannot be printed',
    waiting_upload: 'the file waits to be linked to a plate',
    copy_mode: 'the file is sliced for copy or mirror mode',
    one_off_pause_change: 'the file needs filament changes at a pause, which need a plate',
    offline: 'the printer is offline',
    printing: 'the printer is printing',
    paused: 'the print is paused',
    heating: 'the printer is heating',
    out_of_service: 'the printer is out of service',
    start_in_progress: 'a start is under way',
    print_writes_off: 'this server may not write to the printer',
    not_linked: 'the loaded filament is not linked to the plate’s filament',
    colour_refused: 'the loaded filament does not suit an order',
    may_run_short: 'the spool may run short',
    spool_unknown: 'the filament on the printer is not known',
    several_tools:
      'the plate prints with several tools, so the spools are picked in the start dialog',
    no_version: 'the last print has no plate version to repeat',
    file_gone: 'the one-off file of the last print was deleted',
    start_failed: 'the start failed unexpectedly',
  },
  uk: {
    needs_check: 'принтеру потрібна перевірка',
    not_cleared: 'плиту ще не знято',
    print_blocked: 'діє блокування друку',
    power_busy: 'немає вільної потужності, щоб нагріти стіл',
    other_profile: 'плита призначена для іншого профілю принтера',
    bed_too_small: 'плита не вміщується на столі',
    too_many_tools: 'плиті потрібно більше інструментів, ніж має принтер',
    no_file: 'у версії плити немає файлу',
    not_printable: 'версію плити не можна надрукувати',
    waiting_upload: 'файл чекає на прив’язку до плити',
    copy_mode: 'файл нарізано для режиму копіювання або дзеркала',
    one_off_pause_change: 'файл потребує зміни філаменту на паузі, для цього потрібна плита',
    offline: 'принтер не на зв’язку',
    printing: 'принтер друкує',
    paused: 'друк на паузі',
    heating: 'принтер нагрівається',
    out_of_service: 'принтер не працює',
    start_in_progress: 'старт уже триває',
    print_writes_off: 'цей сервер не має права писати на принтер',
    not_linked: 'завантажений філамент не пов’язано з філаментом плити',
    colour_refused: 'завантажений філамент не підходить для замовлення',
    may_run_short: 'котушки може не вистачити',
    spool_unknown: 'невідомо, який філамент завантажено в принтер',
    several_tools:
      'плита друкується кількома інструментами, тому котушки обираються в діалозі запуску',
    no_version: 'в останнього друку немає версії плити, яку можна повторити',
    file_gone: 'разовий файл останнього друку видалено',
    start_failed: 'старт не вдався через несподівану помилку',
  },
};

/** The line of a repeat that did not start; a code from a newer server is left out. */
function repeatLine(language: Language, printer: string, reason: string | null): string {
  const plain = NOTIFICATIONS[language].repeat_not_started?.(printer) ?? printer;
  const why = (reason ?? '')
    .split(',')
    .flatMap((code) => REPEAT_REASONS[language][code] ?? [])
    .join(', ');
  return why === '' ? plain : `${plain}: ${why}`;
}

/** The line of a print that did not start; a reason that is no known code, such as a printer's error, is left out. */
function startFailedLine(language: Language, printer: string, reason: string | null): string {
  const plain = NOTIFICATIONS[language].print_start_failed?.(printer) ?? printer;
  const why = reason === null ? undefined : REPEAT_REASONS[language][reason];
  return why === undefined ? plain : `${plain}: ${why}`;
}

/**
 * The page of the web app a notification sends a person to, under its line: the printer of a repeat
 * that did not start, and **Print once** of a one-off file left to the farm (plain printing 4.5).
 * Null for every other notification and without the web app's address.
 */
export function notificationLink(
  webUrl: string | undefined,
  event: { kind: string; printerId: string | null; upload?: UploadNotice | null },
): string | null {
  if (webUrl === undefined) return null;
  if (event.kind === 'repeat_not_started' && event.printerId !== null) {
    return `${webUrl}/printers/${event.printerId}`;
  }
  const uploadId = event.upload?.uploadId ?? null;
  if (event.kind === 'one_off_waiting' && uploadId !== null) {
    return `${webUrl}/plates?printOnce=${uploadId}`;
  }
  return null;
}

export function notificationLine(
  language: Language,
  kind: string,
  printer: string,
  reason: string | null = null,
  bed: BedNotice | null = null,
  upload: UploadNotice | null = null,
  by: string | null = null,
  detail: string | null = null,
): string {
  if (upload !== null) return uploadLine(language, kind, upload, reason);
  const stopped = detail === null || detail === '' ? null : KLIPPER_STOPPED[language](detail);
  if (kind === 'needs_check') {
    const base = NOTIFICATIONS[language].needs_check?.(printer) ?? printer;
    if (stopped !== null) return `${base}, ${stopped}`;
    return `${base}${reason === null ? '' : (CHECKS[language][reason] ?? '')}`;
  }
  if ((kind === 'print_failed' || kind === 'print_cancelled') && stopped !== null) {
    return `${NOTIFICATIONS[language][kind]?.(printer) ?? printer}, ${stopped}`;
  }
  if (kind === 'scheduler_mode_changed') {
    const line = reason === null ? undefined : MODE_SWITCHED[language][reason];
    if (line !== undefined) return line(by ?? '');
  }
  const block = BLOCK_NOTIFICATIONS[language][kind];
  if (block !== undefined && by !== null && reason !== null) return block(by, reason);
  if (kind === 'printer_warning') {
    if (bed !== null) return `${printer}: ${bedText(language, bed)}`;
    if (reason === 'paused_hot_nozzle' && detail !== null && detail !== '') {
      return HOT_NOZZLE[language](printer, detail);
    }
    const what =
      (reason === null ? undefined : WARNINGS[language][reason]) ?? OTHER_WARNING[language];
    return `${printer}: ${what}`;
  }
  if (kind === 'repeat_not_started') return repeatLine(language, printer, reason);
  if (kind === 'print_start_failed') return startFailedLine(language, printer, reason);
  const farm = FARM_NOTIFICATIONS[language][kind];
  if (farm !== undefined) return farm(reason);
  if (kind === 'filament_change_needed' && reason !== null) {
    return LOAD_FILAMENT[language](printer, reason);
  }
  const pause = kind === 'print_paused' && reason !== null ? PAUSES[language][reason] : undefined;
  if (pause !== undefined) return `${NOTIFICATIONS[language].print_paused?.(printer)}, ${pause}`;
  return NOTIFICATIONS[language][kind]?.(printer) ?? `${printer}: ${kind}`;
}

/** A clearing hold notification as the event stream carries it. */
export interface HoldMessage {
  kind: string;
  hold: { by: string | null; note: string; endsAt: string | null };
  /** When it was raised; an end time on the same day is written as the time alone. */
  createdAt: string;
}

const LOCALES: Record<Language, string> = { en: 'en-GB', uk: 'uk' };

/** Printers by name for a visit: the first few, then "and 2 more". */
export interface VisitNames {
  names: string[];
  /** How many more printers there are than `names` lists. */
  more: number;
}

/** What a visit message says, apart from the language. */
export interface VisitParts {
  /** The time the visit begins, already written in the chat's time zone; null when it is due now. */
  time: string | null;
  /** The location's name when the farm has several, else null. */
  location: string | null;
  clear: VisitNames;
  spool: VisitNames;
  /** The printers paused for a reason the farm does not know as a runout: someone looks at them. */
  look: VisitNames;
}

const VISIT = {
  en: {
    head: (time: string | null, location: string | null) =>
      `Visit ${time === null ? 'now' : `at ${time}`}${location === null ? '' : ` at ${location}`}`,
    list: ({ names, more }: VisitNames) =>
      `${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}`,
    clear: (list: string, count: number) => `${list} (${printers('en', count)})`,
    spool: (list: string) => `change the spool on ${list}`,
    look: (list: string, count: number) => `see why ${list} ${count === 1 ? 'is' : 'are'} paused`,
  },
  uk: {
    head: (time: string | null, location: string | null) =>
      `Обхід ${time === null ? 'зараз' : `о ${time}`}${location === null ? '' : ` на локації ${location}`}`,
    list: ({ names, more }: VisitNames) => `${names.join(', ')}${more > 0 ? ` і ще ${more}` : ''}`,
    clear: (list: string, count: number) => `${list} (${printers('uk', count)})`,
    spool: (list: string, count: number) =>
      `${count === 1 ? 'змініть котушку' : 'змініть котушки'} на ${list}`,
    look: (list: string) => `подивіться, чому на паузі ${list}`,
  },
} as const;

/**
 * The announcement of one visit (spec 4.3.12): when and where, the printers to clear in walk order
 * with their count, the printers that need a spool change, named apart, and the paused printers
 * someone should look at, named apart too.
 */
export function visitText(language: Language, parts: VisitParts): string {
  const texts = VISIT[language];
  const clearCount = parts.clear.names.length + parts.clear.more;
  const spoolCount = parts.spool.names.length + parts.spool.more;
  const lookCount = parts.look.names.length + parts.look.more;
  const what = [
    ...(clearCount === 0 ? [] : [texts.clear(texts.list(parts.clear), clearCount)]),
    ...(spoolCount === 0 ? [] : [texts.spool(texts.list(parts.spool), spoolCount)]),
    ...(lookCount === 0 ? [] : [texts.look(texts.list(parts.look), lookCount)]),
  ];
  return `${texts.head(parts.time, parts.location)}${what.length === 0 ? '' : `: ${what.join(', ')}`}`;
}

const NO_VISIT = {
  en: {
    head: (location: string | null) =>
      `No visit planned${location === null ? '' : ` at ${location}`} yet: nobody is on shift.`,
    list: ({ names, more }: VisitNames) =>
      `${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}`,
    wait: (list: string) => `${list} will wait.`,
  },
  uk: {
    head: (location: string | null) =>
      `Наступного обходу${location === null ? '' : ` на локації ${location}`} поки нема: ніхто не на зміні.`,
    list: ({ names, more }: VisitNames) => `${names.join(', ')}${more > 0 ? ` і ще ${more}` : ''}`,
    wait: (list: string, count: number) => `${list} ${count === 1 ? 'чекатиме' : 'чекатимуть'}.`,
  },
} as const;

/**
 * The message about the next visit when none is planned (spec 4.8.10), naming the printers that
 * print or wait.
 */
export function noVisitText(language: Language, location: string | null, waiting: VisitNames) {
  const texts = NO_VISIT[language];
  const count = waiting.names.length + waiting.more;
  return `${texts.head(location)} ${texts.wait(texts.list(waiting), count)}`;
}

const VISIT_OFF = {
  en: 'Visit called off: clearing is on hold. Leave finished prints on the beds.',
  uk: 'Обхід скасовано: діє заборона зняття. Готові друки залишайте на столах.',
} as const;

/** What an announced visit says once a clearing hold calls it off (spec 4.2.15). */
export function visitOffText(language: Language): string {
  return VISIT_OFF[language];
}

/** "17:00" on the day of `reference`, "27 Oct, 09:00" on another day, in `timeZone`. */
export function endTime(
  language: Language,
  timeZone: string,
  at: string,
  reference: string,
): string {
  const day = (iso: string) =>
    new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(Date.parse(iso));
  const sameDay = day(at) === day(reference);
  return new Intl.DateTimeFormat(LOCALES[language], {
    timeZone,
    ...(sameDay ? {} : { day: 'numeric', month: 'short' }),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(Date.parse(at));
}

const HOLD = {
  en: {
    until: (time: string | null) => (time === null ? 'until further notice' : `until ${time}`),
    set: (until: string, note: string, by: string) =>
      `Clearing on hold ${until}: ${endSentence(note)} Set by ${by}. Leave finished prints on the beds.`,
    changed: (until: string, note: string, by: string) =>
      `Clearing hold changed: ${until}, ${endSentence(note)} Changed by ${by}.`,
    endedBy: (by: string) => `Clearing hold ended by ${by}. Plates can be cleared again.`,
    over: 'Clearing hold is over. Plates can be cleared again.',
  },
  uk: {
    until: (time: string | null) => (time === null ? 'до скасування' : `до ${time}`),
    set: (until: string, note: string, by: string) =>
      `Заборона зняття ${until}: ${endSentence(note)} Встановлено користувачем ${by}. Готові друки залишайте на столах.`,
    changed: (until: string, note: string, by: string) =>
      `Заборону зняття змінено: ${until}, ${endSentence(note)} Змінено користувачем ${by}.`,
    endedBy: (by: string) =>
      `Заборону зняття скасовано користувачем ${by}. Друк знову можна знімати.`,
    over: 'Заборона зняття закінчилася. Друк знову можна знімати.',
  },
} as const;

/** Why a notification closed, as a mark on its line in a sent message (notification cleanup spec 1.4). */
const CLOSED: Record<Language, Record<string, string>> = {
  en: {
    plate_cleared: 'plate cleared',
    print_started: 'a new print started',
    checked: 'checked',
    online: 'back online',
    warning_cleared: 'warning cleared',
    hold_ended: 'hold ended',
    block_ended: 'print block ended',
    resumed: 'print resumed',
    print_ended: 'print ended',
    printer_removed: 'printer removed',
    printer_archived: 'printer archived',
    details_entered: 'numbers entered',
    upload_decided: 'file linked or discarded',
    version_seen: 'version looked at',
    retried: 'sent again',
    spool_replaced: 'spool replaced',
    spool_kept: 'same spool',
    mode_changed: 'mode changed',
    mode_switched: 'switched again',
  },
  uk: {
    plate_cleared: 'друк знято',
    print_started: 'почався новий друк',
    checked: 'перевірено',
    online: "знову на зв'язку",
    warning_cleared: 'попередження зникло',
    hold_ended: 'заборона зняття закінчилася',
    block_ended: 'блокування друку закінчилося',
    resumed: 'друк продовжено',
    print_ended: 'друк закінчився',
    printer_removed: 'принтер вилучено',
    printer_archived: 'принтер в архіві',
    details_entered: 'числа внесено',
    upload_decided: 'файл прив’язано або відкинуто',
    version_seen: 'версію переглянуто',
    retried: 'надіслано ще раз',
    spool_replaced: 'котушку замінено',
    spool_kept: 'котушка та сама',
    mode_changed: 'режим змінено',
    mode_switched: 'перемкнуто знову',
  },
};

/** The mark a closed line gets, such as "✓ plate cleared"; a reason from a newer server is a bare tick. */
/**
 * The mark of a closed line: "✓" and why, and the time it closed when `at` is given, as a Now
 * message says it ("✓ print resumed at 21:07").
 */
export function closedSuffix(language: Language, reason: string, at: string | null = null): string {
  const why = CLOSED[language][reason];
  const mark = why === undefined ? '✓' : `✓ ${why}`;
  return at === null ? mark : `${mark} ${AT[language]} ${at}`;
}

const AT: Record<Language, string> = { en: 'at', uk: 'о' };

/** Whether a notification kind announces a clearing hold (spec 4.2.15). */
export function isHoldKind(kind: string): boolean {
  return kind.startsWith('clearing_hold_');
}

/** A switch of the scheduler goes out at once, like a hold, outside the grouping window (spec 7.4). */
export function isModeKind(kind: string): boolean {
  return kind === 'scheduler_mode_changed';
}

/** The announcement of a set, changed or ended clearing hold, with the end time in `timeZone`. */
export function holdText(language: Language, timeZone: string, message: HoldMessage): string {
  const texts = HOLD[language];
  const { by, note, endsAt } = message.hold;
  const until = texts.until(
    endsAt === null ? null : endTime(language, timeZone, endsAt, message.createdAt),
  );
  if (message.kind === 'clearing_hold_ended') {
    return by === null ? texts.over : texts.endedBy(by);
  }
  if (message.kind === 'clearing_hold_changed') return texts.changed(until, note, by ?? '');
  return texts.set(until, note, by ?? '');
}
