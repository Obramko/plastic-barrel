import {
  createFarmHooks,
  FakeClock,
  type FarmRuntime,
  type PrintBlock,
  type PrinterView,
} from '@plastic-barrel/core';
import type { PrintBlockRepository } from '@plastic-barrel/db';
import { describe, expect, it, vi } from 'vitest';
import { PrintBlocks } from './print-blocks.ts';
import type { SettingsService } from './settings.ts';

const now = new Date('2026-11-06T20:00:00Z');

const nap: PrintBlock = {
  id: 'nap',
  scope: { kind: 'printer', id: 'tiger' },
  note: 'the cats sleep',
  timing: {
    kind: 'once',
    from: new Date('2026-11-06T21:00:00Z'),
    until: new Date('2026-11-06T23:00:00Z'),
  },
  policy: {
    overrunMin: 0,
    preheatBeforeEndMin: 0,
    autoStartAfter: true,
    measurementsAllowed: true,
  },
  announce: { recipients: 'nobody', groupChats: false },
  setById: null,
  setBy: 'whiskers',
  createdAt: new Date('2026-11-01T00:00:00Z'),
  liftedAt: null,
  liftedBy: null,
};

const printing = {
  id: 'tiger',
  name: 'Tiger',
  state: 'printing',
  endsAt: new Date('2026-11-06T22:00:00Z'),
} as PrinterView;

async function setup(open: PrintBlock[]) {
  const farm = {
    views: vi.fn(() => [printing]),
    chains: vi.fn(() => [
      { printerId: 'tiger', placeId: null, locationId: 'farm' },
      { printerId: 'luna', placeId: null, locationId: 'farm' },
    ]),
    locations: () => [{ id: 'farm', name: 'Farm', timeZone: null }],
    setOpenBlocks: vi.fn(async () => {}),
  };
  const blocks = new PrintBlocks({
    repository: { listOpen: async () => open } as unknown as PrintBlockRepository,
    farm: farm as unknown as Pick<FarmRuntime, 'views' | 'chains' | 'locations' | 'setOpenBlocks'>,
    settings: { farm: async () => ({}) } as unknown as SettingsService,
    clock: new FakeClock(now),
    hooks: createFarmHooks(),
    onError: () => {},
  });
  await blocks.load();
  return { farm, blocks };
}

describe('PrintBlocks', () => {
  it('builds no printer views and reads no places while no block is open', async () => {
    const { farm, blocks } = await setup([]);
    expect(blocks.warnings()).toEqual([]);
    expect(blocks.inForce()).toEqual({});
    expect(blocks.stretches()).toEqual(new Map());
    expect(farm.views).not.toHaveBeenCalled();
    expect(farm.chains).not.toHaveBeenCalled();
  });

  it('reads where the printers stand once per list of stretches, without their views', async () => {
    const { farm, blocks } = await setup([nap]);
    expect([...blocks.stretches().keys()]).toEqual(['tiger']);
    expect(farm.chains).toHaveBeenCalledTimes(1);
    expect(farm.views).not.toHaveBeenCalled();
  });

  it('builds the views once for the warnings', async () => {
    const { farm, blocks } = await setup([nap]);
    expect(blocks.warnings()).toMatchObject([{ printerId: 'tiger', blockId: 'nap' }]);
    expect(farm.views).toHaveBeenCalledTimes(1);
  });

  it('hands the farm every open block on each read, with the end of a one-off one', async () => {
    const weekly: PrintBlock = {
      ...nap,
      id: 'night',
      note: 'neighbours sleep',
      timing: { kind: 'weekly', stretches: [{ day: 1, from: '22:00', to: '07:00' }] },
    };
    const { farm } = await setup([nap, weekly]);
    expect(farm.setOpenBlocks).toHaveBeenCalledWith([
      { id: 'nap', note: 'the cats sleep', until: new Date('2026-11-06T23:00:00Z') },
      { id: 'night', note: 'neighbours sleep', until: null },
    ]);
  });
});
