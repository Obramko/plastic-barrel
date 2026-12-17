import { rectangleBed } from '@plastic-barrel/core';
import { catSpoolStock, MoonrakerSim, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let spoolman: SimSpoolmanServer;
let profileId: string;
const sims: MoonrakerSim[] = [];

async function until(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function send(
  method: 'GET' | 'POST' | 'PUT',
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

async function addPrinter(name: string, activeId: number | null) {
  const sim = await MoonrakerSim.start({
    apiKey: 'cat-key',
    spoolman: spoolman.asPrinterSpoolman(activeId),
  });
  sims.push(sim);
  const created = await send('POST', '/api/printers', admin, {
    name,
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  const id = created.json().id as string;
  await until(`${name} online`, () => {
    const view = t.farm.view(id);
    return (
      view?.snapshot.klippy === 'ready' &&
      (activeId === null || view.spool?.id === String(activeId))
    );
  });
  return { id, sim };
}

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer(catSpoolStock(187)).start();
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
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat 220', bed });
  const printerProfile = await t.models.createProfile({ modelId: model.id, name: 'Luna 0.4' });
  const profile = await t.colours.createProfile({
    name: 'Cat PLA Basic',
    printerProfileId: printerProfile.id,
    material: 'PLA',
  });
  profileId = profile.id;
  await t.colours.linkProfile(profileId, ['1']);
  const black = await t.colours.createNamed({ name: 'black', hex: '#1a1a1a' });
  const filaments = new Map(
    catSpoolStock(0).filaments.map((f) => [
      String(f.id),
      {
        id: String(f.id),
        name: f.name,
        vendor: f.vendor ?? null,
        material: f.material,
        colourHex: `#${(f.colourHex ?? '').toLowerCase()}`,
        multiColourHexes: null,
        multiColourKind: null,
      },
    ]),
  );
  await t.colours.linkFilament('1', black.id, filaments);
});

afterAll(async () => {
  await t?.close();
  for (const sim of sims) await sim.stop();
  await spoolman?.close();
});

describe('the spool list', () => {
  it('187 spools come back as found N of M with bounded groups, the material the profile’s', async () => {
    const listed = await send('GET', `/api/spools?profileId=${profileId}`, operator);
    expect(listed.statusCode).toBe(200);
    const body = listed.json();
    expect(body).toMatchObject({ spoolman: 'available', total: 187, found: 140 });
    expect(body.linked.count).toBe(46);
    expect(body.linked.spools).toHaveLength(20);
    expect(body.other.count).toBe(94);
    expect(body.linked.spools[0]).toMatchObject({
      filament: { id: '1', name: 'Cat PLA Black', namedColour: 'black', material: 'PLA' },
      link: 'linked',
      state: 'started',
      printer: null,
    });
    expect(body.colours).toEqual([{ name: 'black', hex: '#1a1a1a', count: 46 }]);
    const every = await send(
      'GET',
      `/api/spools?profileId=${profileId}&material=&limit=5`,
      operator,
    );
    expect(every.json()).toMatchObject({ found: 187, other: { count: 141 } });
    expect(every.json().other.spools).toHaveLength(5);
    const petg = await send('GET', `/api/spools?profileId=${profileId}&material=petg`, operator);
    expect(petg.json()).toMatchObject({ found: 47, linked: { count: 0 }, other: { count: 47 } });
    expect(
      petg.json().other.spools.every((s: { link: string }) => s.link === 'other_material'),
    ).toBe(true);
  });

  it('a spool carries what its label shows, on the list and on the printer', async () => {
    const listed = (await send('GET', '/api/spools?search=tabby&limit=1', operator)).json();
    expect(listed.linked.spools[0]).toMatchObject({
      filament: { name: 'Tabby PETG Grey', vendor: 'Purr Plastics' },
      comment: null,
    });
    const stock = spoolman.spools.get(6);
    if (stock === undefined) throw new Error('spool 6 is missing');
    stock.comment = 'dried 12.12';
    const { id } = await addPrinter('Biscuit', 6);
    const printer = (await send('GET', `/api/printers/${id}`, operator)).json();
    expect(printer.spool).toMatchObject({
      id: '6',
      filamentName: 'Tabby PETG Grey',
      vendor: 'Purr Plastics',
      multiColourHexes: null,
      multiColourKind: null,
      comment: 'dried 12.12',
    });
  });

  it('without a profile every spool is unknown', async () => {
    const listed = (await send('GET', '/api/spools?state=new&search=pink', operator)).json();
    expect(listed.found).toBe(15);
    expect(listed.linked.spools.every((s: { link: string }) => s.link === 'unknown')).toBe(true);
  });

  it('puts unused spools of the loaded filament first for spool replaced', async () => {
    const listed = (
      await send('GET', `/api/spools?profileId=${profileId}&firstOf=2`, operator)
    ).json();
    expect(listed.other.spools[0]).toMatchObject({ filament: { id: '2' }, state: 'new' });
  });

  it('a spool just added in Spoolman shows once the farm refreshes from Spoolman', async () => {
    const find = async () =>
      (await send('GET', '/api/spools?search=188', operator)).json().found as number;
    expect(await find()).toBe(0);
    spoolman.spools.set(188, {
      id: 188,
      filamentId: 1,
      remainingG: 1000,
      initialG: 1000,
      registered: '2026-11-04T09:59:00Z',
    });
    expect(await find()).toBe(0);
    const refreshed = await send('POST', '/api/spoolman/refresh', operator);
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json()).toEqual({ spoolman: 'available' });
    expect(await find()).toBe(1);
    spoolman.spools.delete(188);
    await send('POST', '/api/spoolman/refresh', operator);
    expect(await find()).toBe(0);
    const anonymous = await t.app.inject({ method: 'POST', url: '/api/spoolman/refresh' });
    expect(anonymous.statusCode).toBe(401);
  });

  it('for a paused print it takes the slot’s profile and narrows to linked spools and the order’s colour', async () => {
    // Cat PLA Any takes the black and the pink filament; the order wants a black body.
    const any = await t.colours.createProfile({
      name: 'Cat PLA Any',
      printerProfileId: (await t.colours.getProfile(profileId))?.printerProfileId ?? '',
      material: 'PLA',
    });
    await t.colours.linkProfile(any.id, ['1', '2']);
    const black = (await t.colours.listNamed()).find((colour) => colour.name === 'black');
    const mouse = await t.parts.create('Laser mouse');
    const body = mouse.roles[0]?.id ?? '';
    const plate = await t.plates.create({
      name: 'Laser mice x2',
      printerProfileId: any.printerProfileId,
      requiredTags: [],
    });
    const version = await t.plates.addVersion(plate.id, {
      yields: { [mouse.id]: 2 },
      slots: [{ slot: 0, filamentProfileId: any.id, grams: 40 }],
      roles: [{ partId: mouse.id, roleId: body, slot: 0 }],
      durationS: 600,
    });
    const order = await t.orders.create(
      {
        name: 'Black mice',
        deadline: null,
        target: { kind: 'part', partId: mouse.id, count: 2 },
        parts: [
          {
            partId: mouse.id,
            margin: null,
            rules: [{ roleId: body, materials: null, mode: 'named', values: [black?.id ?? ''] }],
          },
        ],
      },
      null,
    );
    const printer = await t.printers.create({
      name: 'Pounce',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:9',
      apiKey: null,
    });
    const run = await t.runs.create({
      printerId: printer.id,
      printerName: printer.name,
      versionId: version.id,
      source: 'manager',
      startedBy: null,
      path: 'mice.gcode',
      state: 'paused',
      yields: { [mouse.id]: 2 },
      allocation: [{ orderId: order.id, partId: mouse.id, count: 2 }],
      slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
      overrides: { block: null, overBudget: false },
      at: t.clock.now(),
    });
    const list = async (query: string) =>
      (await send('GET', `/api/spools?runId=${run.id}${query}`, operator)).json();
    // Filament 1 (black) has 46 spools, filament 2 (pink) 47, the other PLA 47.
    const plain = await list('');
    expect(plain).toMatchObject({
      run: { slot: 0, profileId: any.id, colourRules: true },
      found: 140,
      linked: { count: 93 },
      other: { count: 47 },
    });
    expect(await list('&compatibleOnly=true')).toMatchObject({ found: 93, other: { count: 0 } });
    expect(await list('&compatibleOnly=true&orderColoursOnly=true')).toMatchObject({
      found: 46,
      linked: { count: 46 },
    });
    expect(
      (await list('&compatibleOnly=true&orderColoursOnly=true')).linked.spools.every(
        (spool: { filament: { id: string } }) => spool.filament.id === '1',
      ),
    ).toBe(true);
    // A run that goes on printing names no slot and narrows nothing.
    await t.runs.setState(run.id, 'printing', t.clock.now());
    expect(await list('&compatibleOnly=true&orderColoursOnly=true')).toMatchObject({
      run: null,
      found: 187,
    });
    expect((await send('GET', `/api/spools?runId=${profileId}`, operator)).statusCode).toBe(404);
  });

  it('the list says unavailable while Spoolman cannot be reached', async () => {
    spoolman.setDown(true);
    t.clock.advance(61_000);
    const listed = await send('GET', `/api/spools?profileId=${profileId}`, operator);
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toMatchObject({ spoolman: 'unavailable', total: 187 });
    spoolman.setDown(false);
    t.clock.advance(61_000);
  });
});

describe('putting a spool on a printer', () => {
  it('a spool on an idle printer is taken off it', async () => {
    const luna = await addPrinter('Luna', null);
    const mittens = await addPrinter('Mittens', 12);
    const listed = (await send('GET', '/api/spools?search=12&material=', operator)).json();
    expect(listed.linked.spools.find((s: { id: string }) => s.id === '12')?.printer).toEqual({
      id: mittens.id,
      name: 'Mittens',
      printing: false,
    });
    const refused = await send('PUT', `/api/printers/${luna.id}/filament`, operator, {
      spoolId: '12',
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({
      code: 'spool_on_other_printer',
      printer: { id: mittens.id, name: 'Mittens' },
    });
    const taken = await send('PUT', `/api/printers/${luna.id}/filament`, operator, {
      spoolId: '12',
      takeFromPrinterId: mittens.id,
    });
    expect(taken.statusCode).toBe(200);
    await until('the spools moved', () => {
      return t.farm.view(luna.id)?.spool?.id === '12' && t.farm.view(mittens.id)?.spool === null;
    });
  });

  it('a spool another printer prints from is refused spool_printing', async () => {
    const tiger = await addPrinter('Tiger', null);
    const socks = await addPrinter('Socks', 40);
    socks.sim.setStatus({ print_stats: { state: 'printing', filename: 'laser-mouse.gcode' } });
    await until('Socks printing', () => t.farm.view(socks.id)?.state === 'printing');
    const refused = await send('PUT', `/api/printers/${tiger.id}/filament`, operator, {
      spoolId: '40',
      takeFromPrinterId: socks.id,
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({
      code: 'spool_printing',
      printer: { id: socks.id, name: 'Socks' },
    });
  });

  it('spool replaced takes the spool the person put on', async () => {
    const whiskers = await addPrinter('Whiskers', 50);
    const replaced = await send('POST', `/api/printers/${whiskers.id}/spool-replaced`, operator, {
      spoolId: '51',
    });
    expect(replaced.statusCode).toBe(200);
    await until('the new spool', () => t.farm.view(whiskers.id)?.spool?.id === '51');
  });
});
