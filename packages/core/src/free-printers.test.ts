import { describe, expect, it } from 'vitest';
import type { FarmAction } from './farm-action.ts';
import { type FreePrinterView, freePrinters } from './free-printers.ts';
import type { TechnicalState } from './printer.ts';

const at = (hhmm: string) => new Date(`2026-11-25T${hhmm}:00Z`);
const MIN = 60;

function view(
  name: string,
  state: TechnicalState = 'idle',
  extra: Partial<FreePrinterView> = {},
): FreePrinterView {
  return {
    id: name,
    name,
    state,
    mode: 'manual',
    needsCheck: null,
    location: { id: 'farm' },
    ...extra,
  };
}

let ids = 0;
function cleared(printer: string, hhmm: string, userId: string | null = 'bob'): FarmAction {
  ids += 1;
  return {
    id: `a${ids}`,
    kind: 'plate_cleared',
    printerId: printer,
    printerName: printer,
    locationId: 'farm',
    runId: null,
    userId,
    via: userId === null ? 'printer' : 'bot',
    at: at(hhmm),
  };
}

const options = {
  noticeS: 5 * MIN,
  toleranceS: 15 * MIN,
  blocked: new Set<string>(),
  aboutToStart: new Set<string>(),
};

const states = (groups: ReturnType<typeof freePrinters>) =>
  groups.map((group) => group.printers.map((printer) => [printer.id, printer.state]));

describe('freePrinters (notifications plan R18)', () => {
  const three = () => [
    cleared('Mittens', '21:38'),
    cleared('Socks', '21:38'),
    cleared('Tiger', '21:39'),
  ];
  const idle = [view('Mittens'), view('Socks'), view('Tiger')];

  it('Bob clears three plates at 21:38 and they are free five minutes after each clear', () => {
    expect(states(freePrinters(idle, three(), at('21:43'), options))).toEqual([
      [
        ['Mittens', 'free'],
        ['Socks', 'free'],
        ['Tiger', 'pending'],
      ],
    ]);
    const [group] = freePrinters(idle, three(), at('21:44'), options);
    expect(group).toMatchObject({
      locationId: 'farm',
      clearedAt: at('21:38'),
      clearedBy: ['bob'],
      done: false,
    });
    expect(group?.printers.map((printer) => printer.state)).toEqual(['free', 'free', 'free']);
  });

  it('a printer that started is started, and a group whose printers all started is done', () => {
    const views = [view('Mittens', 'printing'), view('Socks', 'heating'), view('Tiger')];
    const [group] = freePrinters(views, three(), at('21:44'), options);
    expect(group?.printers.map((printer) => printer.state)).toEqual(['started', 'started', 'free']);
    const [done] = freePrinters(
      [view('Mittens', 'printing'), view('Socks', 'printing'), view('Tiger', 'awaiting_clear')],
      three(),
      at('23:00'),
      options,
    );
    expect(done?.done).toBe(true);
  });

  it('a plate cleared again later means the printer printed in between', () => {
    const actions = [...three(), cleared('Mittens', '23:00')];
    const groups = freePrinters(idle, actions, at('23:10'), options);
    expect(states(groups)).toEqual([
      [
        ['Mittens', 'started'],
        ['Socks', 'free'],
        ['Tiger', 'free'],
      ],
      [['Mittens', 'free']],
    ]);
  });

  it('out of service, a latched check, a print block, offline and a start on its way are not free', () => {
    const views = [
      view('Mittens', 'idle', { mode: 'out_of_service' }),
      view('Socks', 'idle', { needsCheck: { reason: 'print_failed' } }),
      view('Tiger'),
      view('Luna', 'offline'),
      view('Ginger'),
    ];
    const actions = ['Mittens', 'Socks', 'Tiger', 'Luna', 'Ginger'].map((name) =>
      cleared(name, '21:38'),
    );
    const [group] = freePrinters(views, actions, at('21:50'), {
      ...options,
      blocked: new Set(['Tiger']),
      aboutToStart: new Set(['Ginger']),
    });
    expect(group?.printers.map((printer) => printer.state)).toEqual([
      'other',
      'other',
      'other',
      'other',
      'other',
    ]);
    expect(group?.done).toBe(true);
  });

  it('clears 20 minutes apart are two groups, and clears 10 minutes apart one', () => {
    const apart = [cleared('Mittens', '21:00'), cleared('Socks', '21:20')];
    expect(freePrinters(idle, apart, at('22:00'), options)).toHaveLength(2);
    const near = [
      cleared('Mittens', '21:00'),
      cleared('Socks', '21:10'),
      cleared('Tiger', '21:20'),
    ];
    expect(freePrinters(idle, near, at('22:00'), options)).toHaveLength(1);
  });

  it('names everyone who cleared, a clear from the printer names nobody', () => {
    const actions = [
      cleared('Mittens', '21:38', 'bob'),
      cleared('Socks', '21:39', null),
      cleared('Tiger', '21:40', 'ann'),
    ];
    expect(freePrinters(idle, actions, at('22:00'), options)[0]?.clearedBy).toEqual(['bob', 'ann']);
  });

  it('0 lists nothing, and only cleared plates count', () => {
    expect(freePrinters(idle, three(), at('22:00'), { ...options, noticeS: 0 })).toEqual([]);
    const checked = { ...cleared('Mittens', '21:38'), kind: 'check_confirmed' as const };
    expect(freePrinters(idle, [checked], at('22:00'), options)).toEqual([]);
  });
});
