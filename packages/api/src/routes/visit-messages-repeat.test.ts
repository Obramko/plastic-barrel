import { describe, expect, it } from 'vitest';
import type { RepeatOutlook } from '../repeat.ts';
import type { StartRunout } from '../spool-runout.ts';
import { repeatLinesOf } from './visit-messages.ts';

const at = (time: string) => new Date(`2026-11-25T${time}:00Z`);

function runout(overrides: Partial<StartRunout> = {}): StartRunout {
  return {
    slot: 0,
    from: at('20:50'),
    to: at('21:20'),
    untilEnd: false,
    advice: 'change_now',
    idleS: 40_000,
    swapAt: new Date('2026-11-26T08:00:00Z'),
    ...overrides,
  };
}

const printers = [
  { id: 'mittens', name: 'Mittens', action: 'clear' as const },
  { id: 'tiger', name: 'Tiger', action: 'clear' as const },
  { id: 'luna', name: 'Luna', action: 'clear' as const },
  { id: 'socks', name: 'Socks', action: 'spool_change' as const },
];

describe('where a repeat will not work, in a visit message (notifications design 5.6)', () => {
  it('names a printer with no known spool and one whose order refuses the colour', () => {
    const outlooks = new Map<string, RepeatOutlook | null>([
      ['mittens', { obstacles: [], runouts: [] }],
      [
        'tiger',
        {
          obstacles: ['spool_unknown'],
          tools: [{ tool: 1, reasons: ['spool_unknown'] }],
          runouts: [],
        },
      ],
      ['luna', { obstacles: ['colour_refused', 'no_version'], runouts: [] }],
    ]);
    expect(repeatLinesOf(printers, outlooks).repeatObstacles).toEqual([
      {
        printer: { id: 'tiger', name: 'Tiger' },
        reasons: ['spool_unknown'],
        tools: [{ tool: 1, reasons: ['spool_unknown'] }],
      },
      { printer: { id: 'luna', name: 'Luna' }, reasons: ['colour_refused', 'no_version'] },
    ]);
  });

  it('gives Luna, whose spool may run short, the advice with when it stops and how long it waits', () => {
    const outlooks = new Map<string, RepeatOutlook | null>([
      ['luna', { obstacles: [], runouts: [runout()] }],
    ]);
    expect(repeatLinesOf(printers, outlooks)).toEqual({
      repeatObstacles: [],
      runoutAdvice: [
        {
          printer: { id: 'luna', name: 'Luna' },
          advice: 'change_now',
          from: at('20:50'),
          to: at('21:20'),
          waitsUntil: new Date('2026-11-26T08:00:00Z'),
        },
      ],
    });
  });

  it('a printer stops at its earliest runout, and any change first makes it change first', () => {
    const outlooks = new Map<string, RepeatOutlook | null>([
      [
        'tiger',
        {
          obstacles: [],
          runouts: [
            runout({ slot: 1, from: at('22:00'), to: at('22:30') }),
            runout({ slot: 0, from: at('21:00'), to: at('21:40'), advice: 'leave_it' }),
          ],
        },
      ],
      ['luna', { obstacles: [], runouts: [runout({ advice: 'none' })] }],
    ]);
    expect(repeatLinesOf(printers, outlooks).runoutAdvice).toEqual([
      {
        printer: { id: 'tiger', name: 'Tiger' },
        advice: 'change_now',
        from: at('21:00'),
        to: at('21:40'),
        waitsUntil: new Date('2026-11-26T08:00:00Z'),
      },
    ]);
  });

  it('a printer that waits for a spool, not a clear, is never asked about a repeat', () => {
    const outlooks = new Map<string, RepeatOutlook | null>([
      ['socks', { obstacles: ['spool_unknown'], runouts: [runout()] }],
    ]);
    expect(repeatLinesOf(printers, outlooks)).toEqual({ repeatObstacles: [], runoutAdvice: [] });
  });
});
