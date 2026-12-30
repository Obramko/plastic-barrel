import {
  type BedNotice,
  endSentence,
  parseSpoolChangeDetail,
  type UploadNotice,
} from '@plastic-barrel/core';

/** Bot texts. Ukrainian and English ship together (spec 2.1.7); there is no Russian. */
export type Language = 'en' | 'uk';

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

/**
 * A spool to change before leaving (spool runout warning design), by when it runs out and until when
 * the printer then waits, null when nobody is expected.
 */
const SPOOL_CHANGE: Record<
  Language,
  (printer: string, at: string, until: string | null) => string
> = {
  en: (printer, at, until) =>
    `${printer}: change the spool now. It runs out around ${at}, and the printer waits ${until === null ? 'for a person' : `until ${until}`}.`,
  uk: (printer, at, until) =>
    `${printer}: замініть котушку зараз. Вона закінчиться близько ${at}, і принтер чекатиме ${until === null ? 'на людину' : `до ${until}`}.`,
};

const DAY_MS = 24 * 3_600_000;

/** "08:00", or "27 Oct, 08:00" for a time a day or more after `from`, in `timeZone`. */
function clock(language: Language, timeZone: string, at: Date, from: Date): string {
  const near = at.getTime() - from.getTime() < DAY_MS;
  return new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'uk', {
    timeZone,
    ...(near ? {} : { day: 'numeric', month: 'short' }),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}

/** The line of `spool_change_now`: with its times when the reader's time zone is known. */
function spoolChangeLine(
  language: Language,
  printer: string,
  detail: string | null,
  timeZone: string | null,
): string {
  const times = parseSpoolChangeDetail(detail);
  if (times === null || timeZone === null) {
    return NOTIFICATIONS[language].spool_change_now?.(printer) ?? printer;
  }
  const { at, until } = times;
  return SPOOL_CHANGE[language](
    printer,
    clock(language, timeZone, at, at),
    until === null ? null : clock(language, timeZone, until, at),
  );
}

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
    repeats_go_on: (printer) => `${printer} goes on repeating the plate`,
    print_start_failed: (printer) => `${printer}: the print did not start`,
    spool_replaced_question: (printer) =>
      `${printer}: the print went on after a runout. Spool replaced?`,
    spool_change_now: (printer) =>
      `${printer}: change the spool now. It runs out while nobody is here.`,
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
    repeats_go_on: (printer) => `${printer} далі повторює плиту`,
    print_start_failed: (printer) => `${printer}: друк не почався`,
    spool_replaced_question: (printer) =>
      `${printer}: друк продовжився після закінчення філаменту. Котушку замінено?`,
    spool_change_now: (printer) =>
      `${printer}: замініть котушку зараз. Вона закінчиться, поки нікого не буде.`,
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
    filament_change_open: 'the filament is being changed',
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
    filament_change_open: 'триває заміна філаменту',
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

/** The reasons that name the printer, said of one of its heads. */
const HEAD_REASONS: Record<Language, Record<string, string>> = {
  en: { no_filament: 'no filament', spool_unknown: 'the loaded filament is not known' },
  uk: {
    no_filament: 'немає філаменту',
    spool_unknown: 'невідомо, який філамент завантажено',
  },
};

/** Why a printer went to repair, by the key the server keeps. */
export const REPAIR_REASONS = {
  en: {
    clogged_nozzle: 'Clogged nozzle',
    adhesion: 'Adhesion problem',
    extruder: 'Extruder problem',
    mechanical: 'Mechanical problem',
    heating: 'Heating',
    sensor_or_probe: 'Sensor or probe',
    other: 'Other',
  },
  uk: {
    clogged_nozzle: 'Забилось сопло',
    adhesion: 'Проблема адгезії',
    extruder: 'Проблема екструдера',
    mechanical: 'Механічна проблема',
    heating: 'Нагрів',
    sensor_or_probe: 'Датчик або щуп',
    other: 'Інше',
  },
} as const;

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
  const labels: Record<string, string> = REPAIR_REASONS[language];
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
    .flatMap((said) => {
      // `not_on_list@1`: the code is about head T1.
      const [code = '', tool] = said.split('@');
      const words = REPEAT_REASONS[language][code];
      if (words === undefined) return [];
      return tool === undefined ? [words] : [`T${tool}: ${HEAD_REASONS[language][code] ?? words}`];
    })
    .join(', ');
  return why === '' ? plain : `${plain}: ${why}`;
}

/** The line of a print that did not start; a reason that is no known code, such as a printer's error, is left out. */
function startFailedLine(language: Language, printer: string, reason: string | null): string {
  const plain = NOTIFICATIONS[language].print_start_failed?.(printer) ?? printer;
  const why = reason === null ? undefined : REPEAT_REASONS[language][reason];
  return why === undefined ? plain : `${plain}: ${why}`;
}

/** What a chat or a push says of a notification; `timeZone` is the reader's, for a line with times. */
export function notificationLine(
  language: Language,
  kind: string,
  printer: string,
  reason: string | null = null,
  bed: BedNotice | null = null,
  upload: UploadNotice | null = null,
  by: string | null = null,
  detail: string | null = null,
  timeZone: string | null = null,
): string {
  if (upload !== null) return uploadLine(language, kind, upload, reason);
  if (kind === 'sent_to_repair') return repairLine(language, printer, reason, by, detail);
  if (kind === 'spool_change_now') return spoolChangeLine(language, printer, detail, timeZone);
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
  if (kind === 'spool_replaced_question') {
    // On a printer that keeps a spool per tool the detail names the tool: "Tiger T1".
    const on = detail === null || detail === '' ? printer : `${printer} ${detail}`;
    if (reason === 'untracked') return SAME_FILAMENT[language](on);
    return NOTIFICATIONS[language][kind]?.(on) ?? on;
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
    spool_replaced_resumed: 'spool replaced, print resumed',
    print_ended: 'print ended',
    print_paused: 'print paused',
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
    spool_replaced_resumed: 'котушку замінено, друк продовжено',
    print_ended: 'друк закінчився',
    print_paused: 'друк на паузі',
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
