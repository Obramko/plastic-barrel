import { SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let viewer: string;
let spoolman: SimSpoolmanServer;

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer({
    filaments: [
      { id: 7, name: 'Tabby Glow', vendor: 'Purr', material: 'PLA', colourHex: 'FF8800' },
      { id: 8, name: 'Tabby Plain', vendor: 'Purr', material: 'PLA', colourHex: 'FF8800' },
    ],
    spools: [
      {
        id: 21,
        filamentId: 7,
        remainingG: 640,
        initialG: 1000,
        registered: '2026-12-01T10:00:00Z',
      },
    ],
  }).start();
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  viewer = await t.login('socks', 'meow-meow');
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
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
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

interface EffectOut {
  id: string;
  builtin: string | null;
  name: string | null;
  otherNames: string[];
  filamentIds: string[];
  deleted: boolean;
}

async function builtin(name: string): Promise<EffectOut> {
  const list = (await send('GET', '/api/filament-effects', viewer)).json() as EffectOut[];
  const found = list.find((effect) => effect.builtin === name);
  if (found === undefined) throw new Error(`no ${name}`);
  return found;
}

describe('the farm’s effects', () => {
  it('starts with the built-in ones, which everyone signed in reads', async () => {
    const listed = await send('GET', '/api/filament-effects', viewer);
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toHaveLength(12);
    expect(await builtin('glow')).toMatchObject({
      name: null,
      otherNames: ['glow', 'glowing', 'світний'],
      filamentIds: [],
    });
  });

  it('adds, renames and deletes an effect with catalog.manage only', async () => {
    const body = { name: 'Photochromic', otherNames: ['uv change'] };
    expect((await send('POST', '/api/filament-effects', operator, body)).statusCode).toBe(403);
    const added = await send('POST', '/api/filament-effects', admin, body);
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ ...body, builtin: null, filamentIds: [] });
    const { id } = added.json();
    const taken = await send('POST', '/api/filament-effects', admin, { name: 'UV Change' });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe('name_taken');
    const renamed = await send('PATCH', `/api/filament-effects/${id}`, admin, { name: 'Sun' });
    expect(renamed.json()).toMatchObject({ name: 'Sun', otherNames: ['uv change'] });
    expect((await send('DELETE', `/api/filament-effects/${id}`, operator)).statusCode).toBe(403);
    expect((await send('DELETE', `/api/filament-effects/${id}`, admin)).statusCode).toBe(204);
    const gone = await send('DELETE', `/api/filament-effects/${id}`, admin);
    expect(gone.statusCode).toBe(404);
    expect(gone.json().code).toBe('filament_effect_not_found');
  });

  it('says which order keeps an effect from being deleted', async () => {
    const { id } = await builtin('wood');
    const part = await t.parts.create('Scratching post');
    const rule = { roleId: part.roles[0]?.id, materials: null, mode: 'any', values: [] };
    const order = await send('POST', '/api/orders', admin, {
      name: 'Oak posts',
      target: { kind: 'part', partId: part.id, count: 2 },
      deadline: null,
      customerId: null,
      parts: [{ partId: part.id, margin: null, rules: [{ ...rule, effects: [id] }] }],
    });
    expect(order.statusCode, order.body).toBe(201);
    const refused = await send('DELETE', `/api/filament-effects/${id}`, admin);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({
      code: 'filament_effect_in_use',
      usage: { order: { id: order.json().id, name: 'Oak posts' }, queue: null },
    });

    // A cancelled order keeps nothing; the list that includes deleted ones still has the name.
    await send('POST', `/api/orders/${order.json().id}/cancel`, admin);
    expect((await send('DELETE', `/api/filament-effects/${id}`, admin)).statusCode).toBe(204);
    const list = async (query: string) =>
      (await send('GET', `/api/filament-effects${query}`, viewer)).json() as EffectOut[];
    expect((await list('')).some((effect) => effect.id === id)).toBe(false);
    expect((await list('?includeDeleted=true')).find((effect) => effect.id === id)).toMatchObject({
      builtin: 'wood',
      filamentIds: [],
      deleted: true,
    });
    const added = await send('POST', '/api/filament-effects', admin, { name: 'Wood' });
    expect(added.json()).toMatchObject({ id, builtin: 'wood', name: null, deleted: false });
  });

  it('gives a built-in effect its own name back with null', async () => {
    const { id } = await builtin('neon');
    const renamed = await send('PATCH', `/api/filament-effects/${id}`, admin, { name: 'Bright' });
    expect(renamed.json().name).toBe('Bright');
    const back = await send('PATCH', `/api/filament-effects/${id}`, admin, { name: null });
    expect(back.json().name).toBeNull();
  });
});

describe('the effect of a filament', () => {
  const listed = async (search = '') =>
    (await send('GET', `/api/spoolman/filaments?search=${encodeURIComponent(search)}`, viewer))
      .json()
      .filaments.map((one: { id: string; effect: unknown; ordinary: boolean }) => ({
        id: one.id,
        effect: one.effect,
        ordinary: one.ordinary,
      }));

  it('is set with filaments.map, and shows on the filament, its spools and in the search', async () => {
    const { id } = await builtin('glow');
    const refused = await send('PUT', '/api/filaments/7/effect', viewer, { effectId: id });
    expect(refused.statusCode).toBe(403);
    const effect = { id, builtin: 'glow', name: null };
    const set = await send('PUT', '/api/filaments/7/effect', operator, { effectId: id });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toEqual({ effect, ordinary: false });
    expect(await listed()).toEqual([
      { id: '7', effect, ordinary: false },
      { id: '8', effect: null, ordinary: false },
    ]);
    expect((await listed('світн')).map((one: { id: string }) => one.id)).toEqual(['7']);
    const spools = await send('GET', '/api/spools?search=glow', viewer);
    expect(spools.json().linked.spools[0].filament).toMatchObject({ effect, ordinary: false });
    expect((await builtin('glow')).filamentIds).toEqual(['7']);
  });

  it('null is a person’s word that the filament is ordinary', async () => {
    const set = await send('PUT', '/api/filaments/7/effect', operator, { effectId: null });
    expect(set.json()).toEqual({ effect: null, ordinary: true });
    expect((await listed())[0]).toEqual({ id: '7', effect: null, ordinary: true });
  });

  it('refuses an effect or a filament the farm does not have', async () => {
    const { id } = await builtin('glow');
    const noFilament = await send('PUT', '/api/filaments/99/effect', operator, { effectId: id });
    expect(noFilament.statusCode).toBe(400);
    expect(noFilament.json().code).toBe('unknown_filament');
    const noEffect = await send('PUT', '/api/filaments/7/effect', operator, {
      effectId: '00000000-0000-4000-8000-00000000cafe',
    });
    expect(noEffect.statusCode).toBe(404);
    expect(noEffect.json().code).toBe('filament_effect_not_found');
  });
});

describe('a kiosk', () => {
  it('reads the effects, as its spool picker does the colours', async () => {
    const made = await send('POST', '/api/kiosks', admin, { name: 'Farm screen', kind: 'touch' });
    const pairing = (await t.app.inject({ method: 'POST', url: '/api/kiosk/pairings' })).json();
    const approved = await send('POST', `/api/kiosk/pairings/${pairing.code}/approve`, admin, {
      kioskId: made.json().id,
      screenName: 'By the rack',
    });
    expect(approved.statusCode).toBeLessThan(300);
    const claimed = await t.app.inject({
      method: 'POST',
      url: '/api/kiosk/pairings/claim',
      payload: { secret: pairing.secret },
    });
    const cookie = claimed.cookies.find((one) => one.name === 'pb_session')?.value ?? '';
    expect((await send('GET', '/api/filament-effects', cookie)).statusCode).toBe(200);
  });
});
