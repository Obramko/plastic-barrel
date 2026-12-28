import { Readable } from 'node:stream';
import { rectangleBed, type SpoolmanFilament } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let spoolman: SimSpoolmanServer;
let luna: string;
let mittens: string;

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer({
    filaments: [
      {
        id: 1,
        name: 'Cat PLA Black',
        vendor: 'Whisker Works',
        material: 'PLA',
        colourHex: '000000',
      },
      {
        id: 2,
        name: 'Cat PLA Pink',
        vendor: 'Whisker Works',
        material: 'PLA',
        colourHex: 'FF88AA',
      },
      {
        id: 3,
        name: 'Tabby PETG Grey',
        vendor: 'Purr Plastics',
        material: 'PETG',
        colourHex: '888888',
      },
      {
        id: 4,
        name: 'Cat PLA Tabby',
        vendor: 'Whisker Works',
        material: 'PLA',
        colourHex: null,
        multiColourHexes: ['000000', 'FF8800'],
        multiColourDirection: 'coaxial',
      },
    ],
    spools: [
      {
        id: 21,
        filamentId: 1,
        remainingG: 640,
        initialG: 1000,
        registered: '2026-10-01T10:00:00Z',
      },
      {
        id: 22,
        filamentId: 2,
        remainingG: 1000,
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
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat 220', bed });
  luna = (await t.models.createProfile({ modelId: model.id, name: 'Luna 0.4' })).id;
  mittens = (await t.models.createProfile({ modelId: model.id, name: 'Mittens 0.6' })).id;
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

describe('named colours', () => {
  let black: string;

  it('an operator links a filament but cannot create a named colour', async () => {
    const refused = await send('POST', '/api/named-colours', operator, {
      name: 'black',
      hex: null,
    });
    expect(refused.statusCode).toBe(403);
    const created = await send('POST', '/api/named-colours', admin, { name: 'black', hex: '#000' });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toEqual({
      id: expect.any(String),
      name: 'black',
      hex: '#000000',
      otherNames: [],
      filamentIds: [],
      deleted: false,
    });
    black = created.json().id;
    const linked = await send('PUT', `/api/named-colours/${black}/filaments/1`, operator);
    expect(linked.statusCode).toBe(200);
    expect(linked.json().filamentIds).toEqual(['1']);
    const viewer = await send('GET', '/api/named-colours', operator);
    expect(viewer.json()).toEqual([linked.json()]);
  });

  it('refuses a coextruded filament in a colour of single colours, and an unknown one', async () => {
    const mixed = await send('PUT', `/api/named-colours/${black}/filaments/4`, operator);
    expect(mixed.statusCode).toBe(409);
    expect(mixed.json().code).toBe('mixed_combination');
    const unknown = await send('PUT', `/api/named-colours/${black}/filaments/99`, operator);
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe('unknown_filament');
  });

  it('keeps other names, each word pointing at one colour', async () => {
    const words = await send('PATCH', `/api/named-colours/${black}`, admin, {
      otherNames: ['чорний', ' noir '],
    });
    expect(words.statusCode).toBe(200);
    expect(words.json().otherNames).toEqual(['чорний', 'noir']);
    const taken = await send('POST', '/api/named-colours', admin, {
      name: 'ginger',
      hex: null,
      otherNames: ['Чорний'],
    });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe('name_taken');
  });

  it('renames, unlinks and deletes a named colour', async () => {
    const renamed = await send('PATCH', `/api/named-colours/${black}`, admin, {
      name: 'black with glitter',
    });
    expect(renamed.json().name).toBe('black with glitter');
    const unlinked = await send('DELETE', `/api/named-colours/${black}/filaments/1`, operator);
    expect(unlinked.json().filamentIds).toEqual([]);
    expect((await send('DELETE', `/api/named-colours/${black}`, admin)).statusCode).toBe(204);
    expect((await send('DELETE', `/api/named-colours/${black}`, admin)).statusCode).toBe(404);
  });

  it('says which order or queue keeps a colour, and keeps the name of a deleted one', async () => {
    const ginger = await send('POST', '/api/named-colours', admin, { name: 'ginger', hex: '#f80' });
    const { id } = ginger.json();
    const part = await t.parts.create('Laser mouse tail');
    const roleId = part.roles[0]?.id;
    const order = (values: string[]) =>
      send('POST', '/api/orders', admin, {
        name: 'Ginger tails',
        target: { kind: 'part', partId: part.id, count: 2 },
        deadline: null,
        customerId: null,
        parts: [
          {
            partId: part.id,
            margin: null,
            rules: [{ roleId, materials: null, mode: 'named', values }],
          },
        ],
      });
    const made = await order([id]);
    expect(made.statusCode, made.body).toBe(201);
    const refused = await send('DELETE', `/api/named-colours/${id}`, admin);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({
      code: 'named_colour_in_use',
      usage: { order: { id: made.json().id, name: 'Ginger tails' }, queue: null },
    });

    await send('POST', `/api/orders/${made.json().id}/cancel`, admin);
    expect((await send('DELETE', `/api/named-colours/${id}`, admin)).statusCode).toBe(204);
    const list = async (query: string) =>
      (await send('GET', `/api/named-colours${query}`, operator)).json() as { id: string }[];
    expect((await list('')).some((colour) => colour.id === id)).toBe(false);
    expect((await list('?includeDeleted=true')).find((colour) => colour.id === id)).toMatchObject({
      name: 'ginger',
      deleted: true,
    });

    const unknown = await order([id]);
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe('unknown_colour');
  });
});

describe('filament profiles', () => {
  let basic: string;

  it('creates a profile once per printer profile and refuses another material', async () => {
    const created = await send('POST', '/api/filament-profiles', admin, {
      name: 'Cat PLA Basic',
      printerProfileId: luna,
      material: 'PLA',
    });
    expect(created.statusCode).toBe(201);
    basic = created.json().id;
    const again = await send('POST', '/api/filament-profiles', admin, {
      name: 'Cat PLA Basic',
      printerProfileId: luna,
      material: 'PLA',
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(basic);
    const mismatch = await send('POST', '/api/filament-profiles', admin, {
      name: 'Cat PLA Basic',
      printerProfileId: luna,
      material: 'PETG',
    });
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().code).toBe('material_mismatch');
    await send('POST', '/api/filament-profiles', admin, {
      name: 'Cat PLA Basic',
      printerProfileId: mittens,
      material: 'PLA',
    });
    const onLuna = await send('GET', `/api/filament-profiles?printerProfileId=${luna}`, operator);
    expect(onLuna.json().map((profile: { id: string }) => profile.id)).toEqual([basic]);
  });

  it('proposes the links of the closest profile, without filaments Spoolman lacks', async () => {
    const ids: string[] = [];
    for (const name of ['Purr PETG 18 September', 'Purr PETG 15 December']) {
      const created = await send('POST', '/api/filament-profiles', admin, {
        name,
        printerProfileId: luna,
        material: 'PETG',
      });
      ids.push(created.json().id);
    }
    const [september, december] = ids;
    const suggested = async () =>
      (await send('GET', '/api/filament-profiles/link-suggestions', operator)).json();
    const link = (filamentIds: string[]) =>
      send('POST', `/api/filament-profiles/${september}/filaments`, operator, { filamentIds });
    await link(['99']);
    expect(await suggested()).toEqual([]);
    await link(['3']);
    expect(await suggested()).toEqual([
      {
        filamentProfileId: december,
        from: { id: september, name: 'Purr PETG 18 September' },
        filamentIds: ['3'],
      },
    ]);
    for (const id of ids) await send('DELETE', `/api/filament-profiles/${id}`, admin);
  });

  it('names the profiles without links that plates in use print with', async () => {
    const add = async (name: string) =>
      (
        await send('POST', '/api/filament-profiles', admin, {
          name,
          printerProfileId: luna,
          material: 'PETG',
        })
      ).json().id as string;
    const old = await add('Purr PETG 31 July');
    const fresh = await add('Purr PETG 20 December');
    const handle = await t.parts.create('Wand handle');
    const plate = await t.plates.create({
      name: 'Wand handles x2',
      printerProfileId: luna,
      requiredTags: [],
    });
    const slice = async (filamentProfileId: string) => {
      const version = await t.plates.addVersion(plate.id, {
        yields: { [handle.id]: 2 },
        slots: [{ slot: 0, filamentProfileId, grams: 10 }],
        durationS: 3600,
        bedTempC: 70,
      });
      const stored = await t.files.put(
        Readable.from([Buffer.from(`G1 X${version.number}\n`)]),
        GCODE_KIND,
      );
      await t.database.db
        .transaction()
        .execute((trx) => t.plateFiles.attach(trx, version.id, 'marked', stored.sha256));
    };
    const unlinked = async () =>
      (await send('GET', '/api/filament-profiles/unlinked', operator)).json();
    await slice(old);
    expect(await unlinked()).toEqual([{ id: old, name: 'Purr PETG 31 July', plates: 1 }]);
    // The plate prints its newest version, so the profile of the one before it is not needed.
    await slice(fresh);
    expect(await unlinked()).toEqual([{ id: fresh, name: 'Purr PETG 20 December', plates: 1 }]);
    await t.plates.update(plate.id, { archived: true });
    expect(await unlinked()).toEqual([]);
    await t.plates.update(plate.id, { archived: false });
    await send('POST', `/api/filament-profiles/${fresh}/filaments`, operator, {
      filamentIds: ['3'],
    });
    expect(await unlinked()).toEqual([]);
  });

  it('links several filaments at once and says whether one is compatible', async () => {
    const compatibility = async (filamentId: string) =>
      (
        await send(
          'GET',
          `/api/filament-profiles/${basic}/compatibility?filamentId=${filamentId}`,
          operator,
        )
      ).json().compatibility;
    expect(await compatibility('1')).toBe('unknown');
    const linked = await send('POST', `/api/filament-profiles/${basic}/filaments`, operator, {
      filamentIds: ['1', '2'],
    });
    expect(linked.json().filamentIds).toEqual(['1', '2']);
    expect(await compatibility('1')).toBe('linked');
    expect(await compatibility('3')).toBe('not_linked');
    const unlinked = await send('DELETE', `/api/filament-profiles/${basic}/filaments/2`, operator);
    expect(unlinked.json().filamentIds).toEqual(['1']);
    expect(
      (
        await send('POST', '/api/filament-profiles', operator, {
          name: 'Cat PLA Silk',
          printerProfileId: luna,
          material: 'PLA',
        })
      ).statusCode,
    ).toBe(403);
  });

  it('the filament list filters by material and leaves out filaments already linked to the profile', async () => {
    const pink = (
      await send('POST', '/api/named-colours', admin, { name: 'pink', hex: '#ff88aa' })
    ).json();
    await send('PUT', `/api/named-colours/${pink.id}/filaments/2`, operator);
    const listed = await send(
      'GET',
      `/api/spoolman/filaments?material=pla&notLinkedTo=${basic}`,
      operator,
    );
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toEqual({
      spoolman: 'available',
      total: 4,
      filaments: [
        {
          id: '2',
          name: 'Cat PLA Pink',
          vendor: 'Whisker Works',
          material: 'PLA',
          colourHex: '#ff88aa',
          multiColourHexes: null,
          multiColourKind: null,
          namedColour: { id: pink.id, name: 'pink' },
          effect: null,
          ordinary: false,
        },
        expect.objectContaining({ id: '4', namedColour: null }),
      ],
    });
    const byMaker = await send('GET', '/api/spoolman/filaments?maker=purr%20plastics', operator);
    expect(byMaker.json().filaments.map((f: { id: string }) => f.id)).toEqual(['3']);
    const bySearch = await send('GET', '/api/spoolman/filaments?search=PINK', operator);
    expect(bySearch.json().filaments.map((f: { id: string }) => f.id)).toEqual(['2']);
    const byColour = await send('GET', `/api/spoolman/filaments?colour=${pink.id}`, operator);
    expect(byColour.json().filaments.map((f: { id: string }) => f.id)).toEqual(['2']);
    const unnamed = await send('GET', '/api/spoolman/filaments?colour=none', operator);
    expect(unnamed.json().filaments.map((f: { id: string }) => f.id)).toEqual(['1', '3', '4']);
  });

  it('deletes a profile nothing uses, and says where a used one is used', async () => {
    const make = async (name: string) =>
      (
        await send('POST', '/api/filament-profiles', admin, {
          name,
          printerProfileId: luna,
          material: 'PLA',
        })
      ).json().id as string;
    const spare = await make('Cat PLA Spare');
    const used = await make('Cat PLA Black');
    const handle = await t.parts.create('Delete route handle');
    const plate = await t.plates.create({
      name: 'Wand handles x2',
      printerProfileId: luna,
      requiredTags: [],
    });
    await t.plates.addVersion(plate.id, {
      yields: { [handle.id]: 2 },
      slots: [{ slot: 0, filamentProfileId: used, grams: 10 }],
    });

    expect((await send('DELETE', `/api/filament-profiles/${spare}`, operator)).statusCode).toBe(
      403,
    );
    const refused = await send('DELETE', `/api/filament-profiles/${used}`, admin);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({
      error: expect.any(String),
      code: 'filament_profile_in_use',
      usage: { plateVersions: 1, plates: [{ id: plate.id, name: 'Wand handles x2' }] },
    });
    expect((await send('DELETE', `/api/filament-profiles/${spare}`, admin)).statusCode).toBe(204);
    const gone = await send('DELETE', `/api/filament-profiles/${spare}`, admin);
    expect(gone.statusCode).toBe(404);
    expect(gone.json().code).toBe('filament_profile_not_found');
    const names = (await send('GET', '/api/filament-profiles', admin))
      .json()
      .map((profile: { name: string }) => profile.name);
    expect(names).toContain('Cat PLA Black');
    expect(names).not.toContain('Cat PLA Spare');
  });

  it('the filament list says unavailable when Spoolman cannot be reached', async () => {
    spoolman.setDown(true);
    t.clock.advance(61_000);
    const listed = await send('GET', '/api/spoolman/filaments', operator);
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toMatchObject({ spoolman: 'unavailable', total: 4 });
    spoolman.setDown(false);
  });
});

describe('the colour rule preview', () => {
  // The list read while Spoolman was down above is kept for a minute.
  beforeAll(() => t.clock.advance(61_000));
  const preview = (payload: Record<string, unknown>) =>
    send('POST', '/api/colour-rules/preview', operator, payload);
  let night: string;

  it('a hex rule lists the filaments close enough with their spools on hand', async () => {
    const response = await preview({ materials: ['PLA'], mode: 'hex', values: ['#000000'] });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      spoolman: 'available',
      groups: [
        {
          value: '#000000',
          filaments: [
            {
              id: '1',
              name: 'Cat PLA Black',
              colourHex: '#000000',
              inSpoolman: true,
              spools: [{ id: '21', remainingG: 640, spoolmanG: 640, correction: null }],
            },
          ],
        },
      ],
    });
    const grey = await preview({ materials: null, mode: 'hex', values: ['#7f7f7f'], deltaE: 5 });
    expect(grey.json().groups[0].filaments.map((f: { id: string }) => f.id)).toEqual(['3']);
    const strict = await preview({
      materials: null,
      mode: 'hex',
      values: ['#7f7f7f'],
      deltaE: 0.5,
    });
    expect(strict.json().groups[0].filaments).toEqual([]);
  });

  it('a named colour with only PETG keeps only the PETG filament', async () => {
    night = (await send('POST', '/api/named-colours', admin, { name: 'night', hex: null })).json()
      .id;
    await send('PUT', `/api/named-colours/${night}/filaments/1`, operator);
    await send('PUT', `/api/named-colours/${night}/filaments/3`, operator);
    const petg = await preview({ materials: ['petg'], mode: 'named', values: [night] });
    expect(petg.json().groups[0].filaments.map((f: { id: string }) => f.id)).toEqual(['3']);
    const both = await preview({ materials: ['PLA', 'PETG'], mode: 'named', values: [night] });
    expect(both.json().groups[0].filaments.map((f: { id: string }) => f.id)).toEqual(['1', '3']);
  });

  it('any with materials lists every filament of those materials as one group', async () => {
    const any = await preview({ materials: ['PETG'], mode: 'any', values: [] });
    expect(any.json().groups).toEqual([
      { value: null, filaments: [expect.objectContaining({ id: '3' })] },
    ]);
  });

  it('a rule without a materials field or with an empty list is refused', async () => {
    for (const payload of [
      { mode: 'any', values: [] },
      { materials: [], mode: 'any', values: [] },
    ]) {
      const response = await preview(payload);
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('materials_required');
    }
  });

  it('a rule with effects lists only filaments that have them', async () => {
    const matte = (await t.effects.list()).find((effect) => effect.builtin === 'matte')?.id ?? '';
    await t.effects.mark('1', matte, new Map([['1', {} as SpoolmanFilament]]));
    const ids = async (rule: Record<string, unknown>) =>
      (await preview({ materials: ['PLA'], values: [], ...rule }))
        .json()
        .groups.map((group: { filaments: { id: string }[] }) => group.filaments.map((f) => f.id));
    expect(await ids({ mode: 'any', effects: ['ordinary'] })).toEqual([['2', '4']]);
    expect(await ids({ mode: 'any', effects: [matte] })).toEqual([['1']]);
    expect(await ids({ mode: 'named', values: [night], effects: [matte] })).toEqual([['1']]);
    expect(await ids({ mode: 'any', effects: null })).toEqual([['1', '2', '4']]);
  });

  it('a filament no longer in Spoolman stays in its group and the preview marks it', async () => {
    spoolman.filaments.delete(3);
    t.clock.advance(61_000);
    const response = await preview({ materials: null, mode: 'named', values: [night] });
    expect(response.json().groups[0].filaments).toEqual([
      expect.objectContaining({ id: '1', inSpoolman: true }),
      { id: '3', name: '', colourHex: null, inSpoolman: false, spools: [] },
    ]);
  });
});
