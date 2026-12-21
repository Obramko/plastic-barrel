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
    expect(body.ai).toEqual({ state: 'not_used', connection: null, reason: null, serving: null });
    expect(body.rows).toContainEqual({
      filamentId: '1',
      suggestion: { colourId: black, newColour: null },
      signals: [
        { source: 'word', colourId: black, newColour: null, word: 'Black' },
        { source: 'hex', colourId: black, newColour: null, word: null },
      ],
      ticked: true,
      allowedColourIds: [black],
    });
    expect(body.rows.find((row: { filamentId: string }) => row.filamentId === '2').ticked).toBe(
      false,
    );
    expect(body.newColours).toEqual([]);
    expect(body.withoutSuggestion).toHaveLength(2);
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
