import type { SchedulerPlate } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let plate: SchedulerPlate;
let admin: string;
let printerId: string;
let earlier: string;

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('tabby', 'purr-purr-purr', ['admin']);
  admin = await farm.t.login('tabby', 'purr-purr-purr');
  plate = await farm.plateOf('Wand handles x4');
  const profile = await farm.t.colours.createProfile({
    name: 'Cat PLA Black 18 September',
    printerProfileId: farm.catTower,
    material: 'PLA',
  });
  earlier = profile.id;
  await farm.t.colours.linkProfile(earlier, ['7', '9']);
  printerId = (await farm.addPrinter('Whiskers')).id;
  const { location } = await farm.t.queues.forPrinter(printerId);
  const manual = location.find((queue) => queue.preset === 'manual');
  if (manual === undefined) throw new Error('No Manual queue');
  await farm.t.queues.addRow(
    manual.id,
    { plateIds: [plate.id], targets: { [farm.handle]: 8 }, rules: {} },
    { newAt: 1 },
  );
  await farm.t.farm.setMode(printerId, 'auto');
  await send('PUT', '/api/scheduler/mode', { mode: 'on' });
});

afterAll(async () => {
  await farm?.close();
});

function send(method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });
}

const decision = async () =>
  (await send('GET', '/api/scheduler/decisions')).json().decisions[0] ?? null;

describe('a start that waits for a new filament profile’s links', () => {
  it('proposes those of the closest earlier profile', async () => {
    await until('the start to wait', async () => (await decision())?.outcome === 'waiting');
    expect((await decision()).start.unmappedSlots).toEqual([
      {
        slot: 0,
        tool: null,
        filamentProfileId: farm.pla,
        filamentProfileName: 'Cat PLA Black',
        suggestion: {
          from: { id: earlier, name: 'Cat PLA Black 18 September' },
          filamentIds: ['7', '9'],
        },
      },
    ]);
  });

  it('links nothing for a profile the start does not wait for', async () => {
    const refused = await send('POST', `/api/printers/${printerId}/start-confirmation`, {
      links: [{ filamentProfileId: earlier, filamentIds: ['11'] }],
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('invalid_request');
    expect((await farm.t.colours.getProfile(earlier))?.filamentIds).toEqual(['7', '9']);
    expect((await decision()).start.confirmation).toBeNull();
  });

  it('links what the person saw and starts', async () => {
    const confirmed = await send('POST', `/api/printers/${printerId}/start-confirmation`, {
      links: [{ filamentProfileId: farm.pla, filamentIds: ['7', '9'] }],
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().linked).toEqual([
      { slot: 0, filamentProfileId: farm.pla, filamentId: '7' },
      { slot: 0, filamentProfileId: farm.pla, filamentId: '9' },
    ]);
    expect((await farm.t.colours.getProfile(farm.pla))?.filamentIds).toEqual(['7', '9']);
    await until('the start', async () => (await farm.t.runs.open(printerId)) !== null);
  });
});
