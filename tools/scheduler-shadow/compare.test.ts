import type { LoggedDecision } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { compareStarts, type RealStart, renderReport } from './compare.ts';

const at = (time: string) => new Date(`2026-11-15T${time}Z`);

function start(changes: Partial<RealStart> = {}): RealStart {
  return {
    runId: 'run-1',
    printerId: 'luna',
    printerName: 'Luna',
    at: at('10:20:00'),
    source: 'manager',
    startedBy: 'u-whiskers',
    plateId: 'wand-handles',
    versionId: 'wand-handles-v1',
    ...changes,
  };
}

function entry(changes: Partial<LoggedDecision> = {}): LoggedDecision {
  return {
    printerId: 'luna',
    decidedAt: at('10:00:00'),
    mode: 'shadow',
    kind: 'start',
    reason: 'priority',
    plateId: 'wand-handles',
    versionId: 'wand-handles-v1',
    orderId: 'cat-wands',
    heatAt: at('10:00:00'),
    printAt: at('10:10:00'),
    endsAt: at('12:10:00'),
    awaitsConfirmation: false,
    explanation: ['Luna: Wand handles x4 (Cat wands, priority 1.1), pre-heat at 10:00'],
    ...changes,
  };
}

const none = (reason: string, decidedAt: Date, mode: LoggedDecision['mode'] = 'shadow') =>
  entry({
    decidedAt,
    mode,
    kind: 'none',
    reason,
    plateId: null,
    versionId: null,
    orderId: null,
    heatAt: null,
    printAt: null,
    endsAt: null,
    explanation: [],
  });

describe('compareStarts', () => {
  it('takes the last decision at or before the start, and how late the person was', () => {
    const [row] = compareStarts(
      [start()],
      [
        entry({ decidedAt: at('08:00:00'), plateId: 'laser-mice' }),
        entry(),
        none('busy', at('10:21:00')),
      ],
    );
    expect(row).toMatchObject({ verdict: 'same_plate', lateS: 20 * 60 });
    expect(row?.engine?.decidedAt).toEqual(at('10:00:00'));
  });

  it('tells another plate, a wait, a skipped printer, a scheduler that was off and no record', () => {
    const compared = compareStarts(
      [
        start({ runId: 'a', printerId: 'luna' }),
        start({ runId: 'b', printerId: 'tiger', printerName: 'Tiger' }),
        start({ runId: 'c', printerId: 'socks', printerName: 'Socks' }),
        start({ runId: 'd', printerId: 'nala', printerName: 'Nala' }),
        start({ runId: 'e', printerId: 'ginger', printerName: 'Ginger' }),
      ],
      [
        entry({ plateId: 'laser-mice' }),
        entry({
          printerId: 'tiger',
          kind: 'wait',
          reason: 'no_demand',
          plateId: null,
          heatAt: null,
        }),
        { ...none('not_cleared', at('10:00:00')), printerId: 'socks' },
        { ...none('off', at('09:00:00'), 'off'), printerId: 'nala' },
      ],
    );
    expect(compared.map((row) => [row.start.runId, row.verdict])).toEqual([
      ['a', 'other_plate'],
      ['b', 'engine_waited'],
      ['c', 'engine_skipped'],
      ['d', 'engine_off'],
      ['e', 'no_record'],
    ]);
    expect(compared[1]?.lateS).toBeNull();
  });

  it('an external file is never the same plate', () => {
    const [row] = compareStarts([start({ plateId: null, versionId: null })], [entry()]);
    expect(row?.verdict).toBe('other_plate');
  });
});

describe('renderReport', () => {
  it('writes a summary and a row per start with names in place of ids', () => {
    const report = renderReport(
      compareStarts(
        [
          start(),
          start({
            runId: 'r2',
            printerId: 'tiger',
            printerName: 'Tiger',
            startedBy: null,
            source: 'printer',
          }),
        ],
        [entry()],
      ),
      {
        plates: new Map([['wand-handles', 'Wand handles x4']]),
        orders: new Map([['cat-wands', 'Cat wands']]),
        users: new Map([['u-whiskers', 'whiskers']]),
      },
      (time) => time.toISOString().slice(0, 16).replace('T', ' '),
      { from: at('00:00:00'), to: at('23:59:00') },
    );
    expect(report).toContain('Starts from 2026-11-15 00:00 to 2026-11-15 23:59: 2.');
    expect(report).toContain('| same plate | 1 |');
    expect(report).toContain('| no record | 1 |');
    expect(report).toContain('median 20 min after its pre-heat time');
    expect(report).toContain(
      '| 2026-11-15 10:20 | Luna | Wand handles x4 | whiskers | same plate (start: priority) | Wand handles x4 | Cat wands | 2026-11-15 10:00 | 20 min | 2026-11-15 10:00 |',
    );
    expect(report).toContain(
      '| 2026-11-15 10:20 | Tiger | Wand handles x4 | printer | no record |',
    );
  });
});
