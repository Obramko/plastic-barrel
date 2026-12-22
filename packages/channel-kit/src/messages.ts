import { endSentence, otherHeat } from '@plastic-barrel/core';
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
    measuring_bed: 'measuring the bed',
    stray_heat: 'heating with no print',
    waiting_to_start: 'waiting to start',
    paused: 'paused',
    awaiting_clear: 'waiting to be cleared',
    idle: 'idle',
    error: 'error',
    offline: 'offline',
    out_of_service: 'out of service',
  },
  uk: {
    printing: 'друкують',
    heating: 'гріються',
    measuring_bed: 'вимірюють стіл',
    stray_heat: 'гріються без друку',
    waiting_to_start: 'чекають старту',
    paused: 'на паузі',
    awaiting_clear: 'чекають зняття',
    idle: 'вільні',
    error: 'помилка',
    offline: 'офлайн',
    out_of_service: 'не працюють',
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
export function printerCount(language: Language, count: number): string {
  return `${count} ${PRINTERS[language][new Intl.PluralRules(language).select(count)]}`;
}

/** The presence commands of a private chat (scheduler spec 4.2). */
export type PresenceCommand = 'leaving' | 'break' | 'staying' | 'skip' | 'coming' | 'dropby';

/** What each presence command takes, as the answer to a command that was not understood. */
const USAGE: Record<Language, Record<PresenceCommand, string>> = {
  en: {
    leaving: 'Say when you leave: /leaving or /leaving 18:00.',
    break: 'Say when your break ends: /break 14:00.',
    staying: 'Say how long you stay: /staying 23:00.',
    skip: 'Say which part of a day you skip: /skip tomorrow, /skip tomorrow morning or /skip tomorrow afternoon.',
    coming: 'Say when you come: /coming tomorrow 10:00-20:00.',
    dropby: 'Say when you drop by: /dropby 20:00, /dropby 20:00-20:45 or /dropby 20:00 22:00.',
  },
  uk: {
    leaving: 'Скажіть, коли ви йдете: /leaving або /leaving 18:00.',
    break: 'Скажіть, до котрої у вас перерва: /break 14:00.',
    staying: 'Скажіть, до котрої ви залишаєтеся: /staying 23:00.',
    skip: 'Скажіть, яку частину дня вас не буде: /skip tomorrow, /skip tomorrow morning або /skip tomorrow afternoon.',
    coming: 'Скажіть, коли ви прийдете: /coming tomorrow 10:00-20:00.',
    dropby:
      'Скажіть, коли ви заглянете: /dropby 20:00, /dropby 20:00-20:45 або /dropby 20:00 22:00.',
  },
};

const TEXT = {
  en: {
    help: 'I send notifications from your Plastic Barrel farm. Create a Telegram link code in Plastic Barrel and send it here: /link CODE',
    linked: (username: string) => `Linked to ${username}. Notifications will arrive in this chat.`,
    badCode: 'That code is unknown, used or expired. Create a new one in Plastic Barrel.',
    helpLinked: (commands: string[]) =>
      [
        'I send notifications from your Plastic Barrel farm to this chat. Commands:',
        ...commands,
      ].join('\n'),
    unlinked: 'Unlinked. This chat gets no more notifications.',
    noPrinters: 'Your account cannot see printers.',
    apiDown: 'Plastic Barrel did not answer. Try again later.',
    status: (parts: string[]) => `Printers: ${parts.length === 0 ? 'none' : parts.join(', ')}`,
    needsCheck: (count: number) => `${count} need a check`,
    group: (count: number) => `${count} notifications:`,
    more: (count: number) => `…and ${count} more`,
    goingButton: 'I’m going',
    notGoingButton: 'Not going',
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
    stepperPart: (part: string) => `${part}: how many rejected?`,
    typeCount: (part: string, min: number, max: number) =>
      `How many ${part} were rejected? Type a number from ${min} to ${max}.`,
    typeCountFor: (who: string, part: string, min: number, max: number) =>
      `${who}, how many ${part} were rejected? Type a number from ${min} to ${max}.`,
    countOutOfRange: (min: number, max: number) => `Type a number from ${min} to ${max}.`,
    countExpired: 'This count has expired. Press Rejects… again.',
    aPart: 'A part',
    tooManyParts:
      'Too many parts to count here. Enter the numbers in the app, or answer All rejected or Some rejected.',
    rejectsAnswer: (count: number) => `Cleared, ${count} rejected.`,
    detailsAnswer: (count: number) => `Saved, ${count} rejected.`,
    detailsGiven: 'The number of rejects is already entered.',
    tooManyPartsDetails: 'Too many parts to count here. Enter the numbers in the app.',
    clearedButton: 'Cleared',
    clearedRepeatButton: 'Cleared, repeat',
    rejectsButton: 'Rejects…',
    allRejectedButton: 'All rejected',
    someRejectedButton: 'Some rejected',
    repairButton: 'Repair, all rejected',
    repairDoneButton: 'Done',
    repairBackButton: 'Back',
    repairReason: {
      clogged_nozzle: 'Clogged nozzle',
      adhesion: 'Adhesion problem',
      extruder: 'Extruder problem',
      mechanical: 'Mechanical problem',
      heating: 'Heating',
      sensor_or_probe: 'Sensor or probe',
      other: 'Other',
    },
    repairNoteAsk: (printer: string) => `Write what happened to ${printer} in your next message.`,
    repairNoteTaken: 'Noted. Press Done to send the printer to repair.',
    repairReasonsLabel: 'What happened · optional',
    repairNoteLabel: 'Other: what happened',
    repairAnswer: (printer: string, why: string) =>
      why === ''
        ? `Cleared, all parts rejected. ${printer} is in repair.`
        : `Cleared, all parts rejected. ${printer} is in repair: ${why}.`,
    spoolReplacedButton: 'Spool replaced',
    switchOffButton: 'Switch off',
    backToAutoButton: 'Back to auto',
    explainButton: 'Explain',
    stopGone: 'This stop is no longer in the log.',
    whatToCheck: 'What to check:',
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
    notLinked: 'This chat is no longer linked. Link it again in Plastic Barrel.',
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
    presenceNoted: (what: string, location: string | null, yours: string | null) =>
      `Noted: ${what}${location === null ? '' : ` (${location})`}.${yours === null ? '' : ` That is ${yours} for you.`}`,
    askLocation: 'Which location?',
    askLeaving: 'When do you leave?',
    askStaying: 'Until when do you stay?',
    askBreak: 'Until when is your break?',
    askSkip: 'When are you not coming?',
    askComingDay: 'Which day do you come?',
    askDropbyDay: 'Which day do you drop by?',
    askTime: 'At what time?',
    optionNow: 'Now',
    optionIn30: 'In 30 minutes',
    optionIn60: 'In an hour',
    optionFor30: 'For 30 minutes',
    optionFor60: 'For an hour',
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
      command === 'dropby'
        ? 'Write the time, for example 20:00 or 18:00-21:00.'
        : command === 'coming'
          ? 'Write the time, for example 18:00-21:00.'
          : command === 'staying'
            ? 'Write until when you stay, for example 23:00.'
            : command === 'break'
              ? 'Write when your break ends, for example 14:00.'
              : 'Write when you leave, for example 18:00.',
    questionExpired: 'This question has expired. Send the command again.',
    linkPrompt: 'Send the link code from Plastic Barrel.',
    confirmNone: 'No start waits for a confirmation.',
    confirmHeader: 'Starts that wait for a confirmation:',
    confirmLine: (printer: string, plate: string, heat: string) =>
      `${printer}: ${plate}, heat-up ${heat}`,
    confirmBlock: 'after a print block',
    confirmPauseChange: 'the plate changes filament at a pause, someone has to be there',
    confirmUnmapped: (profiles: string[], spool: string) =>
      `the filament profile ${profiles.map((name) => `“${name}”`).join(', ')} is linked to no filament yet; the printer holds ${spool}`,
    confirmNoSpool: 'no known spool',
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
    help: 'Я надсилаю сповіщення з вашої ферми Plastic Barrel. Створіть у Plastic Barrel код для Telegram і надішліть його сюди: /link КОД',
    linked: (username: string) => `Прив’язано до ${username}. Сповіщення приходитимуть у цей чат.`,
    badCode: 'Код невідомий, уже використаний або прострочений. Створіть новий у Plastic Barrel.',
    helpLinked: (commands: string[]) =>
      ['Я надсилаю сюди сповіщення з вашої ферми Plastic Barrel. Команди:', ...commands].join('\n'),
    unlinked: 'Відв’язано. Сповіщення сюди більше не приходитимуть.',
    noPrinters: 'Вашому акаунту не можна дивитися принтери.',
    apiDown: 'Plastic Barrel не відповідає. Спробуйте пізніше.',
    status: (parts: string[]) => `Принтери: ${parts.length === 0 ? 'жодного' : parts.join(', ')}`,
    needsCheck: (count: number) => `потребують перевірки: ${count}`,
    group: (count: number) => `Сповіщень: ${count}`,
    more: (count: number) => `…і ще ${count}`,
    goingButton: 'Я йду',
    notGoingButton: 'Не йду',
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
    stepperPart: (part: string) => `${part}: скільки в браку?`,
    typeCount: (part: string, min: number, max: number) =>
      `Скільки «${part}» у браку? Напишіть число від ${min} до ${max}.`,
    typeCountFor: (who: string, part: string, min: number, max: number) =>
      `${who}, скільки «${part}» у браку? Напишіть число від ${min} до ${max}.`,
    countOutOfRange: (min: number, max: number) => `Напишіть число від ${min} до ${max}.`,
    countExpired: 'Цей підрахунок застарів. Натисніть «Брак…» ще раз.',
    aPart: 'Деталь',
    tooManyParts:
      'Забагато деталей, щоб рахувати тут. Введіть кількість у застосунку або відповідайте «Усе в брак» чи «Частковий брак».',
    rejectsAnswer: (count: number) => `Знято, у браку: ${count}.`,
    detailsAnswer: (count: number) => `Збережено, у браку: ${count}.`,
    detailsGiven: 'Кількість браку вже вказано.',
    tooManyPartsDetails: 'Забагато деталей, щоб рахувати тут. Введіть кількість у застосунку.',
    clearedButton: 'Знято',
    clearedRepeatButton: 'Знято, повторити',
    rejectsButton: 'Брак…',
    allRejectedButton: 'Усе в брак',
    someRejectedButton: 'Частковий брак',
    repairButton: 'Ремонт, усе в брак',
    repairDoneButton: 'Готово',
    repairBackButton: 'Назад',
    repairReason: {
      clogged_nozzle: 'Забилось сопло',
      adhesion: 'Проблема адгезії',
      extruder: 'Проблема екструдера',
      mechanical: 'Механічна проблема',
      heating: 'Нагрів',
      sensor_or_probe: 'Датчик або щуп',
      other: 'Інше',
    },
    repairNoteAsk: (printer: string) =>
      `Напишіть наступним повідомленням, що сталося з ${printer}.`,
    repairNoteTaken: 'Записано. Натисніть «Готово», щоб відправити принтер на ремонт.',
    repairReasonsLabel: 'Що сталося · необов’язково',
    repairNoteLabel: 'Інше: що сталося',
    repairAnswer: (printer: string, why: string) =>
      why === ''
        ? `Знято, усі деталі в браку. ${printer} на ремонті.`
        : `Знято, усі деталі в браку. ${printer} на ремонті: ${why}.`,
    spoolReplacedButton: 'Котушку замінено',
    switchOffButton: 'Вимкнути',
    backToAutoButton: 'Повернути в авто',
    explainButton: 'Пояснити',
    stopGone: 'Цієї зупинки вже немає в журналі.',
    whatToCheck: 'Що перевірити:',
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
      'Спершу прив’яжіть до цього бота свій особистий чат, потім натисніть кнопку ще раз.',
    notLinked: 'Цей чат більше не прив’язано. Прив’яжіть його знову в Plastic Barrel.',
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
    presenceNoted: (what: string, location: string | null, yours: string | null) =>
      `Прийнято: ${what}${location === null ? '' : ` (${location})`}.${yours === null ? '' : ` Для вас це ${yours}.`}`,
    askLocation: 'Яка локація?',
    askLeaving: 'Коли ви йдете?',
    askStaying: 'До котрої ви лишаєтеся?',
    askBreak: 'До котрої у вас перерва?',
    askSkip: 'Коли вас не буде?',
    askComingDay: 'Коли ви прийдете?',
    askDropbyDay: 'Коли ви заглянете?',
    askTime: 'О котрій?',
    optionNow: 'Зараз',
    optionIn30: 'Через 30 хв',
    optionIn60: 'Через годину',
    optionFor30: 'На 30 хв',
    optionFor60: 'На годину',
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
      command === 'dropby'
        ? 'Напишіть час, наприклад 20:00 або 18:00-21:00.'
        : command === 'coming'
          ? 'Напишіть час, наприклад 18:00-21:00.'
          : command === 'staying'
            ? 'Напишіть, до котрої ви лишаєтеся, наприклад 23:00.'
            : command === 'break'
              ? 'Напишіть, до котрої у вас перерва, наприклад 14:00.'
              : 'Напишіть, о котрій ви йдете, наприклад 18:00.',
    questionExpired: 'Це питання вже застаріло. Надішліть команду ще раз.',
    linkPrompt: 'Надішліть код прив’язки з Plastic Barrel.',
    confirmNone: 'Жоден старт не чекає підтвердження.',
    confirmHeader: 'Чекають підтвердження старту:',
    confirmLine: (printer: string, plate: string, heat: string) =>
      `${printer}: ${plate}, нагрів ${heat}`,
    confirmBlock: 'після блокування друку',
    confirmPauseChange: 'плита міняє філамент на паузі, хтось має бути поруч',
    confirmUnmapped: (profiles: string[], spool: string) =>
      `профіль філаменту ${profiles.map((name) => `«${name}»`).join(', ')} ще не пов’язаний із жодним філаментом; на принтері ${spool}`,
    confirmNoSpool: 'невідома котушка',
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
    atFarm: (location: string | null) =>
      `Are you at ${location === null ? 'the farm' : location}? Until when?`,
    leavingButton: 'Leaving now',
    notedLeaving: 'Noted: you are leaving.',
    otherButton: 'Other time',
    unknownButton: 'Don’t know yet',
    stopButton: 'Don’t ask today',
    typeTime: 'Send the time, such as 20:15.',
    notATime: 'That is not a time. Send it as 20:15.',
    noted: (until: string) => `Until ${until}, noted.`,
    notedUnknown: 'Noted. I will ask again later.',
    notedStop: 'Noted. No more questions today.',
    closed: 'This question is closed.',
  },
  uk: {
    question: (location: string | null) =>
      `До котрої ви сьогодні залишаєтеся${location === null ? '' : ` (${location})`}?`,
    atFarm: (location: string | null) =>
      `Ви на фермі${location === null ? '' : ` (${location})`}? До котрої?`,
    leavingButton: 'Йду з ферми',
    notedLeaving: 'Записано: ви йдете.',
    otherButton: 'Інший час',
    unknownButton: 'Ще не знаю',
    stopButton: 'Не питати сьогодні',
    typeTime: 'Надішліть час, наприклад 20:15.',
    notATime: 'Це не час. Надішліть його як 20:15.',
    noted: (until: string) => `До ${until}, записано.`,
    notedUnknown: 'Записано. Спитаю пізніше.',
    notedStop: 'Записано. Сьогодні більше не питатиму.',
    closed: 'Це питання вже закрите.',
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
      'Or create a link code on your account page in Plastic Barrel and send it here: /link CODE',
    noButton:
      'The farm’s public address is not set, so I have no button to connect you. Create a link code on your account page in Plastic Barrel and send it here: /link CODE',
    more: (count: number) => `${count} more`,
    linked: (printers: string[]) =>
      printers.length === 0
        ? 'Done. Notifications will come here.'
        : `Done. Notifications for ${namedPrinters('en', printers)} will come here.`,
    help: 'I send notifications from your Plastic Barrel farm to this chat. Type / to see my commands. To stop the notifications, send /unlink.',
    connectSpace: 'Connect this space to the farm.',
    connectSpaceButton: 'Connect',
    connectPresser: 'Connect your Google Chat to the farm, so the buttons here act for you.',
    connectPresserNoChat:
      'Connect your Google Chat to the farm: write to me in a direct message, then press the button again.',
    connectSenderNoChat:
      'Connect your Google Chat to the farm: write to me in a direct message, then send the command again.',
  },
  uk: {
    unknownPerson: 'Я ще не знаю, хто ви на фермі.',
    connectButton: 'Під’єднатися до ферми',
    orCode:
      'Або створіть код прив’язки на сторінці свого облікового запису в Plastic Barrel і надішліть його сюди: /link КОД',
    noButton:
      'Публічну адресу ферми не задано, тому кнопки, щоб під’єднатися, немає. Створіть код прив’язки на сторінці свого облікового запису в Plastic Barrel і надішліть його сюди: /link КОД',
    more: (count: number) => `ще ${count}`,
    linked: (printers: string[]) =>
      printers.length === 0
        ? 'Готово. Сповіщення приходитимуть сюди.'
        : `Готово. Сповіщення щодо ${namedPrinters('uk', printers)} приходитимуть сюди.`,
    help: 'Я надсилаю сюди сповіщення з вашої ферми Plastic Barrel. Наберіть /, щоб побачити мої команди. Щоб сповіщення більше не приходили, надішліть /unlink.',
    connectSpace: 'Під’єднайте цей простір до ферми.',
    connectSpaceButton: 'Під’єднати',
    connectPresser: 'Під’єднайте свій Google Chat до ферми, щоб кнопки тут діяли від вашого імені.',
    connectPresserNoChat:
      'Під’єднайте свій Google Chat до ферми: напишіть мені в особисті повідомлення, а потім натисніть кнопку ще раз.',
    connectSenderNoChat:
      'Під’єднайте свій Google Chat до ферми: напишіть мені в особисті повідомлення, а потім надішліть команду ще раз.',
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
    subtitlePinned: 'Updates itself; the bot replies to it below.',
    askedInPrivate: 'The question is in your private chat with the bot.',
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
    traceDropbyAt: (who: string, at: string) => `${who} drops by at ${at}`,
    traceGoing: (who: string, time: string | null) =>
      time === null ? `${who} is going to the farm` : `${who} is going to the ${time} visit`,
    traceNotGoing: (who: string) => `${who} is not going after all`,
  },
  uk: {
    subtitle: 'Оновлюється само; відповіді в треді нижче.',
    subtitlePinned: 'Оновлюється само; бот відповідає на нього нижче.',
    askedInPrivate: 'Питання надіслано у ваш особистий чат із ботом.',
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
    traceDropbyAt: (who: string, at: string) => `${who} загляне о ${at}`,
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

/** Why the AI gave no answer, by the API's `reason`. */
type AiFailure =
  | 'timeout'
  | 'rate_limited'
  | 'key_rejected'
  | 'refused'
  | 'unreachable'
  | 'bad_answer';

/** Questions in plain words (ask-the-farm spec, "When there is no answer"). */
const QUESTIONS = {
  en: {
    howToAsk:
      'Write a question after the command: /ask what is free now? I answer questions about the farm, 3D printing and how to use the manager.',
    questionsOff: 'Questions are switched off on this farm.',
    offTopic: 'I only answer questions about the farm, 3D printing and how to use the manager.',
    unknown: 'I don’t know that. /status shows the printers.',
    farmOff: 'Questions about the farm are switched off here. I can say how to use the manager.',
    secret:
      'Your message holds a password link or a token, so I did not send it to the AI. Do not share it with anyone.',
    docsOff: 'How to do that is in the documentation:',
    documentation: 'Documentation',
    limit: (time: string) => `Enough questions for now. Ask again after ${time}.`,
    failed: (reason: AiFailure) =>
      `The AI did not answer (${
        {
          timeout: 'it took too long',
          rate_limited: 'too many requests',
          key_rejected: 'it rejected the farm’s key',
          refused: 'it refused the request',
          unreachable: 'it could not be reached',
          bad_answer: 'it sent something else',
        }[reason]
      }). Try again later.`,
    advice: 'General advice from the AI, not from your farm’s data:',
    adviceOnSubject: 'General advice from the AI. It may be wrong:',
    whyStopped: 'Why did this printer stop, and what should I check?',
    stopAsked: 'The farm has no explanation of its own for this stop, so the AI answers.',
    photoNeedsQuestion: 'To ask about a photo, send it with your question as the caption.',
    photosOff:
      'Photos in questions are switched off on this farm. Send the question without the photo.',
    photosNotTaken:
      'The farm’s AI connection does not take photos. Send the question without the photo.',
    photoUnreadable: 'The photo could not be read. Send another one.',
    subjectGone: 'That printer is not there any more, or your account may not see it.',
    mayNotAsk: 'Your account cannot ask questions.',
    tooLong: 'That question is too long. Keep it under 1000 characters.',
    linkToAsk: 'Link your own chat with this bot first, then ask again.',
  },
  uk: {
    howToAsk:
      'Напишіть запитання після команди: /ask що зараз вільне? Я відповідаю на запитання про ферму, 3D-друк і як користуватися менеджером.',
    questionsOff: 'Запитання на цій фермі вимкнено.',
    offTopic: 'Я відповідаю лише на запитання про ферму, 3D-друк і як користуватися менеджером.',
    unknown: 'Цього я не знаю. /status покаже принтери.',
    farmOff: 'Запитання про ферму тут вимкнено. Можу підказати, як користуватися менеджером.',
    secret:
      'У вашому повідомленні є посилання для пароля або токен, тож я не передав його ШІ. Нікому його не надсилайте.',
    docsOff: 'Як це зробити, написано в документації:',
    documentation: 'Документація',
    limit: (time: string) => `Поки що досить запитань. Спитайте знову після ${time}.`,
    failed: (reason: AiFailure) =>
      `ШІ не відповів (${
        {
          timeout: 'думав надто довго',
          rate_limited: 'забагато запитів',
          key_rejected: 'не прийняв ключ ферми',
          refused: 'відхилив запит',
          unreachable: 'немає зв’язку',
          bad_answer: 'надіслав щось інше',
        }[reason]
      }). Спробуйте пізніше.`,
    advice: 'Загальна порада від ШІ, не з даних вашої ферми:',
    adviceOnSubject: 'Загальна порада від ШІ, вона може бути хибною:',
    whyStopped: 'Чому цей принтер зупинився і що мені перевірити?',
    stopAsked: 'Ферма не має власного пояснення цієї зупинки, тому відповідає ШІ.',
    photoNeedsQuestion: 'Щоб спитати про фото, надішліть його із запитанням у підписі.',
    photosOff: 'На цій фермі фото в запитаннях вимкнено. Надішліть запитання без фото.',
    photosNotTaken: 'З’єднання ферми з ШІ не приймає фото. Надішліть запитання без фото.',
    photoUnreadable: 'Не вдалося прочитати фото. Надішліть інше.',
    subjectGone: 'Цього принтера вже немає, або ваш акаунт його не бачить.',
    mayNotAsk: 'Ваш акаунт не може ставити запитання.',
    tooLong: 'Запитання задовге. Вкладіться в 1000 символів.',
    linkToAsk: 'Спершу прив’яжіть до цього бота свій особистий чат, потім спитайте ще раз.',
  },
} as const;

/** What a chat reads when someone asks it a question. */
export function questionText(language: Language) {
  return QUESTIONS[language];
}

const APOLOGY: Record<Language, string> = {
  en: 'Sorry, something came up after all. Have a look if you still can.',
  uk: 'Вибачте, ще дещо з’явилося. Гляньте, якщо ще можете.',
};

/** The line that opens the first message needing a person after their farewell (spec 5.8). */
export function apologyText(language: Language): string {
  return APOLOGY[language];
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
  | 'repair_all_rejected'
  | 'rejects'
  | 'details'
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
    repair_all_rejected: (who) => `cleared by ${who}, all rejected, to repair`,
    rejects: (who, count) => `cleared by ${who}, ${count} rejected`,
    details: (who, count) => `${count} rejected, counted by ${who}`,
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
    repair_all_rejected: (who) => `знято: ${who}, усе в брак, на ремонт`,
    rejects: (who, count) => `знято: ${who}, у браку: ${count}`,
    details: (who, count) => `у браку: ${count}, порахувано: ${who}`,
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
  'measuring_bed',
  'stray_heat',
  'waiting_to_start',
  'paused',
  'awaiting_clear',
  'idle',
  'error',
  'offline',
  'out_of_service',
];

/** What `statusText` needs of a printer from `GET /api/printers`. */
export interface PrinterStatus {
  state: string;
  needsCheck: unknown;
  coolingUntil: string | null;
  /** Heat with no job and no run of the manager's behind it, counted apart from `heating`. */
  strayHeat?: boolean;
  /**
   * A controlled bed measurement runs on the printer (`bedLevel.running`). Its heat is the
   * measurement's, so it counts apart from `heating` and stray heat while the printer is in reach.
   */
  measuring?: boolean;
  /** A free printer whose start is reserved or under way (`waitingToStart`), apart from `idle`. */
  waitsToStart?: boolean;
  /**
   * The printer's mode. A printer `out_of_service` is counted apart, whatever its state: it is being
   * repaired on purpose, so its plate does not wait to be cleared and a check it holds calls nobody.
   */
  mode?: string;
}

/**
 * The answer to /status: the mode of automatic starts when it is known, then printers counted by
 * state, plates still cooling counted apart from those waiting to be cleared with the earliest end
 * of cooling in `timeZone`, printers out of service last, then the printers that need a check.
 * `now` is an ISO time.
 */
export function statusText(
  language: Language,
  timeZone: string,
  printers: readonly PrinterStatus[],
  now: string,
  schedulerMode: string | null = null,
): string {
  const nowMs = Date.parse(now);
  const inService = printers.filter((printer) => printer.mode !== 'out_of_service');
  const cooling = inService
    .filter((printer) => printer.state === 'awaiting_clear')
    .map((printer) => printer.coolingUntil)
    .filter((until): until is string => until !== null && Date.parse(until) > nowMs)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  const counts = new Map<string, number>();
  for (const printer of printers) {
    const other = otherHeat(printer.state, printer.measuring === true, printer.strayHeat === true);
    const state =
      printer.mode === 'out_of_service'
        ? 'out_of_service'
        : (other ??
          (printer.state === 'idle' && printer.waitsToStart === true
            ? 'waiting_to_start'
            : printer.state));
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
  const needsCheck = inService.filter((printer) => printer.needsCheck !== null).length;
  if (needsCheck > 0) parts.push(TEXT[language].needsCheck(needsCheck));
  const mode = schedulerMode === null ? undefined : SCHEDULER_MODE[language][schedulerMode];
  const status = TEXT[language].status(parts);
  return mode === undefined ? status : `${mode}\n${status}`;
}

/** A planned visit as /status lists it: when, who is expected and the printers it clears. */
export interface NextVisit {
  /** When a person is called, an ISO time; a time that has passed reads as now. */
  at: string;
  /** The people expected; none for a visit of the staffed hours. */
  people: string[];
  printers: string[];
}

/** /status lists at most this many visits. */
const MAX_NEXT_VISITS = 3;

const NEXT_VISITS = {
  en: {
    head: 'Next visits:',
    none: 'Next visits: none today or tomorrow',
    onHold: 'Next visits: none while clearing is on hold',
    now: 'now',
    tomorrow: (time: string) => `tomorrow ${time}`,
  },
  uk: {
    head: 'Наступні обходи:',
    none: 'Наступні обходи: сьогодні й завтра немає',
    onHold: 'Наступні обходи: немає, поки діє заборона зняття',
    now: 'зараз',
    tomorrow: (time: string) => `завтра ${time}`,
  },
} as const;

/**
 * The visits part of /status: the next few visits of today and tomorrow in `timeZone`, soonest
 * first, each as "23:10 (Whiskers): Luna and Tiger"; or one line saying there are none, or that a
 * clearing hold calls them off. `now` is an ISO time.
 */
export function nextVisitsText(
  language: Language,
  timeZone: string,
  visits: readonly NextVisit[],
  now: string,
  onHold = false,
): string {
  const texts = NEXT_VISITS[language];
  if (onHold) return texts.onHold;
  const day = (ms: number) =>
    new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(ms);
  const nowMs = Date.parse(now);
  const today = day(nowMs);
  // Noon a day on stays tomorrow across a change of clocks.
  const tomorrow = day(Date.parse(`${today}T12:00:00Z`) + 86_400_000);
  const shown = visits
    .map((visit) => ({ ...visit, ms: Math.max(Date.parse(visit.at), nowMs) }))
    .filter((visit) => visit.printers.length > 0 && [today, tomorrow].includes(day(visit.ms)))
    .sort((a, b) => a.ms - b.ms)
    .slice(0, MAX_NEXT_VISITS);
  if (shown.length === 0) return texts.none;
  const lines = shown.map((visit) => {
    const at = new Date(visit.ms).toISOString();
    const time = endTime(language, timeZone, at, at);
    const when =
      visit.ms === nowMs ? texts.now : day(visit.ms) === today ? time : texts.tomorrow(time);
    const people = visit.people.length === 0 ? '' : ` (${listOf(language, visit.people)})`;
    return `${when}${people}: ${namedPrinters(language, visit.printers)}`;
  });
  return [texts.head, ...lines].join('\n');
}

/** The first line of /status: whether automatic starts are on (scheduler switch spec 8.1). */
const SCHEDULER_MODE: Record<Language, Record<string, string>> = {
  en: { on: 'Auto starts: on', off: 'Auto starts: off' },
  uk: { on: 'Автозапуск: увімкнено', off: 'Автозапуск: вимкнено' },
};

/**
 * A switch of the scheduler (scheduler switch spec 7.3) by the mode after it. The Ukrainian names the
 * person in brackets, so it needs no grammatical gender.
 */
const MODE_SWITCHED: Record<Language, Record<string, (by: string) => string>> = {
  en: {
    on: (by) =>
      `${by} turned auto starts on: printers in auto take plates from their queues by themselves.`,
    off: (by) => `${by} turned auto starts off.`,
  },
  uk: {
    on: (by) => `Автозапуск увімкнено (${by}): принтери в авто самі беруть плити зі своїх черг.`,
    off: (by) => `Автозапуск вимкнено (${by}).`,
  },
};

/** "Spool replaced?" about a printer without tracking (untracked filament design 8.5). */
const SAME_FILAMENT: Record<Language, (printer: string) => string> = {
  en: (printer) => `${printer}: the filament ran out. Same filament loaded?`,
  uk: (printer) => `${printer}: філамент закінчився. Заправлено той самий?`,
};

/** Why the farm could not record a spool replaced, by `SpoolRefusal`. */
const SPOOL_REFUSALS: Record<Language, Record<string, string>> = {
  en: {
    no_filament_known: 'the farm does not know which filament was on the printer',
    no_unused_spool: 'Spoolman has no new spool of this filament',
    spoolman_unreachable: 'Spoolman did not answer',
  },
  uk: {
    no_filament_known: 'ферма не знає, який філамент був на принтері',
    no_unused_spool: 'у Spoolman немає нової котушки цього філаменту',
    spoolman_unreachable: 'Spoolman не відповів',
  },
};

/** "Spool replaced" said on the printer that the farm could not record: why, and what to do. */
const SPOOL_REFUSED: Record<Language, (printer: string, why: string) => string> = {
  en: (printer, why) =>
    `${printer}: “Spool replaced” was not recorded${why}. Say in the app which spool is loaded.`,
  uk: (printer, why) =>
    `${printer}: «Котушку замінено» не записано${why}. Вкажіть у застосунку, яка котушка стоїть.`,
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
    sent_to_repair: (printer) => `${printer} is in repair`,
  },
  uk: {
    print_finished: (printer) => `${printer}: друк завершено`,
    print_failed: (printer) => `${printer}: друк не вдався`,
    print_cancelled: (printer) => `${printer}: друк скасовано`,
    print_paused: (printer) => `${printer}: друк на паузі`,
    filament_change_needed: (printer) => `${printer}: вставте наступний філамент`,
    needs_check: (printer) => `${printer}: потрібна перевірка`,
    printer_offline: (printer) => `${printer}: зник зі зв’язку`,
    printer_online: (printer) => `${printer}: знову на зв’язку`,
    run_needs_details: (printer) => `${printer}: вкажіть, скільки деталей у браку`,
    repeat_not_started: (printer) => `${printer}: повтор друку не почався`,
    print_start_failed: (printer) => `${printer}: друк не почався`,
    spool_replaced_question: (printer) =>
      `${printer}: друк продовжився після закінчення філаменту. Котушку замінено?`,
    manual_left: (printer) => `${printer} досі в режимі «Вручну». Повернути в «Авто»?`,
    sent_to_repair: (printer) => `${printer} на ремонті`,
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
    bed_measurement_failed: ': the bed measurement failed',
  },
  uk: {
    emergency_stop: ' після аварійної зупинки',
    klipper_error: ' після помилки Klipper',
    print_failed: ' після невдалого друку',
    print_cancelled: ' після скасованого друку',
    reconnected: ' після втрати зв’язку',
    preheat_timeout: ': стіл не нагрівся вчасно',
    homing_failed: ': не вдалося запаркувати осі перед друком',
    bed_measurement_failed: ': вимірювання столу не вдалося',
  },
};

/** Klipper's own words for a stop, after a failure or a check (notifications plan R14). */
const KLIPPER_STOPPED: Record<Language, (words: string) => string> = {
  en: (words) => `Klipper stopped: ${words}`,
  uk: (words) => `Klipper зупинився: ${words}`,
};

/** A stop explained (`GET …/notifications/{id}/explanation`), as plain text for a chat. */
export function explanationText(
  language: Language,
  explanation: {
    printerName: string;
    what: string;
    together: { sentence: string } | null;
    checks: readonly string[];
  },
): string {
  const { printerName, what, together, checks } = explanation;
  return [
    `${printerName}: ${what}`,
    ...(together === null ? [] : [together.sentence]),
    '',
    text(language).whatToCheck,
    ...checks.map((check, index) => `${index + 1}. ${check}`),
  ].join('\n');
}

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
    nozzle_reset_while_printing:
      'the print went on while the farm cooled the nozzle back; the farm heated it again',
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
    nozzle_reset_while_printing:
      'друк продовжився, поки ферма повертала соплу попередню температуру; ферма знову його нагріла',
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
/**
 * A location whose printers all dropped together, and their return, by the location's name and the
 * printers' names.
 */
const OUTAGE: Record<
  Language,
  Record<'printers_unreachable' | 'printers_reachable', (location: string, names: string) => string>
> = {
  en: {
    printers_unreachable: (location, names) =>
      `${location}: the server lost the link to every printer (${names}). Most likely the network or VPN, not the printers.`,
    printers_reachable: (location, names) =>
      `${location}: the link to the printers is back (${names}).`,
  },
  uk: {
    printers_unreachable: (location, names) =>
      `${location}: сервер втратив зв’язок з усіма принтерами (${names}). Найімовірніше, проблема з мережею або VPN, а не з принтерами.`,
    printers_reachable: (location, names) =>
      `${location}: зв’язок із принтерами відновився (${names}).`,
  },
};

const FARM_NOTIFICATIONS: Record<Language, Record<string, (reason: string | null) => string>> = {
  en: {
    catalog_rate_limited: (reason) =>
      reason === 'token'
        ? 'Printer database: GitHub limited the import, even with the farm’s GitHub token. Try again later.'
        : 'Printer database: GitHub limited the import. A GitHub token raises the limit; someone who manages the farm settings can add one.',
    print_block_set: () => 'A print block was set: new prints will not start during it.',
    print_block_changed: () => 'A print block was changed.',
    print_block_lifted: () => 'A print block was lifted: prints may start again.',
    visit_declined: (reason) =>
      reason === null || reason === ''
        ? 'Nobody is going to the visit.'
        : `Nobody is going to the visit: ${reason}.`,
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
        : 'База принтерів: GitHub обмежив імпорт. Токен GitHub піднімає обмеження; його може додати той, хто керує налаштуваннями ферми.',
    print_block_set: () => 'Встановлено блокування друку: поки воно діє, нові друки не почнуться.',
    print_block_changed: () => 'Блокування друку змінено.',
    print_block_lifted: () => 'Блокування друку знято: друки знову можуть починатися.',
    visit_declined: (reason) =>
      reason === null || reason === ''
        ? 'На обхід ніхто не йде.'
        : `На обхід ніхто не йде: ${reason}.`,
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
    restart_waiting: 'the printer restarts once it is free, as a person asked',
    no_filament: 'the printer has no filament',
    print_blocked: 'a print block is in force',
    power_busy: 'no power is free to heat the bed',
    other_profile: 'the plate is for another printer profile',
    bed_too_small: 'the plate does not fit the bed',
    too_many_tools: 'the plate needs more tools than the printer has',
    no_file: 'the plate version has no file',
    not_printable: 'the plate version cannot be printed',
    waiting_upload: 'the file waits to be linked to a plate',
    copy_mode: 'the file is sliced for copy or mirror mode',
    mode_mismatch: 'the file is for another printer mode',
    one_off_pause_change: 'the file needs filament changes at a pause, which need a plate',
    offline: 'the printer is offline',
    printing: 'the printer is printing',
    paused: 'the print is paused',
    heating: 'the printer is heating',
    out_of_service: 'the printer is out of service',
    start_in_progress: 'a start is under way',
    not_linked: 'the loaded filament is not linked to the plate’s filament',
    colour_refused: 'the loaded filament does not suit an order',
    may_run_short: 'the spool may run short',
    spool_unknown: 'the filament on the printer is not known',
    not_on_list: 'the plate’s filament profile is not on the printer’s list',
    several_tools:
      'the plate prints with several tools, so the spools are picked in the start dialog',
    no_version: 'the last print has no plate version to repeat',
    file_gone: 'the one-off file of the last print was deleted',
    start_failed: 'the start failed unexpectedly',
  },
  uk: {
    needs_check: 'принтеру потрібна перевірка',
    not_cleared: 'плиту ще не знято',
    restart_waiting: 'принтер перезапуститься, щойно звільниться, як попросила людина',
    no_filament: 'у принтері немає філаменту',
    print_blocked: 'діє блокування друку',
    power_busy: 'немає вільної потужності, щоб нагріти стіл',
    other_profile: 'плита призначена для іншого профілю принтера',
    bed_too_small: 'плита не вміщується на столі',
    too_many_tools: 'плиті потрібно більше інструментів, ніж має принтер',
    no_file: 'у версії плити немає файлу',
    not_printable: 'версію плити не можна надрукувати',
    waiting_upload: 'файл чекає на прив’язку до плити',
    copy_mode: 'файл нарізано для режиму копіювання або дзеркала',
    mode_mismatch: 'файл для іншого режиму принтера',
    one_off_pause_change: 'файл потребує зміни філаменту на паузі, для цього потрібна плита',
    offline: 'принтер не на зв’язку',
    printing: 'принтер друкує',
    paused: 'друк на паузі',
    heating: 'принтер нагрівається',
    out_of_service: 'принтер не працює',
    start_in_progress: 'старт уже триває',
    not_linked: 'завантажений філамент не пов’язано з філаментом плити',
    colour_refused: 'завантажений філамент не підходить для замовлення',
    may_run_short: 'котушки може не вистачити',
    spool_unknown: 'невідомо, який філамент завантажено в принтер',
    not_on_list: 'профілю філаменту плити немає в списку принтера',
    several_tools:
      'плита друкується кількома інструментами, тому котушки обираються в діалозі запуску',
    no_version: 'в останнього друку немає версії плити, яку можна повторити',
    file_gone: 'разовий файл останнього друку видалено',
    start_failed: 'старт не вдався через несподівану помилку',
  },
};

/**
 * "Whiskers is in repair: clogged nozzle, cracked fan duct · Murka" (clear-to-repair spec 7): the
 * reasons from their keys, the note in place of "Other", and who sent it. A key from a newer server
 * is left out.
 */
function repairLine(
  language: Language,
  printer: string,
  reason: string | null,
  by: string | null,
  note: string | null,
): string {
  const labels: Record<string, string> = TEXT[language].repairReason;
  const why = (reason ?? '')
    .split(',')
    .flatMap((key) => {
      if (key === 'other' && note !== null && note !== '') return [note];
      const label = labels[key];
      return label === undefined ? [] : [label.toLocaleLowerCase(language)];
    })
    .join(', ');
  const plain = NOTIFICATIONS[language].sent_to_repair?.(printer) ?? printer;
  return `${plain}${why === '' ? '' : `: ${why}`}${by === null || by === '' ? '' : ` · ${by}`}`;
}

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
 * that did not start or of a spool replaced the farm could not record, and **Print once** of a one-off file left to the farm (plain printing 4.5).
 * Null for every other notification and without the web app's address.
 */
export function notificationLink(
  webUrl: string | undefined,
  event: { kind: string; printerId: string | null; upload?: UploadNotice | null },
): string | null {
  if (webUrl === undefined) return null;
  const onPrinter = event.kind === 'repeat_not_started' || event.kind === 'spool_replaced_refused';
  if (onPrinter && event.printerId !== null) {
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
  if (kind === 'sent_to_repair') return repairLine(language, printer, reason, by, detail);
  const stopped = detail === null || detail === '' ? null : KLIPPER_STOPPED[language](detail);
  if (kind === 'needs_check') {
    const base = NOTIFICATIONS[language].needs_check?.(printer) ?? printer;
    if (stopped !== null && reason !== 'restart') return `${base}, ${stopped}`;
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
  if (kind === 'printers_unreachable' || kind === 'printers_reachable') {
    return OUTAGE[language][kind](printer, detail ?? '');
  }
  if (kind === 'spool_replaced_question' && reason === 'untracked') {
    return SAME_FILAMENT[language](printer);
  }
  if (kind === 'spool_replaced_refused') {
    const why = reason === null ? undefined : SPOOL_REFUSALS[language][reason];
    return SPOOL_REFUSED[language](printer, why === undefined ? '' : `: ${why}`);
  }
  const aiKey = AI_KEY[language][kind];
  if (aiKey !== undefined) return `${printer}: ${aiKey}`;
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
    out_of_service: 'printer out of service',
    reminded_again: 'reminded again',
    key_replaced: 'key replaced',
    key_works: 'key works',
    key_rejected: 'key rejected',
    connection_removed: 'connection removed',
  },
  uk: {
    plate_cleared: 'друк знято',
    print_started: 'почався новий друк',
    checked: 'перевірено',
    online: 'знову на зв’язку',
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
    out_of_service: 'принтер не працює',
    reminded_again: 'нагадано ще раз',
    key_replaced: 'ключ замінено',
    key_works: 'ключ працює',
    key_rejected: 'ключ відхилено',
    connection_removed: 'з’єднання вилучено',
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

/** The AI key notices, after the connection's name; they stay in the app, chats never get them. */
const AI_KEY: Record<Language, Record<string, string>> = {
  en: {
    ai_key_expiring: 'the AI key expires soon',
    ai_key_rejected: 'the provider rejected the AI key',
  },
  uk: {
    ai_key_expiring: 'ключ AI скоро спливає',
    ai_key_rejected: 'провайдер відхилив ключ AI',
  },
};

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
