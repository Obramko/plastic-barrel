import { rectangleBed } from '@plastic-barrel/core';
import { catSpoolStock, MoonrakerSim, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let viewer: string;
let spoolman: SimSpoolmanServer;
let sim: MoonrakerSim;
let printerId: string;
let profileId: string;
let whiteId: string;

async function until(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const put = (session: string, id: string, payload: object) =>
  t.app.inject({
    method: 'PUT',
    url: `/api/printers/${id}/loaded`,
    cookies: { pb_session: session },
    payload,
  });

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer(catSpoolStock(4)).start();
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await t.createUser('nala', 'mew-mew-nala', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  viewer = await t.login('nala', 'mew-mew-nala');
  await t.app.inject({
    method: 'POST',
    url: '/api/external-services',
    cookies: { pb_session: admin },
    payload: { type: 'spoolman', name: 'Shelf Spoolman', url: spoolman.url },
  });
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat 220', bed });
  const printerProfile = await t.models.createProfile({ modelId: model.id, name: 'Luna 0.4' });
  profileId = (
    await t.colours.createProfile({
      name: 'Cat PLA Basic',
      printerProfileId: printerProfile.id,
      material: 'PLA',
    })
  ).id;
  whiteId = (await t.colours.createNamed({ name: 'white', hex: '#f5f5f0' })).id;
  sim = await MoonrakerSim.start({ apiKey: 'cat-key', spoolman: spoolman.asPrinterSpoolman(1) });
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/printers',
    cookies: { pb_session: admin },
    payload: { name: 'Murka', baseUrl: sim.url, apiKey: 'cat-key' },
  });
  printerId = created.json().id;
  await until('Murka with spool 1', () => t.farm.view(printerId)?.spool?.id === '1');
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
  await spoolman?.close();
});

describe('unlinking a spool', () => {
  it('says what is loaded without tracking and clears the spool in Spoolman', async () => {
    const entries = [{ filamentProfileId: profileId, namedColourIds: [whiteId] }];
    const response = await put(operator, printerId, { kind: 'untracked', entries });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      spool: null,
      empty: null,
      untracked: { entries },
      untrackedLast: entries,
    });
    await until('no active spool in Spoolman', () => sim.activeSpoolId() === null);
  });

  it('leaves the printer empty', async () => {
    const response = await put(operator, printerId, { kind: 'empty' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      spool: null,
      untracked: null,
      empty: { by: 'by_hand' },
    });
  });

  it('refuses a list the farm cannot read', async () => {
    const bad = [
      [],
      [{ filamentProfileId: '00000000-0000-4000-8000-000000000000', namedColourIds: [] }],
      [{ filamentProfileId: profileId, namedColourIds: ['no-such-colour'] }],
      [
        { filamentProfileId: profileId, namedColourIds: [] },
        { filamentProfileId: profileId, namedColourIds: [whiteId] },
      ],
    ];
    for (const entries of bad) {
      const response = await put(operator, printerId, { kind: 'untracked', entries });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('invalid_entries');
    }
  });

  it('needs printers.operate and a known printer', async () => {
    expect((await put(viewer, printerId, { kind: 'empty' })).statusCode).toBe(403);
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect((await put(operator, unknown, { kind: 'empty' })).statusCode).toBe(404);
  });
});
