import { describe, expect, it } from 'vitest';
import {
  blockAllowsMeasurement,
  blockedMs,
  blockedStretches,
  blocksOn,
  boundaries,
  firstFree,
  nextStretch,
  type PrinterChain,
  preheatAllowedAt,
  stretchAt,
} from './blocks.ts';
import type { BlockScope, BlockTiming, PrintBlock, PrintBlockPolicy } from './model.ts';

// Friday 6 November 2026; Paris is UTC+1 then.
const at = (iso: string) => new Date(iso);
const ZONES = { location: 'Europe/Paris', farm: 'Europe/Paris' };
const tiger: PrinterChain = { printerId: 'tiger', placeId: 'left-rack', locationId: 'home' };

const policy = (
  overrunMin: number,
  preheatBeforeEndMin: number,
  autoStartAfter: boolean,
  measurementsAllowed = false,
): PrintBlockPolicy => ({ overrunMin, preheatBeforeEndMin, autoStartAfter, measurementsAllowed });

const block = (
  id: string,
  scope: BlockScope,
  timing: BlockTiming,
  rules: PrintBlockPolicy,
  extra: Partial<PrintBlock> = {},
): PrintBlock => ({
  id,
  scope,
  note: id,
  timing,
  policy: rules,
  announce: { recipients: 'nobody', groupChats: false },
  setById: null,
  setBy: 'whiskers',
  createdAt: at('2026-11-01T00:00:00Z'),
  liftedAt: null,
  liftedBy: null,
  ...extra,
});

const daily = (from: string, to: string): BlockTiming => ({
  kind: 'weekly',
  stretches: ([1, 2, 3, 4, 5, 6, 7] as const).map((day) => ({ day, from, to })),
});
const once = (from: Date | null, until: Date | null): BlockTiming => ({
  kind: 'once',
  from,
  until,
});
const FAR = { kind: 'farm' } as const;
const OPEN = once(null, null);

describe('blocksOn', () => {
  it('takes the blocks on the printer chain that are not lifted', () => {
    const blocks = [
      block('farm', FAR, OPEN, policy(0, 0, false)),
      block('home', { kind: 'location', id: 'home' }, OPEN, policy(0, 0, false)),
      block('away', { kind: 'location', id: 'cattery' }, OPEN, policy(0, 0, false)),
      block('rack', { kind: 'place', id: 'left-rack' }, OPEN, policy(0, 0, false)),
      block('tiger', { kind: 'printer', id: 'tiger' }, OPEN, policy(0, 0, false)),
      block('luna', { kind: 'printer', id: 'luna' }, OPEN, policy(0, 0, false)),
      block('gone', FAR, OPEN, policy(0, 0, false), { liftedAt: at('2026-11-02T00:00:00Z') }),
    ];
    expect(blocksOn(tiger, blocks).map((found) => found.id)).toEqual([
      'farm',
      'home',
      'rack',
      'tiger',
    ]);
  });
});

describe('blockedStretches', () => {
  const night = block(
    'night',
    { kind: 'location', id: 'home' },
    daily('22:00', '07:00'),
    policy(0, 20, true, true),
  );

  it("the spec's 5.16 overlap makes one stretch with the strictest policy", () => {
    const cut = block(
      'cut',
      FAR,
      once(at('2026-11-06T05:00:00Z'), at('2026-11-06T07:00:00Z')),
      policy(30, 0, false, true),
    );
    const stretches = blockedStretches(
      tiger,
      [night, cut],
      ZONES,
      at('2026-11-05T12:00:00Z'),
      at('2026-11-06T12:00:00Z'),
    );
    expect(stretches).toEqual([
      {
        // Thursday 22:00 to Friday 08:00 in Paris.
        from: at('2026-11-05T21:00:00Z'),
        to: at('2026-11-06T07:00:00Z'),
        blockIds: ['night', 'cut'],
        notes: ['night', 'cut'],
        policy: policy(0, 0, false, true),
      },
    ]);
  });

  it('measurementsAllowed merges as "every window allows"', () => {
    const quiet = block(
      'quiet',
      { kind: 'place', id: 'left-rack' },
      once(at('2026-11-06T05:00:00Z'), at('2026-11-06T07:00:00Z')),
      policy(0, 20, true, false),
    );
    const [merged] = blockedStretches(
      tiger,
      [night, quiet],
      ZONES,
      at('2026-11-05T12:00:00Z'),
      at('2026-11-06T12:00:00Z'),
    );
    expect(merged?.policy.measurementsAllowed).toBe(false);
  });

  it("a weekly block on a location expands in that location's zone", () => {
    const [stretch] = blockedStretches(
      tiger,
      [night],
      { location: 'Asia/Tokyo', farm: 'Europe/Paris' },
      at('2026-11-05T14:00:00Z'),
      at('2026-11-05T23:59:00Z'),
    );
    // Thursday 22:00 in Tokyo (UTC+9) is 13:00 UTC.
    expect(stretch).toMatchObject({
      from: at('2026-11-05T13:00:00Z'),
      to: at('2026-11-05T22:00:00Z'),
    });
  });

  it('a farm block expands in the farm zone for every location', () => {
    const farmNight = block('farm-night', FAR, daily('22:00', '07:00'), policy(0, 0, true));
    const [stretch] = blockedStretches(
      tiger,
      [farmNight],
      { location: 'Asia/Tokyo', farm: 'Europe/Paris' },
      at('2026-11-05T12:00:00Z'),
      at('2026-11-06T12:00:00Z'),
    );
    expect(stretch).toMatchObject({
      from: at('2026-11-05T21:00:00Z'),
      to: at('2026-11-06T06:00:00Z'),
    });
  });

  it('a one-off block without an end lasts until lifted, from the start of the range', () => {
    const outage = block('outage', FAR, OPEN, policy(0, 0, false));
    expect(
      blockedStretches(
        tiger,
        [outage],
        ZONES,
        at('2026-11-06T10:00:00Z'),
        at('2026-11-07T10:00:00Z'),
      ),
    ).toEqual([
      expect.objectContaining({
        from: at('2026-11-06T10:00:00Z'),
        to: null,
        blockIds: ['outage'],
      }),
    ]);
  });

  it('touching windows merge, separate ones stay apart', () => {
    const window = (id: string, from: string, until: string) =>
      block(id, FAR, once(at(from), at(until)), policy(0, 0, true));
    const stretches = blockedStretches(
      tiger,
      [
        window('a', '2026-11-06T10:00:00Z', '2026-11-06T11:00:00Z'),
        window('b', '2026-11-06T11:00:00Z', '2026-11-06T12:00:00Z'),
        window('c', '2026-11-06T13:00:00Z', '2026-11-06T14:00:00Z'),
        // Ended before the range.
        window('d', '2026-11-05T13:00:00Z', '2026-11-05T14:00:00Z'),
      ],
      ZONES,
      at('2026-11-06T00:00:00Z'),
      at('2026-11-07T00:00:00Z'),
    );
    expect(stretches.map((stretch) => stretch.blockIds)).toEqual([['a', 'b'], ['c']]);
  });
});

describe('reading stretches', () => {
  const stretches = blockedStretches(
    tiger,
    [
      block(
        'night',
        FAR,
        once(at('2026-11-06T21:00:00Z'), at('2026-11-07T06:00:00Z')),
        policy(0, 10, true, true),
      ),
      block(
        'move',
        { kind: 'printer', id: 'tiger' },
        once(at('2026-11-07T13:00:00Z'), null),
        policy(0, 30, false),
      ),
    ],
    ZONES,
    at('2026-11-06T12:00:00Z'),
    at('2026-11-08T12:00:00Z'),
  );

  it('finds the stretch at a time and the next one', () => {
    expect(stretchAt(stretches, at('2026-11-06T20:59:00Z'))).toBeNull();
    expect(stretchAt(stretches, at('2026-11-06T21:00:00Z'))?.blockIds).toEqual(['night']);
    expect(stretchAt(stretches, at('2026-11-07T06:00:00Z'))).toBeNull();
    expect(stretchAt(stretches, at('2026-11-08T00:00:00Z'))?.blockIds).toEqual(['move']);
    expect(nextStretch(stretches, at('2026-11-07T06:00:00Z'))?.blockIds).toEqual(['move']);
    expect(nextStretch(stretches, at('2026-11-07T14:00:00Z'))).toBeNull();
  });

  it('knows the first free moment, or none under a block without an end', () => {
    expect(firstFree(stretches, at('2026-11-06T22:00:00Z'))).toEqual(at('2026-11-07T06:00:00Z'));
    expect(firstFree(stretches, at('2026-11-07T08:00:00Z'))).toEqual(at('2026-11-07T08:00:00Z'));
    expect(firstFree(stretches, at('2026-11-07T14:00:00Z'))).toBeNull();
  });

  it('counts blocked time in a span', () => {
    expect(blockedMs(stretches, at('2026-11-06T20:00:00Z'), at('2026-11-06T23:00:00Z'))).toBe(
      2 * 3_600_000,
    );
    expect(blockedMs(stretches, at('2026-11-07T12:00:00Z'), at('2026-11-07T15:00:00Z'))).toBe(
      2 * 3_600_000,
    );
  });

  it('allows pre-heat only in the last minutes of a window with an end', () => {
    expect(preheatAllowedAt(stretches, at('2026-11-06T20:00:00Z'))).toBe(true);
    expect(preheatAllowedAt(stretches, at('2026-11-07T05:49:00Z'))).toBe(false);
    expect(preheatAllowedAt(stretches, at('2026-11-07T05:50:00Z'))).toBe(true);
    expect(preheatAllowedAt(stretches, at('2026-11-08T00:00:00Z'))).toBe(false);
  });

  it('allows no pre-heat before the end of a window that waits for a confirmation', () => {
    // The planner waits for someone to confirm the start after it (spec 5.4), so heating may not
    // begin in its last minutes, whatever its lead says.
    const confirm = blockedStretches(
      tiger,
      [
        block(
          'quiet',
          FAR,
          once(at('2026-11-06T21:00:00Z'), at('2026-11-07T06:00:00Z')),
          policy(0, 10, false),
        ),
      ],
      ZONES,
      at('2026-11-06T12:00:00Z'),
      at('2026-11-08T12:00:00Z'),
    );
    expect(preheatAllowedAt(confirm, at('2026-11-07T05:55:00Z'))).toBe(false);
    expect(preheatAllowedAt(confirm, at('2026-11-07T06:00:00Z'))).toBe(true);
  });

  it('allows a measurement outside blocks and inside one that allows it', () => {
    expect(blockAllowsMeasurement(stretches, at('2026-11-06T20:00:00Z'))).toBe(true);
    expect(blockAllowsMeasurement(stretches, at('2026-11-06T22:00:00Z'))).toBe(true);
    expect(blockAllowsMeasurement(stretches, at('2026-11-08T00:00:00Z'))).toBe(false);
  });

  it('boundaries lists the pre-heat opening of a window that starts prints by itself', () => {
    expect(boundaries(stretches, at('2026-11-06T12:00:00Z'), at('2026-11-08T12:00:00Z'))).toEqual([
      at('2026-11-06T21:00:00Z'),
      at('2026-11-07T05:50:00Z'),
      at('2026-11-07T06:00:00Z'),
      at('2026-11-07T13:00:00Z'),
    ]);
  });
});
