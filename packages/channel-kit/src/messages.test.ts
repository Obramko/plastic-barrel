import { CLOSE_REASONS, type NotificationKind } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import {
  closedSuffix,
  connectText,
  doneNote,
  nextVisitsText,
  notificationLine,
  notificationLink,
  statusText,
  text,
} from './messages.ts';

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
  spool_replaced_question: true,
  spool_replaced_refused: true,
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

  it('says which one-off file waits to be printed, and links to printing it once', () => {
    const oneOff = { ...WAITING, uploadId: 'u7', fileName: 'Keychain cat.gcode', reasons: [] };
    expect(notificationLine('en', 'one_off_waiting', '', null, null, oneOff)).toBe(
      'Keychain cat.gcode waits to be printed once',
    );
    expect(notificationLine('uk', 'one_off_waiting', '', null, null, oneOff)).toBe(
      'Keychain cat.gcode чекає на разовий друк',
    );
    expect(notificationLine('en', 'one_off_waiting', '')).toBe(
      'A one-off file waits to be printed.',
    );
    expect(notificationLine('uk', 'one_off_waiting', '')).toBe('Разовий файл чекає на друк.');
    const web = 'https://farm.example.cat';
    expect(
      notificationLink(web, { kind: 'one_off_waiting', printerId: null, upload: oneOff }),
    ).toBe(`${web}/plates?printOnce=u7`);
    expect(
      notificationLink(web, { kind: 'spool_replaced_refused', printerId: 'p1', upload: null }),
    ).toBe(`${web}/printers/p1`);
    expect(
      notificationLink(web, { kind: 'repeat_not_started', printerId: 'p1', upload: null }),
    ).toBe(`${web}/printers/p1`);
    expect(notificationLink(web, { kind: 'upload_waiting', printerId: null, upload: oneOff })).toBe(
      null,
    );
    expect(
      notificationLink(undefined, { kind: 'one_off_waiting', printerId: null, upload: oneOff }),
    ).toBe(null);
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

describe('on-my-way texts', () => {
  it('tells someone without the right to clear plates why they cannot answer', () => {
    expect(text('en').cannotOperate).toBe('Your account cannot clear plates or confirm checks.');
    expect(text('uk').cannotOperate).toBe(
      'Ваш акаунт не має права знімати друк і підтверджувати перевірки.',
    );
  });
});

describe('nextVisitsText', () => {
  const now = '2026-10-27T21:30:00.000Z';
  const visit = (at: string, people: string[], printers: string[]) => ({ at, people, printers });

  it('lists the next three visits of today and tomorrow, with who is expected and what they clear', () => {
    const visits = [
      visit('2026-10-28T09:00:00.000Z', [], ['Oscar']),
      visit('2026-10-27T23:10:00.000Z', ['Whiskers', 'Socks'], ['Tiger']),
      visit('2026-10-27T21:20:00.000Z', ['Whiskers'], ['Luna', 'Mittens']),
      visit('2026-10-28T15:00:00.000Z', ['Socks'], ['Nala']),
    ];
    expect(nextVisitsText('en', 'UTC', visits, now)).toBe(
      'Next visits:\nnow (Whiskers): Luna and Mittens\n23:10 (Whiskers and Socks): Tiger\ntomorrow 09:00: Oscar',
    );
    expect(nextVisitsText('uk', 'UTC', visits, now)).toBe(
      'Наступні обходи:\nзараз (Whiskers): Luna і Mittens\n23:10 (Whiskers і Socks): Tiger\nзавтра 09:00: Oscar',
    );
  });

  it('tells today from tomorrow in the chat’s time zone and leaves out later days', () => {
    const visits = [
      visit('2026-10-27T22:30:00.000Z', [], ['Luna']),
      visit('2026-10-28T22:30:00.000Z', [], ['Tiger']),
    ];
    expect(nextVisitsText('en', 'Etc/GMT-2', visits, now)).toBe(
      'Next visits:\ntomorrow 00:30: Luna',
    );
  });

  it('says in one line that there are none, or that a clearing hold calls them off', () => {
    const later = [visit('2026-10-30T09:00:00.000Z', [], ['Luna'])];
    expect(nextVisitsText('en', 'UTC', later, now)).toBe('Next visits: none today or tomorrow');
    expect(nextVisitsText('uk', 'UTC', [], now)).toBe('Наступні обходи: сьогодні й завтра немає');
    const soon = [visit('2026-10-27T23:00:00.000Z', [], ['Luna'])];
    expect(nextVisitsText('en', 'UTC', soon, now, true)).toBe(
      'Next visits: none while clearing is on hold',
    );
    expect(nextVisitsText('uk', 'UTC', soon, now, true)).toBe(
      'Наступні обходи: немає, поки діє заборона зняття',
    );
  });
});

describe('statusText', () => {
  const now = '2026-10-27T21:30:00.000Z';
  const printer = (state: string, coolingUntil: string | null = null) => ({
    state,
    needsCheck: null,
    coolingUntil,
  });

  it('opens with automatic starts, on or off, and without a line when the mode is unknown', () => {
    const printers = [printer('printing')];
    expect(statusText('en', 'UTC', printers, now, 'on')).toBe(
      'Auto starts: on\nPrinters: printing 1',
    );
    expect(statusText('uk', 'UTC', printers, now, 'on')).toBe(
      'Автозапуск: увімкнено\nПринтери: друкують 1',
    );
    expect(statusText('en', 'UTC', printers, now, 'off')).toBe(
      'Auto starts: off\nPrinters: printing 1',
    );
    expect(statusText('uk', 'UTC', printers, now, 'off')).toBe(
      'Автозапуск: вимкнено\nПринтери: друкують 1',
    );
    expect(statusText('en', 'UTC', printers, now)).toBe('Printers: printing 1');
  });

  it('counts a printer out of service apart, whatever its plate or state', () => {
    const printers = [
      printer('printing'),
      { ...printer('awaiting_clear'), mode: 'out_of_service' },
      { ...printer('awaiting_clear', '2026-10-27T21:55:00.000Z'), mode: 'out_of_service' },
      { ...printer('error'), needsCheck: { reason: 'klipper_error' }, mode: 'out_of_service' },
    ];
    expect(statusText('en', 'UTC', printers, now)).toBe('Printers: printing 1, out of service 3');
    expect(statusText('uk', 'UTC', printers, now)).toBe('Принтери: друкують 1, не працюють 3');
  });

  it('counts a free printer waiting for its start apart from idle ones', () => {
    const printers = [
      printer('printing'),
      { ...printer('idle'), waitsToStart: true },
      printer('idle'),
    ];
    expect(statusText('en', 'UTC', printers, now)).toBe(
      'Printers: printing 1, waiting to start 1, idle 1',
    );
    expect(statusText('uk', 'UTC', printers, now)).toBe(
      'Принтери: друкують 1, чекають старту 1, вільні 1',
    );
  });

  it('counts cooling plates apart from those waiting to be cleared', () => {
    const printers = [
      printer('printing'),
      printer('awaiting_clear'),
      printer('awaiting_clear', '2026-10-27T21:55:00.000Z'),
    ];
    expect(statusText('en', 'UTC', printers, now)).toBe(
      'Printers: printing 1, waiting to be cleared 1, cooling 1 (ready at 21:55)',
    );
    expect(statusText('uk', 'UTC', printers, now)).toBe(
      'Принтери: друкують 1, чекають зняття 1, остигає 1 (можна зняти о 21:55)',
    );
  });

  it('gives the earliest end of cooling for several plates, with the plural', () => {
    const printers = [
      printer('awaiting_clear', '2026-10-27T22:10:00.000Z'),
      printer('awaiting_clear', '2026-10-27T21:55:00.000Z'),
    ];
    expect(statusText('en', 'UTC', printers, now)).toBe(
      'Printers: cooling 2 (the first ready at 21:55)',
    );
    expect(statusText('uk', 'UTC', printers, now)).toBe(
      'Принтери: остигають 2 (перший можна зняти о 21:55)',
    );
    const five = Array.from({ length: 5 }, () =>
      printer('awaiting_clear', '2026-10-27T21:55:00.000Z'),
    );
    expect(statusText('uk', 'UTC', five, now)).toBe(
      'Принтери: остигають 5 (перший можна зняти о 21:55)',
    );
  });

  it('counts a plate whose cooling is over as waiting to be cleared', () => {
    const printers = [printer('awaiting_clear', '2026-10-27T21:00:00.000Z')];
    expect(statusText('en', 'UTC', printers, now)).toBe('Printers: waiting to be cleared 1');
  });

  it('writes the end of cooling in the chat’s time zone', () => {
    const printers = [printer('awaiting_clear', '2026-10-27T21:55:00.000Z')];
    expect(statusText('uk', 'Etc/GMT-2', printers, now)).toBe(
      'Принтери: остигає 1 (можна зняти о 23:55)',
    );
  });

  it('counts heat with no print behind it apart from heating for a print', () => {
    const printers = [printer('heating'), { ...printer('heating'), strayHeat: true }];
    expect(statusText('en', 'UTC', printers, now)).toBe(
      'Printers: heating 1, heating with no print 1',
    );
    expect(statusText('uk', 'UTC', printers, now)).toBe(
      'Принтери: гріються 1, гріються без друку 1',
    );
  });

  it('counts a bed measurement apart from heat for a print and from stray heat', () => {
    const printers = [
      printer('heating'),
      { ...printer('heating'), strayHeat: true, measuring: true },
      { ...printer('idle'), measuring: true },
      { ...printer('offline'), measuring: true },
    ];
    expect(statusText('en', 'UTC', printers, now)).toBe(
      'Printers: heating 1, measuring the bed 2, offline 1',
    );
    expect(statusText('uk', 'UTC', printers, now)).toBe(
      'Принтери: гріються 1, вимірюють стіл 2, офлайн 1',
    );
  });

  it('adds the printers that need a check', () => {
    const printers = [
      { state: 'idle', needsCheck: { reason: 'print_failed' }, coolingUntil: null },
    ];
    expect(statusText('en', 'UTC', printers, now)).toBe('Printers: idle 1, 1 need a check');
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
      ['✓ print ended', '✓ друк закінчився'],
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

describe('the words for rejects', () => {
  it('are the same in Ukrainian as on the web and in the service files', () => {
    const uk = text('uk');
    expect(uk.allRejectedButton).toBe('Усе в брак');
    expect(uk.someRejectedButton).toBe('Частковий брак');
    expect(uk.tooManyParts).toContain('«Усе в брак» чи «Частковий брак»');
    expect(doneNote('uk', 'all_rejected', 'Мурка')).toBe('знято: Мурка, усе в брак');
    expect(doneNote('uk', 'some_rejected', 'Мурка')).toBe('знято: Мурка, частковий брак');
  });
});

describe('connectText', () => {
  it('names the printers whose notifications will come, with the language’s list', () => {
    expect(connectText('en').linked(['Luna', 'Mittens', 'Tiger'])).toBe(
      'Done. Notifications for Luna, Mittens and Tiger will come here.',
    );
    expect(connectText('uk').linked(['Luna', 'Mittens', 'Tiger'])).toBe(
      'Готово. Сповіщення щодо Luna, Mittens і Tiger приходитимуть сюди.',
    );
  });

  it('counts the printers past six and says nothing of printers when none are seen', () => {
    const names = ['Luna', 'Mittens', 'Tiger', 'Nala', 'Simba', 'Felix', 'Oscar', 'Pixel'];
    expect(connectText('en').linked(names)).toBe(
      'Done. Notifications for Luna, Mittens, Tiger, Nala, Simba, Felix and 2 more will come here.',
    );
    expect(connectText('uk').linked(names)).toBe(
      'Готово. Сповіщення щодо Luna, Mittens, Tiger, Nala, Simba, Felix і ще 2 приходитимуть сюди.',
    );
    expect(connectText('en').linked([])).toBe('Done. Notifications will come here.');
    expect(connectText('uk').linked([])).toBe('Готово. Сповіщення приходитимуть сюди.');
  });
});
