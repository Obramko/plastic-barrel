import { Readable } from 'node:stream';
import type { SchedulerPlate } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { catSpoolStock, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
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
    const slots = (await decision()).start.unmappedSlots;
    // What a printer takes next names the profile too, before any start waits.
    const { decisions } = (await send('GET', '/api/scheduler/next')).json();
    expect(decisions[0]).toMatchObject({ outcome: 'suggested', start: { unmappedSlots: slots } });
    expect(slots).toEqual([
      {
        slot: 0,
        tool: null,
        filamentProfileId: farm.pla,
        filamentProfileName: 'Cat PLA Black',
        suggestion: {
          from: { id: earlier, name: 'Cat PLA Black 18 September' },
          filamentIds: ['7', '9'],
          filaments: [
            { id: '7', name: 'Filament 7' },
            { id: '9', name: 'Filament 9' },
          ],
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
      { slot: 0, filamentProfileId: farm.pla, filamentId: '7', filamentName: 'Filament 7' },
      { slot: 0, filamentProfileId: farm.pla, filamentId: '9', filamentName: 'Filament 9' },
    ]);
    expect((await farm.t.colours.getProfile(farm.pla))?.filamentIds).toEqual(['7', '9']);
    await until('the start', async () => (await farm.t.runs.open(printerId)) !== null);
  });
});

describe('“Save this compatibility” of a start that waits', () => {
  let shop: PrintFarm;
  let spoolman: SimSpoolmanServer;
  let session: string;

  const ask = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) =>
    shop.t.app.inject({
      method,
      url,
      cookies: { pb_session: session },
      ...(payload === undefined ? {} : { payload }),
    });

  /** A printer with the spool, and a plate of a new profile that waits on it for a person. */
  async function waiting(name: string, spoolId: number, profileName: string) {
    const { id } = await shop.addPrinter(name, {}, undefined, undefined, {
      spoolman: spoolman.asPrinterSpoolman(spoolId),
    });
    await until('the spool', async () => shop.t.farm.view(id)?.spool?.filamentId != null);
    const profile = await shop.t.colours.createProfile({
      name: profileName,
      printerProfileId: shop.catTower,
      material: 'PLA',
    });
    const made = await shop.plateOf(`Wand handles on ${name}`);
    const version = await shop.t.plates.addVersion(made.id, {
      yields: { [shop.handle]: 4 },
      slots: [{ slot: 0, filamentProfileId: profile.id, grams: 41.3 }],
      bedTempC: 60,
      durationS: 3600,
    });
    const stored = await shop.t.files.put(Readable.from([Buffer.from('G1 X4\n')]), GCODE_KIND);
    await shop.t.database.db.transaction().execute(async (trx) => {
      await shop.t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
    });
    const { own } = await shop.t.queues.forPrinter(id);
    await shop.t.queues.addRow(
      own.find((queue) => queue.preset === 'manual')?.id ?? '',
      { plateIds: [made.id], targets: { [shop.handle]: 4 }, rules: {} },
      { newAt: 1 },
    );
    await shop.t.farm.setMode(id, 'auto');
    const start = async () =>
      (await ask('GET', '/api/scheduler/decisions'))
        .json()
        .decisions.find((one: { printerId: string }) => one.printerId === id);
    await until('the start to wait', async () => (await start())?.outcome === 'waiting');
    return { id, profileId: profile.id, start: (await start()).start };
  }
  const save = (id: string, body: Record<string, unknown> = { saveCompatibility: true }) =>
    ask('POST', `/api/printers/${id}/start-confirmation`, body);
  const linksOf = async (id: string) => (await shop.t.colours.getProfile(id))?.filamentIds;

  beforeAll(async () => {
    spoolman = await new SimSpoolmanServer(catSpoolStock(5)).start();
    shop = await printFarm();
    await shop.t.createUser('tabby', 'purr-purr-purr', ['admin']);
    session = await shop.t.login('tabby', 'purr-purr-purr');
    await ask('POST', '/api/external-services', {
      type: 'spoolman',
      name: 'Shelf Spoolman',
      url: spoolman.url,
    });
    const profile = await shop.t.colours.createProfile({
      name: 'Tabby PLA 18 September',
      printerProfileId: shop.catTower,
      material: 'PLA',
    });
    await shop.t.colours.linkProfile(profile.id, ['1', '2']);
    await ask('PUT', '/api/scheduler/mode', { mode: 'on' });
  });

  afterAll(async () => {
    await shop?.close();
    await spoolman?.close();
  });

  it('links every filament of the closest earlier profile when the loaded one is among them', async () => {
    const { id, profileId, start } = await waiting('Whiskers', 4, 'Tabby PLA 15 December');
    expect(start.unmappedSlots[0].suggestion.filaments).toEqual([
      { id: '1', name: 'Whisker Works Cat PLA Black' },
      { id: '2', name: 'Whisker Works Cat PLA Pink' },
    ]);
    const saved = await save(id);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().linked).toEqual([
      {
        slot: 0,
        filamentProfileId: profileId,
        filamentId: '1',
        filamentName: 'Whisker Works Cat PLA Black',
      },
      {
        slot: 0,
        filamentProfileId: profileId,
        filamentId: '2',
        filamentName: 'Whisker Works Cat PLA Pink',
      },
    ]);
    expect(await linksOf(profileId)).toEqual(['1', '2']);
  });

  it('leaves a profile alone that someone linked during the wait', async () => {
    const { id, profileId } = await waiting('Mittens', 4, 'Tabby PLA 16 December');
    await shop.t.colours.linkProfile(profileId, ['1']);
    // The next run may have started it already, since the profile has a link now.
    expect([200, 409]).toContain((await save(id)).statusCode);
    expect(await linksOf(profileId)).toEqual(['1']);
  });

  it('links the loaded filament alone when it is not among them', async () => {
    const { id, profileId } = await waiting('Socks', 3, 'Tabby PLA 17 December');
    expect((await save(id)).json().linked).toMatchObject([
      { filamentId: '4', filamentName: 'Whisker Works Plain PLA' },
    ]);
    expect(await linksOf(profileId)).toEqual(['4']);
  });

  it('links what the person named, when they did', async () => {
    const { id, profileId } = await waiting('Nala', 4, 'Tabby PLA 19 December');
    const links = [{ filamentProfileId: profileId, filamentIds: ['2'] }];
    expect((await save(id, { saveCompatibility: true, links })).statusCode).toBe(200);
    expect(await linksOf(profileId)).toEqual(['2']);
  });
});
