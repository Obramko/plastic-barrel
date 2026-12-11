import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let viewer: string;
let stray: string;
let mittens: string;
let whiskers: string;
let ginger: string;

const at = (time: string) => new Date(`2026-11-12T${time}:00Z`);

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('stray', 'hiss-hiss', []);
  viewer = await t.login('socks', 'meow-meow');
  stray = await t.login('stray', 'hiss-hiss');
  const create = (name: string) =>
    t.printers.create({
      adapter: 'moonraker',
      name,
      baseUrl: `http://${name.toLowerCase()}.local`,
      apiKey: null,
    });
  mittens = (await create('Mittens')).id;
  whiskers = (await create('Whiskers')).id;
  ginger = (await create('Ginger')).id;
  await t.spoolHistory.record(
    mittens,
    [{ tool: null, spool: { id: '7', filamentId: '3' } }],
    at('08:00'),
    'printer',
  );
  await t.spoolHistory.record(
    mittens,
    [{ tool: null, spool: { id: '12', filamentId: '5' } }],
    at('10:00'),
    'picked',
  );
  await t.spoolHistory.record(
    whiskers,
    [{ tool: 1, spool: { id: '15', filamentId: null } }],
    at('09:00'),
    'printer',
  );
  await t.spoolHistory.record(
    ginger,
    [{ tool: null, spool: { material: 'PETG', colour: 'black' } }],
    at('11:00'),
    'picked',
  );
});

afterAll(async () => {
  await t?.close();
});

const get = (session: string, query = '') =>
  t.app.inject({
    method: 'GET',
    url: `/api/spool-history${query}`,
    cookies: { pb_session: session },
  });

describe('GET /api/spool-history', () => {
  it('lists the stretches of every printer, in the order they began', async () => {
    const response = await get(viewer);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([
      {
        printerId: mittens,
        tool: null,
        spoolId: '7',
        filamentId: '3',
        manual: null,
        untracked: null,
        loadedAt: '2026-11-12T08:00:00.000Z',
        loadedBy: 'printer',
        unloadedAt: '2026-11-12T10:00:00.000Z',
        unloadedBy: 'picked',
      },
      {
        printerId: whiskers,
        tool: 1,
        spoolId: '15',
        filamentId: null,
        manual: null,
        untracked: null,
        loadedAt: '2026-11-12T09:00:00.000Z',
        loadedBy: 'printer',
        unloadedAt: null,
        unloadedBy: null,
      },
      {
        printerId: mittens,
        tool: null,
        spoolId: '12',
        filamentId: '5',
        manual: null,
        untracked: null,
        loadedAt: '2026-11-12T10:00:00.000Z',
        loadedBy: 'picked',
        unloadedAt: null,
        unloadedBy: null,
      },
      {
        printerId: ginger,
        tool: null,
        spoolId: null,
        filamentId: null,
        manual: { material: 'PETG', colour: 'black' },
        untracked: null,
        loadedAt: '2026-11-12T11:00:00.000Z',
        loadedBy: 'picked',
        unloadedAt: null,
        unloadedBy: null,
      },
    ]);
  });

  it('narrows to one printer and to the stretches that overlap a time span', async () => {
    const response = await get(
      viewer,
      `?printerId=${mittens}&from=2026-11-12T08:30:00Z&to=2026-11-12T09:30:00Z`,
    );
    expect(response.json().map((s: { spoolId: string | null }) => s.spoolId)).toEqual(['7']);
    const after = await get(viewer, `?printerId=${mittens}&from=2026-11-12T10:00:00Z`);
    expect(after.json().map((s: { spoolId: string | null }) => s.spoolId)).toEqual(['12']);
  });

  it('shows filament without tracking with its list, after the spool it was unlinked from', async () => {
    const { id } = await t.printers.create({
      adapter: 'moonraker',
      name: 'Murka',
      baseUrl: 'http://murka.local',
      apiKey: null,
    });
    const entries = [
      {
        filamentProfileId: '00000000-0000-4000-8000-000000000311',
        namedColourIds: ['00000000-0000-4000-8000-000000000321'],
      },
      { filamentProfileId: '00000000-0000-4000-8000-000000000312', namedColourIds: [] },
    ];
    const spool = { id: '20', filamentId: '3' };
    await t.spoolHistory.record(id, [{ tool: null, spool }], at('12:00'), 'picked');
    await t.spoolHistory.record(
      id,
      [{ tool: null, spool: { untracked: entries } }],
      at('13:00'),
      'unlinked',
    );
    const response = await get(viewer, `?printerId=${id}`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([
      {
        printerId: id,
        tool: null,
        spoolId: '20',
        filamentId: '3',
        manual: null,
        untracked: null,
        loadedAt: '2026-11-12T12:00:00.000Z',
        loadedBy: 'picked',
        unloadedAt: '2026-11-12T13:00:00.000Z',
        unloadedBy: 'unlinked',
      },
      {
        printerId: id,
        tool: null,
        spoolId: null,
        filamentId: null,
        manual: null,
        untracked: entries,
        loadedAt: '2026-11-12T13:00:00.000Z',
        loadedBy: 'unlinked',
        unloadedAt: null,
        unloadedBy: null,
      },
    ]);
  });

  it('refuses a span that ends before it begins, and anyone who cannot see printers', async () => {
    const backwards = await get(viewer, '?from=2026-11-12T10:00:00Z&to=2026-11-12T09:00:00Z');
    expect(backwards.statusCode).toBe(400);
    expect((await get(stray)).statusCode).toBe(403);
  });
});
