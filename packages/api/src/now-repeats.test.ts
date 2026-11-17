import { FakeClock, type FarmNotification, type NotificationRepeat } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { NowRepeats } from './now-repeats.ts';

const MIN = 60_000;
const RAISED = new Date('2026-11-17T09:00:00Z');

function notification(overrides: Partial<FarmNotification> = {}): FarmNotification {
  return {
    id: 'n-tiger',
    kind: 'print_paused',
    printerId: 'tiger',
    printerName: 'Tiger',
    reason: 'runout',
    hold: null,
    bed: null,
    blockId: null,
    recipientIds: null,
    toGroupChats: true,
    toPrivateChats: true,
    privateChatIds: ['u-ann', 'u-boss'],
    shelf: 'now',
    held: false,
    deliverAt: null,
    createdAt: RAISED,
    closedAt: null,
    closedReason: null,
    ...overrides,
  };
}

function setup(open: FarmNotification[], onSite: string[] = ['u-ann']) {
  const clock = new FakeClock(RAISED);
  const repeats: NotificationRepeat[] = [];
  const repeater = new NowRepeats({
    clock,
    open: async () => open,
    locationOf: (printerId) => (printerId === 'tiger' ? 'farm' : null),
    onSite: async () => onSite,
    repeat: async (repeat) => {
      repeats.push(repeat);
    },
    onError: (error) => {
      throw error;
    },
  });
  return { clock, repeater, repeats };
}

describe('NowRepeats', () => {
  it('a Now notification still open after 15 minutes with someone on site is repeated once', async () => {
    const { clock, repeater, repeats } = setup([notification()]);
    clock.advance(14 * MIN);
    await repeater.tick();
    expect(repeats).toEqual([]);
    clock.advance(MIN);
    await repeater.tick();
    clock.advance(MIN);
    await repeater.tick();
    expect(repeats).toEqual([{ notification: notification(), privateChatIds: ['u-ann'] }]);
  });

  it('one that closed is not repeated', async () => {
    const closed = notification({
      closedAt: new Date(RAISED.getTime() + MIN),
      closedReason: 'resumed',
    });
    const { clock, repeater, repeats } = setup([closed]);
    clock.advance(15 * MIN);
    await repeater.tick();
    expect(repeats).toEqual([]);
  });

  it('with nobody on site nothing is repeated', async () => {
    const { clock, repeater, repeats } = setup([notification()], []);
    clock.advance(15 * MIN);
    await repeater.tick();
    expect(repeats).toEqual([]);
  });

  it('repeats neither another shelf, nor a held one, nor one long past', async () => {
    const { clock, repeater, repeats } = setup([
      notification({ id: 'dispatcher', shelf: 'dispatcher' }),
      notification({ id: 'held', held: true }),
      notification({ id: 'old', createdAt: new Date(RAISED.getTime() - 60 * MIN) }),
      notification({ id: 'hold', kind: 'manual_left' }),
    ]);
    clock.advance(15 * MIN);
    await repeater.tick();
    expect(repeats).toEqual([]);
  });
});
