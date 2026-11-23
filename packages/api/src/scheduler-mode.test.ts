import { FakeClock } from '@plastic-barrel/core';
import type { SchedulerModeChange } from '@plastic-barrel/db';
import { describe, expect, it, vi } from 'vitest';
import { type SchedulerModeState, SchedulerModeSwitch } from './scheduler-mode.ts';

const NOW = new Date('2026-11-23T19:30:00Z');

/**
 * The switch with its history in memory. Off is the only mode the setting takes now, so no route
 * can make a change; these cases keep the record and the notification that a later scheduler uses.
 */
function setup() {
  const recorded: SchedulerModeChange[] = [];
  const announce = vi.fn(async () => {});
  const modes = new SchedulerModeSwitch({
    settings: { farm: async () => ({}), setFarm: async () => {} },
    changes: {
      record: async (change) => {
        const row = { id: `c${recorded.length + 1}`, ...change };
        recorded.unshift(row);
        return row;
      },
      latest: async () => recorded[0] ?? null,
      list: async (limit) => recorded.slice(0, limit),
    },
    farm: { announce } as never,
    accounts: {
      listUsers: async () =>
        [
          { id: 'tiger', permissions: ['scheduler.mode'] },
          { id: 'whiskers', permissions: ['scheduler.mode'] },
          { id: 'socks', permissions: ['printers.view'] },
        ] as never,
    },
    clock: new FakeClock(NOW),
    onError: (error) => {
      throw error;
    },
  });
  return { modes, recorded, announce };
}

describe('SchedulerModeSwitch', () => {
  it('switching to the mode in force records and announces nothing (spec 3.4)', async () => {
    const { modes, recorded, announce } = setup();
    expect(await modes.switchTo('off', { userId: 'tiger', username: 'tiger' })).toEqual({
      mode: 'off',
      changedAt: null,
      changedBy: null,
    });
    expect(recorded).toEqual([]);
    expect(announce).not.toHaveBeenCalled();
  });

  it('records a change, tells its listeners and those who may switch but the one who did (spec 7.3, 7.4)', async () => {
    const { modes, recorded, announce } = setup();
    const heard: SchedulerModeState[] = [];
    modes.onChange((state) => heard.push(state));
    await modes.changed('on', 'off', { userId: 'tiger', username: 'tiger' });
    expect(recorded).toMatchObject([{ from: 'on', to: 'off', by: 'tiger', at: NOW }]);
    expect(heard).toEqual([{ mode: 'off', changedAt: NOW, changedBy: 'tiger' }]);
    expect(announce).toHaveBeenCalledWith(
      'scheduler_mode_changed',
      'off',
      { recipientIds: ['whiskers'], toGroupChats: true, toPrivateChats: true },
      { hold: { by: 'tiger', note: '', endsAt: null } },
    );
  });
});
