import { FARM_TARGET, FakeClock, type Presence, type PrinterView } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { SpoolChangeWatch } from './spool-change-watch.ts';

const at = (iso: string) => new Date(`2026-10-${iso}:00Z`);
const stretch = (userId: string | null, from: string, to: string): Presence => ({
  locationId: 'farm',
  userId,
  from: at(from),
  to: at(to),
});

/** Ann works Monday 08:00 to 22:00 and Bob Tuesday from 08:00; it is Monday 21:20. */
const SHIFTS = [stretch('ann', '26T08:00', '26T22:00'), stretch('bob', '27T08:00', '27T18:00')];

function luna(runsOut: string): PrinterView {
  return {
    id: 'luna',
    name: 'Luna',
    location: { id: 'farm', name: 'Farm' },
    mode: 'auto',
    needsCheck: null,
    state: 'printing',
    spoolRunout: { likely: { at: at(runsOut), tool: null } },
  } as unknown as PrinterView;
}

function setup(
  options: {
    runsOut?: string;
    shifts?: Presence[];
    farm?: object;
    mine?: Record<string, object>;
  } = {},
) {
  const { runsOut = '27T00:41', shifts = SHIFTS, farm = {}, mine = {} } = options;
  const clock = new FakeClock(at('26T21:20'));
  const told: unknown[][] = [];
  const state = { runId: 'run-1', view: luna(runsOut) };
  const watch = new SpoolChangeWatch({
    clock,
    farm: {
      views: () => [state.view],
      announceOnce: async (...said) => {
        told.push(said);
        return true;
      },
    },
    runs: { open: async () => ({ id: state.runId }) as never },
    settings: {
      farm: async () => farm,
      mine: async (userId: string) => mine[userId] ?? {},
      valuesForMany: async (contexts) => contexts.map(() => ({ farm: { [FARM_TARGET]: farm } })),
    },
    presence: async () => shifts,
    onSite: async (_location, time) =>
      shifts.flatMap(({ userId, from, to }) =>
        userId !== null && from <= time && time <= to ? [userId] : [],
      ),
    onError: (error) => {
      throw error;
    },
  });
  return { watch, told, state, clock };
}

const atOnce = { spoolRunoutAway: 'at_once' };

describe('SpoolChangeWatch (spool runout warning design)', () => {
  it('tells who is there and asked for it, with when it runs out and who waits until when', async () => {
    const { watch, told } = setup({ mine: { ann: atOnce } });
    await watch.tick();
    expect(told).toEqual([
      [
        'spool_change_now',
        { id: 'luna', name: 'Luna' },
        null,
        { recipientIds: ['ann'], toGroupChats: false },
        null,
        '2026-10-27T00:40:00.000Z 2026-10-27T08:00:00.000Z',
      ],
    ]);
  });

  it('tells nobody by default, and the group chats where the farm or the location chose so', async () => {
    const quiet = setup();
    await quiet.watch.tick();
    expect(quiet.told).toEqual([]);
    const loud = setup({ farm: atOnce, mine: { ann: { spoolRunoutAway: 'farewell' } } });
    await loud.watch.tick();
    expect(loud.told[0]?.[3]).toEqual({ recipientIds: [], toGroupChats: true });
  });

  it('keeps quiet when someone is there then, or comes soon enough', async () => {
    for (const options of [
      { runsOut: '26T21:50' },
      { runsOut: '27T07:45' },
      // The staffed hours are nobody: they neither fill the night nor end it.
      { runsOut: '27T07:45', shifts: [...SHIFTS, stretch(null, '27T00:00', '27T06:00')] },
    ]) {
      const { watch, told } = setup({ ...options, mine: { ann: atOnce } });
      await watch.tick();
      expect(told).toEqual([]);
    }
  });

  it('tells it when nobody is expected at all', async () => {
    const { watch, told } = setup({ shifts: SHIFTS.slice(0, 1), mine: { ann: atOnce } });
    await watch.tick();
    expect(told[0]?.[5]).toBe('2026-10-27T00:40:00.000Z');
  });

  it('waits while nobody is on site', async () => {
    const { watch, told, clock } = setup({ farm: atOnce });
    clock.advance(41 * 60_000);
    await watch.tick();
    expect(told).toEqual([]);
  });

  it('is told once per print, also when the new spool is short too', async () => {
    const { watch, told, state } = setup({ mine: { ann: atOnce } });
    await watch.tick();
    state.view = luna('27T03:00');
    await watch.tick();
    expect(told).toHaveLength(1);
    state.runId = 'run-2';
    await watch.tick();
    expect(told).toHaveLength(2);
  });
});
