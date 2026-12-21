import { SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let viewer: string;
let spoolman: SimSpoolmanServer;
let black: string;

const PLA = { vendor: 'Whisker Works', material: 'PLA' };

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer({
    filaments: [
      { id: 1, name: 'Whiskers Black', ...PLA, colourHex: '141414' },
      { id: 2, name: 'Laser Mouse Night', ...PLA, colourHex: '1c1c1c' },
      { id: 3, name: 'Scratcher Pink', ...PLA, colourHex: 'FF88AA' },
      {
        id: 4,
        name: 'Tabby Black-Ginger',
        ...PLA,
        colourHex: null,
        multiColourHexes: ['000000', 'FF8800'],
        multiColourDirection: 'coaxial',
      },
      { id: 5, name: 'Feather Wand', ...PLA, colourHex: '2a6f3a' },
      { id: 6, name: 'Soot Mouse', ...PLA, colourHex: '000000' },
      { id: 7, name: 'Tom Black Matte', ...PLA, colourHex: '101010' },
      { id: 8, name: 'Tom Black Silk Glitter', ...PLA, colourHex: '101010' },
      { id: 9, name: 'Tom Glowing', ...PLA, colourHex: '88ff44' },
      { id: 10, name: 'Socks Matte', ...PLA, colourHex: '0f0f0f' },
    ],
    spools: [],
  }).start();
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await t.createUser('tom', 'meow-meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  viewer = await t.login('tom', 'meow-meow-meow');
  await send('POST', '/api/external-services', admin, {
    type: 'spoolman',
    name: 'Shelf Spoolman',
    url: spoolman.url,
  });
  black = (
    await send('POST', '/api/named-colours', admin, {
      name: 'Black',
      hex: '#000000',
      otherNames: ['чорний'],
    })
  ).json().id;
});

afterAll(async () => {
  await t?.close();
  await spoolman?.close();
});

function send(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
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

describe('colour suggestions', () => {
  it('suggest colours for filaments without one, from words and hex', async () => {
    const reply = await send('POST', '/api/filaments/colour-suggestions', operator, { ai: true });
    expect(reply.statusCode).toBe(200);
    const body = reply.json();
    expect(body.ai).toEqual({
      state: 'not_used',
      connection: null,
      reason: null,
      serving: null,
      unchecked: 0,
    });
    expect(body.rows).toContainEqual({
      filamentId: '1',
      suggestion: { colourId: black, newColour: null },
      signals: [
        { source: 'word', colourId: black, newColour: null, word: 'Black' },
        { source: 'hex', colourId: black, newColour: null, word: null },
      ],
      ticked: true,
      allowedColourIds: [black],
      effect: null,
    });
    expect(body.rows.find((row: { filamentId: string }) => row.filamentId === '2').ticked).toBe(
      false,
    );
    expect(body.newColours).toEqual([]);
    expect(body.withoutSuggestion).toHaveLength(3);
    expect(body.withoutSuggestion[0].allowedColourIds).toContain(black);
  });

  it('are for people who link filaments', async () => {
    const reply = await send('POST', '/api/filaments/colour-suggestions', viewer, { ai: false });
    expect(reply.statusCode).toBe(403);
  });
});

describe('applying colour links', () => {
  it('links each filament on its own and refuses a mixed combination', async () => {
    const reply = await send('POST', '/api/filaments/colour-links', operator, {
      newColours: [],
      links: [
        { filamentId: '1', colourId: black },
        { filamentId: '4', colourId: black },
        { filamentId: '2', colourId: black },
      ],
    });
    expect(reply.statusCode).toBe(200);
    const results = reply.json().results;
    expect(results).toEqual([
      { filamentId: '1', ok: true, colourId: black, code: null, error: null },
      {
        filamentId: '4',
        ok: false,
        colourId: null,
        code: 'mixed_combination',
        error: expect.any(String),
      },
      { filamentId: '2', ok: true, colourId: black, code: null, error: null },
    ]);
    const colour = reply.json().colours.find((entry: { id: string }) => entry.id === black);
    expect(colour.filamentIds).toEqual(['1', '2']);
  });

  it('creates a new colour once for all its filaments', async () => {
    const reply = await send('POST', '/api/filaments/colour-links', admin, {
      newColours: [{ key: 'moss', name: 'Moss', hex: '#2a6f3a' }],
      links: [
        { filamentId: '5', newColour: 'moss' },
        { filamentId: '6', newColour: 'moss' },
      ],
    });
    const body = reply.json();
    expect(body.results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true]);
    const moss = body.colours.find((entry: { name: string }) => entry.name === 'Moss');
    expect(moss).toMatchObject({ hex: '#2a6f3a', filamentIds: ['5', '6'] });
    expect(body.results[0].colourId).toBe(moss.id);
  });

  it('refuses new colours to people who cannot manage the catalog, and taken names', async () => {
    const reply = await send('POST', '/api/filaments/colour-links', operator, {
      newColours: [{ key: 'ginger', name: 'Ginger', hex: null }],
      links: [{ filamentId: '3', newColour: 'ginger' }],
    });
    expect(reply.json().results[0]).toMatchObject({ ok: false, code: 'forbidden' });
    const taken = await send('POST', '/api/filaments/colour-links', admin, {
      newColours: [{ key: 'чорний', name: 'Чорний', hex: null }],
      links: [{ filamentId: '3', newColour: 'чорний' }],
    });
    expect(taken.json().results[0]).toMatchObject({ ok: false, code: 'name_taken' });
  });

  it('fails a link to a colour deleted meanwhile, or a new colour it does not list', async () => {
    const gone = (
      await send('POST', '/api/named-colours', admin, { name: 'Gone', hex: null })
    ).json().id;
    await send('DELETE', `/api/named-colours/${gone}`, admin);
    const reply = await send('POST', '/api/filaments/colour-links', admin, {
      newColours: [],
      links: [
        { filamentId: '3', colourId: gone },
        { filamentId: '3', newColour: 'nowhere' },
      ],
    });
    expect(reply.json().results.map((result: { code: string }) => result.code)).toEqual([
      'not_found',
      'not_found',
    ]);
  });
});

const GONE = '00000000-0000-4000-8000-00000000dead';

describe('effects', () => {
  interface Row {
    filamentId: string;
    effect: { suggestion: { effectId: string | null }; signals: object[] } | null;
    ticked: boolean;
  }
  let matte: string;
  let glow: string;

  const effects = async () =>
    (await send('GET', '/api/filament-effects', admin)).json() as {
      id: string;
      builtin: string | null;
      name: string | null;
      filamentIds: string[];
    }[];
  const suggestions = async () =>
    (await send('POST', '/api/filaments/colour-suggestions', operator, { ai: false })).json();
  const apply = async (session: string, links: object[], newEffects: object[] = []) =>
    (
      await send('POST', '/api/filaments/colour-links', session, {
        newColours: [],
        newEffects,
        links,
      })
    ).json();
  const effectOf = async (filamentId: string) =>
    (await effects()).find((effect) => effect.filamentIds.includes(filamentId))?.id ?? null;
  const row = (list: Row[], filamentId: string) =>
    list.find((one) => one.filamentId === filamentId);

  beforeAll(async () => {
    const idOf = (list: Awaited<ReturnType<typeof effects>>, name: string) =>
      list.find((effect) => effect.builtin === name)?.id ?? '';
    const list = await effects();
    matte = idOf(list, 'matte');
    glow = idOf(list, 'glow');
  });

  it('are suggested beside colours; a row is ticked when all it sets is certain', async () => {
    await apply(operator, [{ filamentId: '10', colourId: black }]);
    const body = await suggestions();
    expect(row(body.rows, '7')).toMatchObject({
      effect: {
        suggestion: { effectId: matte, newEffect: null },
        signals: [{ source: 'word', effectId: matte, newEffect: null, word: 'Matte' }],
        certain: true,
      },
      ticked: true,
    });
    expect(row(body.rows, '8')).toMatchObject({ effect: { certain: false }, ticked: false });
    expect(row(body.withoutSuggestion, '9')).toMatchObject({
      effect: { suggestion: { effectId: glow } },
      ticked: true,
    });
    expect(body.coloured).toEqual([expect.objectContaining({ filamentId: '10', ticked: true })]);
    expect(body.newEffects).toEqual([]);
  });

  it('a filament called ordinary is not asked about again', async () => {
    const { results } = await apply(operator, [{ filamentId: '10', effectId: null }]);
    expect(results).toEqual([
      { filamentId: '10', ok: true, colourId: null, code: null, error: null },
    ]);
    expect((await suggestions()).coloured).toEqual([]);
  });

  it('a link sets the colour and the effect, and no effect when the colour is refused', async () => {
    const body = await apply(operator, [
      { filamentId: '7', colourId: black, effectId: matte },
      { filamentId: '4', colourId: black, effectId: matte },
    ]);
    expect(body.results).toMatchObject([
      { filamentId: '7', ok: true, colourId: black },
      { filamentId: '4', ok: false, code: 'mixed_combination' },
    ]);
    expect(body.effects.find((one: { id: string }) => one.id === matte).filamentIds).toEqual(['7']);
    expect(await effectOf('4')).toBeNull();
  });

  it('a link without an effect leaves the mark as it is', async () => {
    await apply(operator, [{ filamentId: '7', colourId: black }]);
    expect(await effectOf('7')).toBe(matte);
  });

  it('a deleted effect fails its own link, before the colour is set', async () => {
    const gone = (await send('POST', '/api/filament-effects', admin, { name: 'Gone' })).json().id;
    await send('DELETE', `/api/filament-effects/${gone}`, admin);
    const { results, colours } = await apply(operator, [
      { filamentId: '8', colourId: black, effectId: gone },
      { filamentId: '9', effectId: glow },
      { filamentId: '3' },
    ]);
    expect(results.map((one: { code: string | null }) => one.code)).toEqual([
      'not_found',
      null,
      'not_found',
    ]);
    expect(colours.find((one: { id: string }) => one.id === black).filamentIds).not.toContain('8');
    expect(await effectOf('9')).toBe(glow);
  });

  it('a deleted effect leaves no new colour behind', async () => {
    const answer = await send('POST', '/api/filaments/colour-links', admin, {
      newColours: [{ key: 'teal', name: 'Teal', hex: null }],
      links: [{ filamentId: '8', newColour: 'teal', effectId: GONE }],
    });
    const { results, colours } = answer.json();
    expect(results).toMatchObject([{ ok: false, code: 'not_found', colourId: null }]);
    expect(colours.some((one: { name: string }) => one.name === 'Teal')).toBe(false);
  });

  it('a new effect needs catalog.manage and is made once', async () => {
    const sun = [{ key: 'sun', name: 'Sun' }];
    const links = [
      { filamentId: '2', newEffect: 'sun' },
      { filamentId: '3', newEffect: 'sun' },
    ];
    const refused = await apply(operator, links, sun);
    expect(refused.results).toMatchObject([{ code: 'forbidden' }, { code: 'forbidden' }]);
    const made = await apply(admin, links, sun);
    expect(made.results).toMatchObject([{ ok: true }, { ok: true }]);
    const named = (await effects()).filter((effect) => effect.name === 'Sun');
    expect(named).toMatchObject([{ filamentIds: ['2', '3'] }]);
  });

  it('a new effect is not left behind by a refused colour', async () => {
    const { results } = await apply(
      admin,
      [{ filamentId: '4', colourId: black, newEffect: 'velvet' }],
      [{ key: 'velvet', name: 'Velvet' }],
    );
    expect(results).toMatchObject([{ code: 'mixed_combination' }]);
    expect((await effects()).some((effect) => effect.name === 'Velvet')).toBe(false);
  });
});
