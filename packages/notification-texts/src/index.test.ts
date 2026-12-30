import { CLOSE_REASONS, type NotificationKind } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { closedSuffix, notificationLine } from './index.ts';

/** Every kind the server raises; a kind added to the core and missing here fails the typecheck. */
const EVERY_KIND: Record<NotificationKind, true> = {
  print_finished: true,
  print_failed: true,
  print_cancelled: true,
  print_paused: true,
  filament_change_needed: true,
  needs_check: true,
  printer_offline: true,
  printer_online: true,
  printers_unreachable: true,
  printers_reachable: true,
  printer_warning: true,
  catalog_rate_limited: true,
  clearing_hold_set: true,
  clearing_hold_changed: true,
  clearing_hold_ended: true,
  print_block_set: true,
  print_block_changed: true,
  print_block_lifted: true,
  upload_waiting: true,
  one_off_waiting: true,
  plate_version_added: true,
  print_start_failed: true,
  distribution_failed: true,
  run_needs_details: true,
  repeat_not_started: true,
  repeats_go_on: true,
  spool_replaced_question: true,
  spool_replaced_refused: true,
  spool_change_now: true,
  manual_left: true,
  scheduler_mode_changed: true,
  visit_declined: true,
  sent_to_repair: true,
  ai_key_expiring: true,
  ai_key_rejected: true,
};

const WAITING = {
  uploadId: 'u1',
  fileName: 'Wand handles x4.gcode',
  plateId: null,
  plateName: null,
  versionNumber: null,
  slicer: 'OrcaSlicer',
  reasons: ['new_plate', 'profile_mismatch'],
  mismatch: { slicedFor: 'Kitten Mini 0.6', sentThrough: 'Cat Tower 0.4' },
  printRequested: false,
};

describe('notificationLine', () => {
  it('says why “spool replaced” was not recorded and what to do', () => {
    const line = (language: 'en' | 'uk', reason: string | null) =>
      notificationLine(language, 'spool_replaced_refused', 'Whiskers', reason);
    expect(line('en', 'no_unused_spool')).toBe(
      'Whiskers: “Spool replaced” was not recorded: Spoolman has no new spool of this filament. Say in the app which spool is loaded.',
    );
    expect(line('uk', 'spoolman_unreachable')).toBe(
      'Whiskers: «Котушку замінено» не записано: Spoolman не відповів. Вкажіть у застосунку, яка котушка стоїть.',
    );
    // A reason from a newer server leaves the plain line.
    expect(line('en', 'cat_on_the_spool')).toBe(
      'Whiskers: “Spool replaced” was not recorded. Say in the app which spool is loaded.',
    );
  });

  it('asks whether the same filament is loaded on a printer without tracking', () => {
    expect(notificationLine('en', 'spool_replaced_question', 'Whiskers', 'untracked')).toBe(
      'Whiskers: the filament ran out. Same filament loaded?',
    );
    expect(notificationLine('uk', 'spool_replaced_question', 'Whiskers', 'untracked')).toBe(
      'Whiskers: філамент закінчився. Заправлено той самий?',
    );
  });

  it('names the tool a runout question is about on a printer that keeps a spool per tool', () => {
    const line = (reason: string | null) =>
      notificationLine('en', 'spool_replaced_question', 'Tiger', reason, null, null, null, 'T1');
    expect(line('untracked')).toBe('Tiger T1: the filament ran out. Same filament loaded?');
    expect(line('57')).toBe('Tiger T1: the print went on after a runout. Spool replaced?');
  });

  it('says when a spool to change runs out and until when the printer then waits', () => {
    const line = (language: 'en' | 'uk', detail: string | null, timeZone: string | null) =>
      notificationLine(
        language,
        'spool_change_now',
        'Luna',
        null,
        null,
        null,
        null,
        detail,
        timeZone,
      );
    const until = '2026-10-27T00:40:00.000Z 2026-10-27T08:00:00.000Z';
    expect(line('en', until, 'UTC')).toBe(
      'Luna: change the spool now. It runs out around 00:40, and the printer waits until 08:00.',
    );
    expect(line('uk', until, 'Etc/GMT-2')).toBe(
      'Luna: замініть котушку зараз. Вона закінчиться близько 02:40, і принтер чекатиме до 10:00.',
    );
    expect(line('en', '2026-10-27T00:40:00.000Z', 'UTC')).toBe(
      'Luna: change the spool now. It runs out around 00:40, and the printer waits for a person.',
    );
    // Over a weekend the day is named too.
    expect(line('en', '2026-10-30T22:00:00.000Z 2026-11-02T08:00:00.000Z', 'UTC')).toContain(
      'waits until 2 Nov, 08:00.',
    );
    expect(line('en', until, null)).toBe(
      'Luna: change the spool now. It runs out while nobody is here.',
    );
  });

  it.each(['en', 'uk'] as const)('has a text for every kind in %s', (language) => {
    for (const kind of Object.keys(EVERY_KIND)) {
      expect(notificationLine(language, kind, 'Tiger'), kind).not.toContain(kind);
    }
  });

  it('tells of a location that lost every printer and of their return', () => {
    const line = (language: 'en' | 'uk', kind: string, names: string) =>
      notificationLine(language, kind, 'Cat room', 'loc-1', null, null, null, names);
    expect(line('en', 'printers_unreachable', 'Tiger, Mittens')).toBe(
      'Cat room: the server lost the link to every printer (Tiger, Mittens). Most likely the network or VPN, not the printers.',
    );
    expect(line('en', 'printers_reachable', 'Tiger, Mittens')).toBe(
      'Cat room: the link to the printers is back (Tiger, Mittens).',
    );
    expect(line('uk', 'printers_unreachable', 'Tiger, Mittens')).toBe(
      'Cat room: сервер втратив зв’язок з усіма принтерами (Tiger, Mittens). Найімовірніше, проблема з мережею або VPN, а не з принтерами.',
    );
    expect(line('uk', 'printers_reachable', 'Tiger')).toBe(
      'Cat room: зв’язок із принтерами відновився (Tiger).',
    );
  });

  it('names who set a print block and its note', () => {
    const line = (language: 'en' | 'uk', kind: string, by: string | null) =>
      notificationLine(language, kind, '', 'cleaning day', null, null, by);
    expect(line('en', 'print_block_set', 'whiskers')).toBe(
      'Print block set by whiskers: cleaning day. New prints will not start during it.',
    );
    expect(line('en', 'print_block_changed', 'mittens')).toBe(
      'Print block changed by mittens: cleaning day.',
    );
    expect(line('en', 'print_block_lifted', 'whiskers')).toBe(
      'Print block lifted by whiskers: cleaning day. Prints may start again.',
    );
    expect(line('uk', 'print_block_set', 'whiskers')).toBe(
      'Блокування друку встановлено користувачем whiskers: cleaning day. Поки воно діє, нові друки не почнуться.',
    );
    expect(line('uk', 'print_block_changed', 'mittens')).toBe(
      'Блокування друку змінено користувачем mittens: cleaning day.',
    );
    expect(line('uk', 'print_block_lifted', 'whiskers')).toBe(
      'Блокування друку знято користувачем whiskers: cleaning day. Друки знову можуть починатися.',
    );
    // A notification from an older server names nobody and keeps its plain text.
    expect(line('en', 'print_block_lifted', null)).toBe(
      'A print block was lifted: prints may start again.',
    );
  });

  it('says a print did not start, and why when the reason is known', () => {
    expect(notificationLine('en', 'print_start_failed', 'Tiger', 'The printer answered 500')).toBe(
      'Tiger: the print did not start',
    );
    expect(notificationLine('uk', 'print_start_failed', 'Tiger', 'offline')).toBe(
      'Tiger: друк не почався: принтер не на зв’язку',
    );
  });

  it('names the printers that did not get a version', () => {
    const version = {
      ...WAITING,
      uploadId: null,
      plateId: 'p1',
      plateName: 'Wand handles x4',
      versionNumber: 3,
      slicer: null,
      reasons: [],
      mismatch: null,
    };
    expect(notificationLine('en', 'distribution_failed', '', 'Socks, Tiger', null, version)).toBe(
      'Version 3 of Wand handles x4 did not reach Socks, Tiger.',
    );
    expect(notificationLine('uk', 'distribution_failed', '', 'Socks, Tiger', null, version)).toBe(
      'Версія 3 плити Wand handles x4 не дійшла до Socks, Tiger.',
    );
  });

  it('says which file waits and why, and which version a re-slice became', () => {
    expect(notificationLine('en', 'upload_waiting', '', null, null, WAITING)).toBe(
      'Wand handles x4.gcode waits to be linked to a plate: a new plate, sliced for Kitten Mini 0.6, sent through Cat Tower 0.4',
    );
    expect(notificationLine('uk', 'upload_waiting', '', null, null, WAITING)).toBe(
      'Wand handles x4.gcode чекає на прив’язку до плити: нова плита, нарізано для Kitten Mini 0.6, надіслано через Cat Tower 0.4',
    );
    const added = {
      ...WAITING,
      uploadId: null,
      plateId: 'p1',
      plateName: 'Wand handles x4',
      versionNumber: 3,
      reasons: [],
      mismatch: null,
    };
    expect(notificationLine('en', 'plate_version_added', '', null, null, added)).toBe(
      'Wand handles x4: version 3 from OrcaSlicer, maps copied',
    );
    expect(notificationLine('uk', 'plate_version_added', '', null, null, added)).toBe(
      'Wand handles x4: версія 3 з OrcaSlicer, зіставлення скопійовано',
    );
  });

  it('says what a printer warning is about, in both languages', () => {
    expect(notificationLine('en', 'printer_warning', 'Mittens', 'driver_overheated')).toBe(
      'Mittens: a stepper driver overheated',
    );
    expect(notificationLine('uk', 'printer_warning', 'Mittens', 'host_under_voltage')).toBe(
      'Mittens: низька напруга живлення плати хоста',
    );
    expect(
      notificationLine('en', 'printer_warning', 'Mittens', 'host_under_voltage_since_boot'),
    ).toBe('Mittens: the host board had low voltage since it started');
    expect(
      notificationLine('uk', 'printer_warning', 'Mittens', 'host_under_voltage_since_boot'),
    ).toBe('Mittens: напруга живлення плати хоста просідала після запуску');
    expect(notificationLine('en', 'printer_warning', 'Mittens', 'host_throttled')).toBe(
      'Mittens: the host board is throttling',
    );
    expect(notificationLine('uk', 'printer_warning', 'Mittens', 'host_throttled')).toBe(
      'Mittens: плата хоста знижує частоту (тротлінг)',
    );
    expect(notificationLine('en', 'printer_warning', 'Socks', 'left_on')).toBe(
      'Socks: no print, but a heater or the motors are on',
    );
    expect(notificationLine('uk', 'printer_warning', 'Socks', 'left_on')).toBe(
      'Socks: немає друку, але ввімкнено нагрівач або мотори',
    );
  });

  it('says what to load at a filament change, in both languages', () => {
    const line = (language: 'en' | 'uk', load: string | null) =>
      notificationLine(language, 'filament_change_needed', 'Luna', load);
    expect(line('en', 'Cat PLA Pink (ears)')).toBe('Luna: load Cat PLA Pink (ears)');
    expect(line('uk', 'Cat PLA Pink (вушка)')).toBe('Luna: вставте Cat PLA Pink (вушка)');
    expect(line('en', null)).toBe('Luna: load the next filament');
  });

  it('says why a printer needs a check, and Klipper’s words when it stopped', () => {
    expect(notificationLine('en', 'needs_check', 'Tiger', 'print_failed')).toBe(
      'Tiger: needs a check after a failed print',
    );
    expect(notificationLine('uk', 'needs_check', 'Tiger', 'preheat_timeout')).toBe(
      'Tiger: потрібна перевірка: стіл не нагрівся вчасно',
    );
    const words = "Lost communication with MCU 'mcu'";
    expect(
      notificationLine('en', 'needs_check', 'Tiger', 'emergency_stop', null, null, null, words),
    ).toBe("Tiger: needs a check, Klipper stopped: Lost communication with MCU 'mcu'");
    expect(notificationLine('uk', 'print_failed', 'Tiger', null, null, null, null, words)).toBe(
      "Tiger: друк не вдався, Klipper зупинився: Lost communication with MCU 'mcu'",
    );
    expect(closedSuffix('uk', 'resumed', '21:07')).toBe('✓ друк продовжено о 21:07');
  });

  it('names a paused print and its cause, in both languages', () => {
    const line = (language: 'en' | 'uk', cause: string | null) =>
      notificationLine(language, 'print_paused', 'Mittens', cause);
    expect(line('en', null)).toBe('Mittens: print paused');
    expect(line('uk', null)).toBe('Mittens: друк на паузі');
    expect(line('en', 'runout')).toBe('Mittens: print paused, out of filament');
    expect(line('uk', 'runout')).toBe('Mittens: друк на паузі, закінчився філамент');
    expect(line('en', 'jam')).toBe('Mittens: print paused, filament stuck');
    expect(line('uk', 'jam')).toBe('Mittens: друк на паузі, філамент застряг');
  });

  it('still reads for a condition from a newer server', () => {
    expect(notificationLine('en', 'printer_warning', 'Socks', 'cat_on_the_bed')).toBe(
      'Socks: a hardware warning',
    );
    expect(notificationLine('en', 'print_finished', 'Socks')).toBe('Socks: print finished');
  });

  it('words the run and repeat notifications in both languages', () => {
    expect(notificationLine('en', 'run_needs_details', 'Mittens')).toBe(
      'Mittens: say how many parts were rejected',
    );
    expect(notificationLine('uk', 'run_needs_details', 'Mittens')).toBe(
      'Mittens: вкажіть, скільки деталей у браку',
    );
    expect(notificationLine('en', 'repeat_not_started', 'Luna')).toBe(
      'Luna: the repeat did not start',
    );
    expect(notificationLine('uk', 'repeat_not_started', 'Luna')).toBe(
      'Luna: повтор друку не почався',
    );
  });

  it('says a printer is in repair, why and who sent it, in both languages', () => {
    const line = (
      language: 'en' | 'uk',
      reason: string | null,
      by: string | null,
      note: string | null,
    ) => notificationLine(language, 'sent_to_repair', 'Whiskers', reason, null, null, by, note);
    expect(line('en', 'clogged_nozzle,other', 'Murka', 'cracked fan duct')).toBe(
      'Whiskers is in repair: clogged nozzle, cracked fan duct · Murka',
    );
    expect(line('uk', 'clogged_nozzle,other', 'Murka', 'cracked fan duct')).toBe(
      'Whiskers на ремонті: забилось сопло, cracked fan duct · Murka',
    );
    expect(line('en', 'heating,other', null, null)).toBe('Whiskers is in repair: heating, other');
    expect(line('en', null, 'Murka', null)).toBe('Whiskers is in repair · Murka');
    expect(line('uk', null, null, null)).toBe('Whiskers на ремонті');
  });

  it('gives the reasons a repeat did not start, in both languages', () => {
    expect(notificationLine('en', 'repeat_not_started', 'Luna', 'needs_check,may_run_short')).toBe(
      'Luna: the repeat did not start: the printer needs a check, the spool may run short',
    );
    expect(
      notificationLine('uk', 'repeat_not_started', 'Luna', 'print_blocked,may_run_short'),
    ).toBe('Luna: повтор друку не почався: діє блокування друку, котушки може не вистачити');
    expect(notificationLine('uk', 'repeat_not_started', 'Luna', 'spool_unknown')).toBe(
      'Luna: повтор друку не почався: невідомо, який філамент завантажено в принтер',
    );
    expect(notificationLine('en', 'repeat_not_started', 'Luna', 'several_tools,no_version')).toBe(
      'Luna: the repeat did not start: the plate prints with several tools, so the spools are picked in the start dialog, the last print has no plate version to repeat',
    );
    // A code about one head names it (untracked filament per head design 10.6).
    expect(
      notificationLine(
        'en',
        'repeat_not_started',
        'Luna',
        'print_blocked,not_on_list@1,no_filament@0',
      ),
    ).toBe(
      'Luna: the repeat did not start: a print block is in force, T1: the plate’s filament profile is not on the printer’s list, T0: no filament',
    );
    expect(notificationLine('uk', 'repeat_not_started', 'Luna', 'spool_unknown@1')).toBe(
      'Luna: повтор друку не почався: T1: невідомо, який філамент завантажено',
    );
    // A code from a newer server is left out, and with no known code the plain line stands.
    expect(notificationLine('en', 'repeat_not_started', 'Luna', 'cat_on_the_bed')).toBe(
      'Luna: the repeat did not start',
    );
  });

  it('gives the bed numbers of a warning, in both languages', () => {
    const controlled = { kind: 'controlled', deviationMm: 0.67, limitMm: 0.5 } as const;
    const quick = { kind: 'quick', deviationMm: 1.2, limitMm: 1 } as const;
    expect(
      notificationLine('en', 'printer_warning', 'Mittens', 'bed_out_of_level', controlled),
    ).toBe('Mittens: bed deviation 0.67 mm, limit 0.5 (controlled measurement)');
    expect(notificationLine('en', 'printer_warning', 'Mittens', 'bed_out_of_level', quick)).toBe(
      'Mittens: bed deviation 1.20 mm, limit 1 (quick mesh)',
    );
    expect(
      notificationLine('uk', 'printer_warning', 'Mittens', 'bed_out_of_level', controlled),
    ).toBe('Mittens: відхилення столу 0,67 мм, межа 0,5 (контрольне вимірювання)');
    expect(notificationLine('uk', 'printer_warning', 'Mittens', 'bed_out_of_level', quick)).toBe(
      'Mittens: відхилення столу 1,20 мм, межа 1 (швидка сітка)',
    );
  });

  it('reads a warning without bed numbers as before', () => {
    expect(notificationLine('en', 'printer_warning', 'Mittens', 'driver_overheated', null)).toBe(
      'Mittens: a stepper driver overheated',
    );
  });

  it('names the printer for printer notifications', () => {
    expect(notificationLine('en', 'print_finished', 'Mittens')).toBe('Mittens: print finished');
  });

  it('words a rate-limited import without a printer, by whether a token was used', () => {
    expect(notificationLine('en', 'catalog_rate_limited', '', 'anonymous')).toBe(
      'Printer database: GitHub limited the import. A GitHub token raises the limit; someone who manages the farm settings can add one.',
    );
    expect(notificationLine('en', 'catalog_rate_limited', '', 'token')).toMatch(/even with/);
    expect(notificationLine('uk', 'catalog_rate_limited', '', 'anonymous')).toBe(
      'База принтерів: GitHub обмежив імпорт. Токен GitHub піднімає обмеження; його може додати той, хто керує налаштуваннями ферми.',
    );
  });
});

describe('closedSuffix', () => {
  it('says why a notification closed, in both languages, for every reason', () => {
    expect(
      CLOSE_REASONS.map((reason) => [closedSuffix('en', reason), closedSuffix('uk', reason)]),
    ).toEqual([
      ['✓ plate cleared', '✓ друк знято'],
      ['✓ a new print started', '✓ почався новий друк'],
      ['✓ checked', '✓ перевірено'],
      ['✓ back online', '✓ знову на зв’язку'],
      ['✓ warning cleared', '✓ попередження зникло'],
      ['✓ hold ended', '✓ заборона зняття закінчилася'],
      ['✓ print block ended', '✓ блокування друку закінчилося'],
      ['✓ print resumed', '✓ друк продовжено'],
      ['✓ spool replaced, print resumed', '✓ котушку замінено, друк продовжено'],
      ['✓ print ended', '✓ друк закінчився'],
      ['✓ print paused', '✓ друк на паузі'],
      ['✓ printer removed', '✓ принтер вилучено'],
      ['✓ printer archived', '✓ принтер в архіві'],
      ['✓ numbers entered', '✓ числа внесено'],
      ['✓ file linked or discarded', '✓ файл прив’язано або відкинуто'],
      ['✓ version looked at', '✓ версію переглянуто'],
      ['✓ sent again', '✓ надіслано ще раз'],
      ['✓ spool replaced', '✓ котушку замінено'],
      ['✓ same spool', '✓ котушка та сама'],
      ['✓ mode changed', '✓ режим змінено'],
      ['✓ switched again', '✓ перемкнуто знову'],
      ['✓ printer out of service', '✓ принтер не працює'],
      ['✓ reminded again', '✓ нагадано ще раз'],
      ['✓ key replaced', '✓ ключ замінено'],
      ['✓ key works', '✓ ключ працює'],
      ['✓ key rejected', '✓ ключ відхилено'],
      ['✓ connection removed', '✓ з’єднання вилучено'],
    ]);
  });

  it('still marks a reason from a newer server', () => {
    expect(closedSuffix('en', 'cat_moved_it')).toBe('✓');
  });
});
