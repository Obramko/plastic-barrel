import { describe, expect, it } from 'vitest';
import { at, input, printer, queue, row } from './fixtures.ts';
import type { ConfirmReason } from './model.ts';
import { waitingPlates } from './waiting-plates.ts';

/** A printer whose filament needs a person for these plates. */
const asking = (name: string, plates: string[], reason: ConfirmReason = 'filament_unmapped') =>
  printer(name, {
    queueIds: ['Day'],
    confirms: (_row, plateId) => (plates.includes(plateId) ? [reason] : []),
  });
const WAND = 'Wand handles x10';
const CLIPS = 'Feather clips x24';

describe('the plates that wait for a person to settle their filament (rethink spec 6.5b)', () => {
  it('names the row, the plate and the printers it could print on', () => {
    const unknown = row('Day', [WAND], 10);
    const day = queue('Day', [unknown, row('Day', [CLIPS], 24)]);
    const printers = [asking('Whiskers', [WAND]), asking('Mittens', [WAND], 'filament_not_linked')];
    expect(waitingPlates(printers, input(at('10:00'), printers, [day]))).toEqual([
      {
        queueId: 'Day',
        rowId: unknown.id,
        plateId: WAND,
        versionId: `${WAND}-v1`,
        printers: [
          { printerId: 'whiskers', reasons: ['filament_unmapped'] },
          { printerId: 'mittens', reasons: ['filament_not_linked'] },
        ],
      },
    ]);
  });

  it('leaves out a row another printer or another variant prints without a person', () => {
    const day = queue('Day', [row('Day', [WAND], 10)]);
    const both = [asking('Whiskers', [WAND]), asking('Mittens', [])];
    expect(waitingPlates(both, input(at('10:00'), both, [day]))).toEqual([]);
    const variants = queue('Day', [row('Day', [WAND, 'Wand handles x6'], 10)]);
    const one = [asking('Whiskers', [WAND])];
    expect(waitingPlates(one, input(at('10:00'), one, [variants]))).toEqual([]);
  });

  it('leaves out what is done, paused, cancelled, or does not fit any of the printers', () => {
    const paused = row('Day', [WAND], 10);
    const rows = [
      row('Day', [WAND], 10, { done: true }),
      row('Day', [WAND], 0),
      row('Day', [WAND], 10, { orderId: 'cancelled' }),
      row('Day', ['Wand handles x8 (Kitten)'], 8),
      paused,
    ];
    const printers = [asking('Whiskers', [WAND, 'Wand handles x8 (Kitten)'])];
    const farm = {
      ...input(at('10:00'), printers, [queue('Day', rows)]),
      orders: new Map([['cancelled', 'cancelled' as const]]),
      paused: {
        queues: new Map(),
        rows: new Map([[paused.id, null]]),
        parts: new Map(),
        products: new Map(),
      },
    };
    expect(waitingPlates(printers, farm)).toEqual([]);
    const refuses = [{ ...asking('Whiskers', [WAND]), takes: () => false }];
    const day = queue('Day', [row('Day', [WAND], 10)]);
    expect(waitingPlates(refuses, input(at('10:00'), refuses, [day]))).toEqual([]);
  });

  it('names a plate that waits for its conditions too, so its filament is settled in time', () => {
    const night = queue('Day', [row('Day', [WAND], 10)], { ends: 'away' });
    const printers = [asking('Whiskers', [WAND])];
    expect(waitingPlates(printers, input(at('09:00'), printers, [night]))).toHaveLength(1);
  });
});
