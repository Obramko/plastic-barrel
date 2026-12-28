import { Readable } from 'node:stream';
import type { SchedulerPlate } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let plate: SchedulerPlate;
let admin: string;

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('tabby', 'purr-purr-purr', ['admin']);
  admin = await farm.t.login('tabby', 'purr-purr-purr');
  const wand = await farm.plateOf('Wand handles x4');
  // It changes filament at a pause, so its start waits for a person and the forecast stays of plans.
  await farm.t.colours.linkProfile(farm.pla, ['1']);
  const roleId = (await farm.t.parts.get(farm.handle))?.roles[0]?.id ?? '';
  const version = await farm.t.plates.addVersion(wand.id, {
    yields: { [farm.handle]: 4 },
    slots: [
      { slot: 0, filamentProfileId: farm.pla, grams: 40 },
      { slot: 1, filamentProfileId: farm.pla, grams: 1.3, feed: 'pause' },
    ],
    roles: [{ partId: farm.handle, roleId, slot: 0 }],
    bedTempC: 60,
    durationS: 3600,
  });
  const file = await farm.t.files.put(Readable.from([Buffer.from('G1 wand\n')]), GCODE_KIND);
  await farm.t.database.db.transaction().execute(async (trx) => {
    await farm.t.plateFiles.attach(trx, version.id, 'marked', file.sha256);
  });
  plate = { ...wand, versionId: version.id };
});

afterAll(async () => {
  await farm?.close();
});

function send(method: 'GET' | 'PUT', url: string, payload?: Record<string, unknown>) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });
}

interface ForecastPrinter {
  printerId: string;
  action: string;
  readyAt: string;
  doneAt: string;
  likelyNext: { plateId: string; orderId: string | null; endsAt: string } | null;
}

async function visitsOf(
  printerId: string,
): Promise<Array<{ at: string; printer: ForecastPrinter }>> {
  const body = (await send('GET', '/api/visits/forecast')).json() as {
    locations: Array<{ visits: Array<{ at: string; printers: ForecastPrinter[] }> }>;
  };
  return body.locations.flatMap((location) =>
    location.visits.flatMap((visit) =>
      visit.printers
        .filter((printer) => printer.printerId === printerId)
        .map((printer) => ({ at: visit.at, printer })),
    ),
  );
}

describe('the visit forecast with the queue player’s starts', () => {
  it('shows the visits that clear the plates the player will start, each with the plate after it', async () => {
    const whiskers = await farm.addPrinter('Whiskers');
    const walk = await farm.t.queues.forPrinter(whiskers.id);
    const manual = walk.location.find((queue) => queue.preset === 'manual');
    if (manual === undefined) throw new Error('No Manual queue');
    // Eight handles, four a plate: two plates of an hour each.
    await farm.t.queues.addRow(
      manual.id,
      { plateIds: [plate.id], targets: { [farm.handle]: 8 }, rules: {} },
      { newAt: 1 },
    );
    await farm.t.farm.setMode(whiskers.id, 'auto');
    // Tabby is at the farm on Monday from 02:00 to 12:00; the clock stands at 03:00.
    const locationId = (await farm.t.locations.default()).id;
    const schedule = await send('PUT', `/api/schedules/me/${locationId}`, {
      weekly: [{ day: 1, from: '02:00', to: '12:00' }],
    });
    expect(schedule.statusCode).toBe(200);

    // Auto starts off: Whiskers is free and nothing will start, so no visit is planned for it.
    expect(await visitsOf(whiskers.id)).toEqual([]);

    expect((await send('PUT', '/api/scheduler/mode', { mode: 'on' })).statusCode).toBe(200);
    await until(
      'a decision run',
      async () => (await send('GET', '/api/scheduler/decisions')).json().decisions.length > 0,
    );
    const visits = await visitsOf(whiskers.id);
    expect(visits).toHaveLength(2);
    const [first, second] = visits;
    expect(first?.printer).toMatchObject({
      action: 'clear',
      likelyNext: { plateId: plate.id, orderId: null },
    });
    // The second plate starts after the first is cleared, so a later visit clears it.
    expect(Date.parse(second?.at ?? '')).toBeGreaterThan(Date.parse(first?.printer.doneAt ?? ''));
    expect(Date.parse(first?.printer.likelyNext?.endsAt ?? '')).toBeLessThanOrEqual(
      Date.parse(second?.printer.readyAt ?? ''),
    );
    // Nothing is left to start after the second plate.
    expect(second?.printer.likelyNext).toBeNull();

    // Off again: no scheduler runs, and the forecast holds no starts.
    expect((await send('PUT', '/api/scheduler/mode', { mode: 'off' })).statusCode).toBe(200);
    await until(
      'the visits without starts',
      async () => (await visitsOf(whiskers.id)).length === 0,
    );
  });
});
