import { SimSpoolmanServer, type SimStockSpool } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let spoolman: SimSpoolmanServer;

/** A used-up spool: 1000 g on it, `usedG` counted by Spoolman. */
const usedUp = (id: number, filamentId: number, usedG: number): SimStockSpool => ({
  id,
  filamentId,
  remainingG: 0,
  initialG: 1000,
  usedG,
  registered: '2026-09-01T10:00:00Z',
  firstUsed: '2026-09-02T08:00:00Z',
  lastUsed: '2026-09-20T18:00:00Z',
  archived: true,
});

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer({
    filaments: [
      {
        id: 1,
        name: 'Cat PLA Black',
        vendor: 'Whisker Works',
        material: 'PLA',
        colourHex: '000000',
        density: 1.24,
      },
      {
        id: 2,
        name: 'Cat PLA Pink',
        vendor: 'Whisker Works',
        material: 'PLA',
        colourHex: 'FF88AA',
        density: 1.24,
      },
      {
        id: 3,
        name: 'Tabby PETG Grey',
        vendor: 'Purr Plastics',
        material: 'PETG',
        colourHex: '888888',
        density: 1.27,
      },
    ],
    spools: [
      // Black: two spools say 1.305, one archived half full is left out.
      usedUp(31, 1, 950),
      usedUp(32, 1, 950),
      usedUp(33, 1, 500),
      // Pink: one spool only.
      usedUp(34, 2, 950),
      // A spool still on the shelf counts for nothing.
      {
        id: 35,
        filamentId: 3,
        remainingG: 400,
        initialG: 1000,
        registered: '2026-10-01T10:00:00Z',
      },
    ],
  }).start();
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  await send('POST', '/api/external-services', admin, {
    type: 'spoolman',
    name: 'Shelf Spoolman',
    url: spoolman.url,
  });
});

afterAll(async () => {
  await t?.close();
  await spoolman?.close();
});

function send(
  method: 'GET' | 'POST',
  url: string,
  session: string,
  payload?: Record<string, unknown>,
) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
}

const black = {
  id: '1',
  name: 'Cat PLA Black',
  vendor: 'Whisker Works',
  material: 'PLA',
  colourHex: '#000000',
  multiColourHexes: null,
  multiColourKind: null,
  density: 1.24,
  historyDensity: 1.305,
  spools: 2,
  discarded: 1,
  correctable: true,
  printers: [],
};

describe('filament density', () => {
  it('lists each filament with the density its used-up spools give', async () => {
    const listed = await send('GET', '/api/spoolman/filament-density', operator);
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toEqual({
      spoolman: 'available',
      filaments: [
        black,
        {
          ...black,
          id: '2',
          name: 'Cat PLA Pink',
          colourHex: '#ff88aa',
          spools: 1,
          discarded: 0,
          correctable: false,
        },
        {
          ...black,
          id: '3',
          name: 'Tabby PETG Grey',
          vendor: 'Purr Plastics',
          material: 'PETG',
          colourHex: '#888888',
          density: 1.27,
          historyDensity: null,
          spools: 0,
          discarded: 0,
          correctable: false,
        },
      ],
    });
  });

  it('an operator may not correct a density', async () => {
    const refused = await send('POST', '/api/spoolman/filaments/1/density', operator, {
      density: 1.305,
    });
    expect(refused.statusCode).toBe(403);
    expect(spoolman.bodies).toEqual([]);
  });

  it('refuses a density the history does not give, and a filament it offers nothing for', async () => {
    const moved = await send('POST', '/api/spoolman/filaments/1/density', admin, {
      density: 1.3,
    });
    expect(moved.statusCode).toBe(409);
    expect(moved.json().code).toBe('density_changed');
    const one = await send('POST', '/api/spoolman/filaments/2/density', admin, {
      density: 1.305,
    });
    expect(one.statusCode).toBe(409);
    expect(one.json().code).toBe('density_not_correctable');
    const unknown = await send('POST', '/api/spoolman/filaments/9/density', admin, {
      density: 1.305,
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe('unknown_filament');
    expect(spoolman.bodies).toEqual([]);
  });

  it('writes the density to Spoolman, and the history then stays where it is', async () => {
    const corrected = await send('POST', '/api/spoolman/filaments/1/density', admin, {
      density: 1.305,
    });
    expect(corrected.statusCode).toBe(200);
    expect(corrected.json()).toEqual({ ...black, density: 1.305, correctable: false });
    expect(spoolman.bodies).toEqual([{ density: 1.305 }]);
    expect(spoolman.filaments.get(1)?.density).toBe(1.305);
    // The spools were counted at 1.24, which the farm remembers.
    const listed = await send('GET', '/api/spoolman/filament-density', operator);
    expect(listed.json().filaments[0]).toEqual({ ...black, density: 1.305, correctable: false });
    const again = await send('POST', '/api/spoolman/filaments/1/density', admin, {
      density: 1.305,
    });
    expect(again.json().code).toBe('density_not_correctable');
  });

  it('a Spoolman that refuses the write changes nothing', async () => {
    // A second used-up pink spool makes pink correctable once the farm reads Spoolman again.
    spoolman.spools.set(36, usedUp(36, 2, 950));
    t.clock.advance(61_000);
    const listed = await send('GET', '/api/spoolman/filament-density', operator);
    expect(listed.json().filaments[1]).toMatchObject({ spools: 2, correctable: true });
    spoolman.setDown(true);
    const down = await send('POST', '/api/spoolman/filaments/2/density', admin, {
      density: 1.305,
    });
    spoolman.setDown(false);
    expect(down.statusCode).toBe(503);
    expect(down.json().code).toBe('spoolman_unreachable');
    expect(spoolman.filaments.get(2)?.density).toBe(1.24);
  });

  it('gives the density on each printer from the spools that stood on it alone', async () => {
    const printer = async (name: string) =>
      (
        await t.printers.create({
          adapter: 'moonraker',
          name,
          baseUrl: `http://${name.toLowerCase()}.local`,
          apiKey: null,
        })
      ).id;
    const whiskers = await printer('Whiskers');
    const tom = await printer('Tom');
    const put = (printerId: string, spoolId: string, filamentId: string, hour: number) =>
      t.spoolHistory.record(
        printerId,
        [{ tool: null, spool: { id: spoolId, filamentId } }],
        new Date(`2026-09-0${hour}T08:00:00Z`),
        'printer',
      );
    await put(whiskers, '31', '1', 1);
    await put(whiskers, '32', '1', 2);
    await put(tom, '34', '2', 1);
    await put(tom, '36', '2', 2);
    await put(whiskers, '36', '2', 3);
    const listed = await send('GET', '/api/spoolman/filament-density', operator);
    const [blackRow, pinkRow] = listed.json().filaments;
    // Black's two spools stood on Whiskers alone; pink has one spool on Tom and one on both.
    expect(blackRow.printers).toEqual([{ printerId: whiskers, density: 1.305, spools: 2 }]);
    expect(pinkRow.printers).toEqual([]);
  });
});
