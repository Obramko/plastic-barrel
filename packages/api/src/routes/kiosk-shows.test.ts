import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { newToken } from '../auth/tokens.ts';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let admin: string;
let base: string;
const DAY = 24 * 3600 * 1000;
const ids: Record<string, string> = {};
let sill: string;
let shelf: string;
let attic: string;
let atticLocation: string;
/** A screen of a kiosk that shows the window sill and Luna on the top shelf. */
let narrow: string;
/** A screen of a kiosk that shows everything. */
let wide: string;

const call = (cookie: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
  t.app.inject({ method, url, cookies: { pb_session: cookie }, ...(payload ? { payload } : {}) });

async function screenOf(name: string, shows: object | null): Promise<string> {
  const made = await call(admin, 'POST', '/api/kiosks', { name, kind: 'touch', shows });
  expect(made.statusCode).toBe(201);
  const session = newToken();
  await t.kiosks.createScreenSession(
    { kioskId: made.json().id, tokenHash: session.hash, name: null, connectedBy: 'whiskers' },
    (n) => `Screen ${n}`,
    t.clock.now(),
    new Date(t.clock.now().getTime() + 14 * DAY),
  );
  return session.value;
}

beforeAll(async () => {
  t = await createTestApp({ eventsRecheckMs: 60_000 });
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
  sill = (await t.places.create({ name: 'Window sill', kind: 'rack', rows: 1, columns: 2 })).id;
  shelf = (await t.places.create({ name: 'Top shelf', kind: 'rack', rows: 1, columns: 2 })).id;
  atticLocation = (await t.locations.create({ name: 'Attic', timeZone: null })).id;
  attic = (
    await t.places.create({
      name: 'Attic table',
      kind: 'table',
      rows: 1,
      columns: 1,
      locationId: atticLocation,
    })
  ).id;
  for (const [name, placeId, column] of [
    ['Mittens', sill, 0],
    ['Pumpkin', sill, 1],
    ['Luna', shelf, 0],
    ['Oreo', shelf, 1],
    ['Ginger', attic, 0],
  ] as const) {
    const created = await call(admin, 'POST', '/api/printers', {
      name,
      baseUrl: sim.url,
      apiKey: 'cat-key',
      placement: { placeId, row: 0, column },
    });
    expect(created.statusCode).toBe(201);
    ids[name] = created.json().id;
  }
  narrow = await screenOf('Sill screen', {
    locations: [],
    places: [sill],
    printers: [ids.Luna],
  });
  wide = await screenOf('Farm screen', null);
  base = (await t.app.listen({ port: 0, host: '127.0.0.1' })).replace('http', 'ws');
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const names = (list: Array<{ name: string }>) => list.map((item) => item.name).sort();

describe('what a kiosk shows', () => {
  it('lists only the printers it shows', async () => {
    expect(names((await call(narrow, 'GET', '/api/printers')).json())).toEqual([
      'Luna',
      'Mittens',
      'Pumpkin',
    ]);
    expect(names((await call(wide, 'GET', '/api/printers')).json())).toEqual([
      'Ginger',
      'Luna',
      'Mittens',
      'Oreo',
      'Pumpkin',
    ]);
  });

  it('answers 404 for a printer it does not show, at every printer door', async () => {
    const oreo = ids.Oreo as string;
    for (const [method, url, payload] of [
      ['GET', `/api/printers/${oreo}`, undefined],
      ['GET', `/api/printers/${oreo}/temperatures`, undefined],
      ['PUT', `/api/printers/${oreo}/mode`, { mode: 'manual' }],
      ['POST', `/api/printers/${oreo}/heaters-off`, {}],
      ['POST', '/api/printers/plate-cleared', { printers: [{ id: oreo }] }],
      ['POST', '/api/printers/needs-check/clear', { ids: [ids.Mittens, oreo] }],
    ] as const) {
      const response = await call(narrow, method, url, payload);
      expect(response.statusCode, `${method} ${url}`).toBe(404);
      expect(response.json().code, `${method} ${url}`).toBe('printer_not_found');
    }
    expect((await call(narrow, 'GET', `/api/printers/${ids.Luna}`)).statusCode).toBe(200);
    expect((await call(wide, 'GET', `/api/printers/${oreo}`)).statusCode).toBe(200);
  });

  it('lists a place it chose or one that holds a printer it shows', async () => {
    expect(names((await call(narrow, 'GET', '/api/places')).json())).toEqual([
      'Top shelf',
      'Window sill',
    ]);
    expect(names((await call(wide, 'GET', '/api/places')).json())).toHaveLength(3);
  });

  it('lists only the locations with something it shows', async () => {
    const locations = names((await call(narrow, 'GET', '/api/locations')).json());
    expect(locations).not.toContain('Attic');
    expect(names((await call(wide, 'GET', '/api/locations')).json())).toContain('Attic');
  });

  it('a whole location shows every printer in it', async () => {
    const attics = await screenOf('Attic screen', {
      locations: [atticLocation],
      places: [],
      printers: [],
    });
    expect(names((await call(attics, 'GET', '/api/printers')).json())).toEqual(['Ginger']);
  });

  it('plans the visit from its own printers only', async () => {
    const visit = (await call(narrow, 'GET', '/api/visit')).json();
    expect(
      visit.locations.map((entry: { location: { name: string } }) => entry.location.name),
    ).not.toContain('Attic');
    const named = JSON.stringify(visit);
    expect(named).not.toContain(ids.Oreo);
    expect(named).not.toContain(ids.Ginger);
  });

  it('reads the runs of its own printers only', async () => {
    expect((await call(narrow, 'GET', '/api/print-runs?open=true')).statusCode).toBe(200);
    const runs = await call(narrow, 'GET', `/api/print-runs?printerId=${ids.Oreo}`);
    expect(runs.statusCode).toBe(404);
    expect((await call(narrow, 'GET', `/api/printers/${ids.Oreo}/lights`)).statusCode).toBe(404);
  });

  it('sees the files coming to its own printers only', async () => {
    vi.spyOn(t.distributionService, 'receiving').mockReturnValue(
      ['Mittens', 'Oreo', 'Ginger'].map((name) => ({
        printerId: ids[name] as string,
        sentBytes: 512,
        totalBytes: 1024,
      })),
    );
    const receiving = (cookie: string) =>
      call(cookie, 'GET', '/api/printers/receiving').then((response) =>
        response.json().map((entry: { printerId: string }) => entry.printerId),
      );
    expect(await receiving(narrow)).toEqual([ids.Mittens]);
    expect(await receiving(wide)).toHaveLength(3);
  });

  it('reads the Spoolman check of its own printers only', async () => {
    vi.spyOn(t.farm, 'spoolmanChecks').mockReturnValue(
      ['Mittens', 'Oreo', 'Ginger'].map((name) => ({
        printerId: ids[name] as string,
        check: 'same' as const,
      })),
    );
    const checked = async (cookie: string) =>
      names((await call(cookie, 'GET', '/api/external-services')).json().printers);
    expect(await checked(narrow)).toEqual(['Mittens']);
    expect(await checked(wide)).toEqual(['Ginger', 'Mittens', 'Oreo']);
  });

  it('reads the runout advice of its own printers and none of the farm-wide visits', async () => {
    const forecast = (await call(narrow, 'GET', '/api/visits/forecast')).json();
    expect(forecast.locations).toEqual([]);
    const named = JSON.stringify(forecast);
    expect(named).not.toContain(ids.Oreo);
    expect(named).not.toContain(ids.Ginger);
    const whole = (await call(wide, 'GET', '/api/visits/forecast')).json();
    expect(whole.locations.length).toBeGreaterThan(0);
  });

  it('cannot take a spool from a printer it does not show', async () => {
    const taken = await call(narrow, 'PUT', `/api/printers/${ids.Luna}/filament`, {
      spoolId: 11,
      takeFromPrinterId: ids.Oreo,
    });
    expect(taken.statusCode).toBe(404);
    expect(taken.json().code).toBe('printer_not_found');
  });

  it('cannot pick the spool for a paused print on a printer it does not show', async () => {
    const run = await t.runs.create({
      printerId: ids.Oreo as string,
      printerName: 'Oreo',
      versionId: null,
      source: 'manager',
      startedBy: null,
      path: 'laser-mice.gcode',
      state: 'printing',
      yields: {},
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: t.clock.now(),
      jobId: 'oreo-job',
    });
    const picked = await call(narrow, 'POST', `/api/print-runs/${run.id}/next-spool`, {
      spoolId: '11',
    });
    expect(picked.statusCode).toBe(404);
    expect(picked.json().code).toBe('printer_not_found');
    // A kiosk that shows Oreo goes past the check, to a print that waits for no change.
    const seen = await call(wide, 'POST', `/api/print-runs/${run.id}/next-spool`, {
      spoolId: '11',
    });
    expect(seen.statusCode).toBe(409);
  });

  it('the event stream sends nothing about a printer it does not show', async () => {
    const socket = new WebSocket(`${base}/api/events`, {
      headers: { cookie: `pb_session=${narrow}` },
    });
    const messages: Array<{ type: string; printer?: { id: string }; printerId?: string }> = [];
    socket.on('message', (data) => messages.push(JSON.parse(String(data))));
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    for (let i = 0; i < 100 && !messages.some((m) => m.type === 'printer'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    socket.close();
    const printers = messages
      .filter((m) => m.type === 'printer')
      .map((m) => m.printer?.id)
      .sort();
    expect(printers).toEqual([ids.Luna, ids.Mittens, ids.Pumpkin].sort());
    const named = JSON.stringify(messages);
    expect(named).not.toContain(ids.Oreo);
    expect(named).not.toContain(ids.Ginger);
  });

  it('the event stream sends no readings of a printer it does not show, even when asked', async () => {
    const socket = new WebSocket(`${base}/api/events`, {
      headers: { cookie: `pb_session=${narrow}` },
    });
    const messages: Array<{ type: string; printers?: Array<{ id: string }> }> = [];
    socket.on('message', (data) => messages.push(JSON.parse(String(data))));
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    socket.send(
      JSON.stringify({ type: 'watch', live: [ids.Oreo], shown: [ids.Mittens, ids.Ginger] }),
    );
    for (const name of ['Mittens', 'Oreo', 'Ginger']) {
      const view = t.farm.view(ids[name] as string);
      if (view === null) throw new Error(`${name} is not on the farm`);
      // The first update gives the printer an end, a change of state; the second moves it.
      await t.hooks.printerUpdated.promise({ ...view, remainingS: 4300 });
      await t.hooks.printerUpdated.promise({ ...view, remainingS: 4242 });
    }
    const readings = () =>
      messages.filter((m) => m.type === 'printer_readings').flatMap((m) => m.printers ?? []);
    for (let i = 0; i < 100 && !readings().some((r) => r.id === ids.Mittens); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    socket.close();
    expect(readings().map((r) => r.id)).toContain(ids.Mittens);
    const named = JSON.stringify(messages);
    expect(named).not.toContain(ids.Oreo);
    expect(named).not.toContain(ids.Ginger);
  });
});
