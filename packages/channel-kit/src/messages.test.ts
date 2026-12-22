import { describe, expect, it } from 'vitest';
import {
  connectText,
  doneNote,
  nextVisitsText,
  notificationLine,
  notificationLink,
  statusText,
  text,
} from './messages.ts';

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

describe('notificationLink', () => {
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
