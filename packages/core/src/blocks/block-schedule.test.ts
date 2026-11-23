import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeClock } from '../clock.ts';
import { BlockSchedule } from './block-schedule.ts';
import type { PrinterChain } from './blocks.ts';
import type { PrintBlock, PrintBlockPolicy } from './model.ts';

const at = (iso: string) => new Date(iso);
const policy = (preheatBeforeEndMin: number, measurementsAllowed: boolean): PrintBlockPolicy => ({
  overrunMin: 0,
  preheatBeforeEndMin,
  autoStartAfter: true,
  measurementsAllowed,
});

const night = (extra: Partial<PrintBlock> = {}): PrintBlock => ({
  id: 'night',
  scope: { kind: 'place', id: 'left-rack' },
  note: 'neighbours sleep',
  timing: { kind: 'once', from: at('2026-11-06T21:00:00Z'), until: at('2026-11-07T06:00:00Z') },
  policy: policy(10, false),
  announce: { recipients: 'nobody', groupChats: false },
  setById: null,
  setBy: 'whiskers',
  createdAt: at('2026-11-01T00:00:00Z'),
  liftedAt: null,
  liftedBy: null,
  ...extra,
});

const chains: PrinterChain[] = [
  { printerId: 'tiger', placeId: 'left-rack', locationId: 'farm' },
  { printerId: 'luna', placeId: 'cabinet', locationId: 'farm' },
];

function setup(start: string, blocks: PrintBlock[] = [night()]) {
  const clock = new FakeClock(at(start));
  let current = blocks;
  const schedule = new BlockSchedule({
    clock,
    blocks: () => current,
    chains: () => chains,
    zones: () => ({ byLocation: { farm: 'Europe/Paris' }, farm: 'Europe/Paris' }),
    blockMargin: () => ({ share: 0.05, minS: 600 }),
  });
  const heard: Array<string | null> = [];
  schedule.onChange((printerId) => heard.push(printerId));
  return {
    clock,
    schedule,
    heard,
    setBlocks: (next: PrintBlock[]) => {
      current = next;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('BlockSchedule', () => {
  describe('every printer at once', () => {
    function counted(blocks: PrintBlock[]) {
      const chainsRead = vi.fn(() => chains);
      const schedule = new BlockSchedule({
        clock: new FakeClock(at('2026-11-06T20:00:00Z')),
        blocks: () => blocks,
        chains: chainsRead,
        zones: () => ({ byLocation: { farm: 'Europe/Paris' }, farm: 'Europe/Paris' }),
        blockMargin: () => ({ share: 0.05, minS: 600 }),
      });
      return { schedule, chainsRead };
    }
    const from = at('2026-11-06T20:00:00Z');
    const to = at('2026-11-08T20:00:00Z');

    it('reads where the printers stand once and leaves out those without a stretch', () => {
      const { schedule, chainsRead } = counted([night()]);
      const stretches = schedule.stretchesByPrinter(from, to);
      expect(chainsRead).toHaveBeenCalledTimes(1);
      expect([...stretches.keys()]).toEqual(['tiger']);
      expect(stretches.get('tiger')).toEqual(schedule.stretches('tiger', from, to));
    });

    it('works the stretches out once for printers under the same blocks in the same zone', () => {
      const weekly = night({
        id: 'weekly',
        scope: { kind: 'farm' },
        timing: { kind: 'weekly', stretches: [{ day: 5, from: '22:00', to: '07:00' }] },
      });
      const { schedule } = counted([weekly, night()]);
      const stretches = schedule.stretchesByPrinter(from, to);
      const luna = schedule.stretches('luna', from, to);
      expect(luna).not.toEqual([]);
      expect(stretches.get('luna')).toEqual(luna);
      expect(stretches.get('tiger')).toEqual(schedule.stretches('tiger', from, to));
      expect(stretches.get('tiger')).not.toEqual(luna);

      const { schedule: farmWide } = counted([weekly]);
      const shared = farmWide.stretchesByPrinter(from, to);
      expect(shared.get('tiger')).toBe(shared.get('luna'));
    });

    it('does not look at the printers while no block is open', () => {
      const { schedule, chainsRead } = counted([]);
      expect(schedule.stretchesByPrinter(from, to)).toEqual(new Map());
      expect(schedule.stretches('tiger', from, to)).toEqual([]);
      expect(chainsRead).not.toHaveBeenCalled();
    });
  });

  it('says what a printer may do at a moment', () => {
    const { schedule } = setup('2026-11-06T12:00:00Z');
    expect(schedule.at('tiger', at('2026-11-06T22:00:00Z'))).toEqual({
      measurementsAllowed: false,
      preheatAllowed: false,
      blocking: [{ id: 'night', note: 'neighbours sleep', endsAt: at('2026-11-07T06:00:00Z') }],
    });
    expect(schedule.at('tiger', at('2026-11-07T05:55:00Z')).preheatAllowed).toBe(true);
    expect(schedule.at('luna', at('2026-11-06T22:00:00Z'))).toEqual({
      measurementsAllowed: true,
      preheatAllowed: true,
      blocking: [],
    });
  });

  it('a window beginning fires onChange for the covered printers', () => {
    const { clock, schedule, heard } = setup('2026-11-06T20:50:00Z');
    schedule.tick();
    expect(heard).toEqual([]);
    clock.advance(15 * 60_000);
    schedule.tick();
    expect(heard).toEqual(['tiger']);
    clock.advance(60_000);
    schedule.tick();
    expect(heard).toEqual(['tiger']);
  });

  it('fires again when pre-heat opens and when the window ends', () => {
    const { clock, schedule, heard } = setup('2026-11-07T05:40:00Z');
    clock.set(at('2026-11-07T05:51:00Z'));
    schedule.tick();
    clock.set(at('2026-11-07T06:01:00Z'));
    schedule.tick();
    expect(heard).toEqual(['tiger', 'tiger']);
  });

  it('nextBoundary names the pre-heat opening', () => {
    const { schedule } = setup('2026-11-06T12:00:00Z');
    expect(schedule.nextBoundary(at('2026-11-06T12:00:00Z'))).toEqual(at('2026-11-06T21:00:00Z'));
    expect(schedule.nextBoundary(at('2026-11-06T21:00:00Z'))).toEqual(at('2026-11-07T05:50:00Z'));
    expect(schedule.nextBoundary(at('2026-11-07T05:50:00Z'))).toEqual(at('2026-11-07T06:00:00Z'));
    expect(schedule.nextBoundary(at('2026-11-07T06:00:00Z'))).toBeNull();
  });

  it('measurementFits applies the margin', () => {
    const { schedule } = setup('2026-11-06T12:00:00Z');
    // 35 minutes need the larger of 5% and 10 minutes after them before the block at 21:00.
    expect(
      schedule.measurementFits('tiger', at('2026-11-06T20:15:00Z'), at('2026-11-06T20:50:00Z')),
    ).toBe(true);
    expect(
      schedule.measurementFits('tiger', at('2026-11-06T20:16:00Z'), at('2026-11-06T20:51:00Z')),
    ).toBe(false);
    expect(
      schedule.measurementFits('tiger', at('2026-11-07T06:00:00Z'), at('2026-11-07T06:35:00Z')),
    ).toBe(true);
    expect(
      schedule.measurementFits('luna', at('2026-11-06T22:00:00Z'), at('2026-11-06T22:35:00Z')),
    ).toBe(true);
  });

  it('printFits keeps the margin before a block’s start plus its overrun', () => {
    const overrun = night({ policy: { ...policy(10, false), overrunMin: 30 } });
    const { schedule } = setup('2026-11-06T12:00:00Z', [overrun]);
    // A print of two hours keeps the larger of 5% (6 min) and 10 minutes before 21:30.
    expect(
      schedule.printFits('tiger', at('2026-11-06T19:20:00Z'), at('2026-11-06T21:20:00Z')),
    ).toBe(true);
    expect(
      schedule.printFits('tiger', at('2026-11-06T19:21:00Z'), at('2026-11-06T21:21:00Z')),
    ).toBe(false);
    expect(schedule.printFits('luna', at('2026-11-06T19:21:00Z'), at('2026-11-06T21:21:00Z'))).toBe(
      true,
    );
  });

  it('printFits refuses a start inside a block, even one that lets pre-heat begin', () => {
    const { schedule } = setup('2026-11-06T12:00:00Z');
    expect(
      schedule.printFits('tiger', at('2026-11-07T05:55:00Z'), at('2026-11-07T07:00:00Z')),
    ).toBe(false);
    expect(
      schedule.printFits('tiger', at('2026-11-07T06:00:00Z'), at('2026-11-07T07:00:00Z')),
    ).toBe(true);
  });

  it('a lifted block fires onChange', () => {
    const { schedule, heard, setBlocks } = setup('2026-11-06T22:00:00Z');
    setBlocks([night({ liftedAt: at('2026-11-06T22:00:00Z'), liftedBy: 'whiskers' })]);
    schedule.refresh();
    expect(heard).toEqual([null]);
    expect(schedule.at('tiger', at('2026-11-06T22:00:00Z')).blocking).toEqual([]);
  });

  it('runs its own timer at the next boundary once started', () => {
    vi.useFakeTimers();
    const { clock, schedule, heard } = setup('2026-11-06T20:59:00Z');
    schedule.start();
    clock.advance(60_000);
    vi.advanceTimersByTime(60_000);
    expect(heard).toEqual(['tiger']);
    schedule.stop();
  });
});
