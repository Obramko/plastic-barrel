import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { rectangleBed } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';
import { UploadService } from '../uploads.ts';

/** The AI's hints for a file's unknown objects (part suggestions spec). */

let t: TestApp;
let uploads: UploadService;
let whiskers: string;
let admin: string;
let viewer: string;
let profileId: string;
let connectionId: string;
let handle: string;
/** The bodies the fake provider got, and what it answers next. */
let asked: string[] = [];
let answer: () => Response | Promise<Response>;

const says = (answers: unknown[]) => () =>
  new Response(
    JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answers }) } }] }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );

const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init);
  asked.push(await request.text());
  return Promise.race([
    Promise.resolve(answer()),
    new Promise<never>((_, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason));
    }),
  ]);
}) as typeof fetch;

const WAND = readFileSync(
  new URL('../../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode', import.meta.url),
  'utf8',
);

let sliced = 0;
async function receive(objects: string[], name: string) {
  const lines = WAND.split('\n');
  const at = lines.findIndex((line) => line.startsWith('EXCLUDE_OBJECT_DEFINE'));
  const rest = lines.filter((line) => !line.startsWith('EXCLUDE_OBJECT_DEFINE'));
  rest.splice(at, 0, ...objects.map((o) => `EXCLUDE_OBJECT_DEFINE NAME=${o} CENTER=10,10`));
  sliced += 1;
  const bytes = Buffer.from(`${rest.join('\n')}; sliced ${sliced}\n`);
  const file = await t.files.put(Readable.from([bytes]), GCODE_KIND);
  const result = await uploads.receive(file, {
    name,
    source: 'slicer',
    by: whiskers,
    endpoint: { id: null, profileId },
  });
  if (result.kind !== 'waiting') throw new Error(`answered ${result.kind}`);
  return result.upload;
}

function send(
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  session = admin,
  payload?: Record<string, unknown>,
) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
}

const use = (id: string | null, sends?: string[]) =>
  send('PUT', '/api/settings/ai-uses/part_suggestions', admin, {
    connectionId: id,
    ...(sends === undefined ? {} : { sends }),
  });
const suggest = (id: string, session = admin) =>
  send('POST', `/api/uploads/${id}/part-suggestions`, session);

beforeAll(async () => {
  t = await createTestApp({ aiFetch: fakeFetch, aiLimitMs: 300 });
  whiskers = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  await t.createUser('mittens', 'mew-mew-mew', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('mittens', 'mew-mew-mew');
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  profileId = (
    await t.models.createProfile({
      modelId: model.id,
      name: 'Cat Tower 0.4',
      variant: '0.4',
      nozzleDiameters: [0.4],
    })
  ).id;
  uploads = new UploadService(t);
  const first = await receive(['WAND_HANDLE.stl_id_0_copy_0'], 'handle.gcode');
  const pla = (await t.colours.listProfiles({ printerProfileId: profileId })).find(
    (profile) => profile.name === 'Cat PLA Black',
  );
  const version = await uploads.confirm(
    first.id,
    {
      profileId,
      plate: { name: 'Handles', requiredTags: [] },
      objects: [{ object: 'WAND_HANDLE.stl_id_0_copy_0', newPart: { name: 'Ручка' } }],
      slots: [{ slot: 0, filamentProfileId: pla?.id ?? '', grams: 10, feed: 'tool' }],
      durationS: 600,
      bedTempC: 60,
    },
    whiskers,
  );
  handle = Object.keys(version.yields)[0] ?? '';
  await t.products.create({
    name: 'Cat wand toy',
    customerId: null,
    lines: [{ partId: handle, quantity: 1, margin: null }],
  });
  const added = await send('POST', '/api/settings/ai-connections', admin, {
    name: 'Tabby',
    preset: 'kilo',
    model: 'tabby-1',
    acceptsImages: false,
  });
  connectionId = added.json().id;
});

beforeEach(() => {
  asked = [];
  answer = says([]);
});

afterAll(async () => {
  await t?.close();
});

describe('the use', () => {
  it('sends nothing before a connection is picked', async () => {
    const upload = await receive(['Bell.stl'], 'bell.gcode');
    expect((await send('GET', `/api/uploads/${upload.id}`)).json().partSuggestionsBy).toBeNull();
    const reply = await suggest(upload.id);
    expect(reply.json()).toEqual({
      ai: { state: 'not_used', connection: null, reason: null },
      suggestions: [],
    });
    expect(asked).toEqual([]);
  });

  it('lists what it may send and what the farm allowed', async () => {
    expect((await use(connectionId)).statusCode).toBe(204);
    const listed = async () =>
      (await send('GET', '/api/settings/ai-uses'))
        .json()
        .find((entry: { use: string }) => entry.use === 'part_suggestions');
    expect(await listed()).toEqual({
      use: 'part_suggestions',
      needs: ['text'],
      connectionId,
      extras: ['file_name', 'product_names', 'confirmed_objects'],
      sends: [],
    });
    await use(connectionId, ['product_names']);
    expect((await listed()).sends).toEqual(['product_names']);
    expect((await use(connectionId, ['orders'])).statusCode).toBe(400);
  });
});

describe('the hints', () => {
  it('ask about unknown objects only, with what the farm allowed and no more', async () => {
    await use(connectionId, []);
    const upload = await receive(
      ['WAND_HANDLE.stl_id_0_copy_0', 'Wand_Grip.stl_id_1_copy_0', 'Wand_Grip.stl_id_1_copy_1'],
      'secret-order.gcode',
    );
    expect((await send('GET', `/api/uploads/${upload.id}`)).json().partSuggestionsBy).toBe('Tabby');
    answer = says([{ id: '1', answer: 'part', part: 'p1' }]);
    const reply = await suggest(upload.id);
    expect(reply.json()).toEqual({
      ai: { state: 'answered', connection: 'Tabby', reason: null },
      suggestions: [
        {
          objects: ['Wand_Grip.stl_id_1_copy_0', 'Wand_Grip.stl_id_1_copy_1'],
          kind: 'part',
          partId: handle,
          newPartName: null,
        },
      ],
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('Wand_Grip.stl | 2 pieces');
    expect(asked[0]).toContain('Ручка');
    for (const name of ['secret-order', 'Cat wand toy', 'WAND_HANDLE']) {
      expect(asked[0]).not.toContain(name);
    }

    await use(connectionId, ['file_name', 'product_names', 'confirmed_objects']);
    await suggest(upload.id);
    for (const name of ['secret-order', 'Cat wand toy', 'WAND_HANDLE']) {
      expect(asked[1]).toContain(name);
    }
    // The hint changed nothing on the file.
    const after = (await send('GET', `/api/uploads/${upload.id}`)).json();
    expect(after.proposal.objectMap[1]).toMatchObject({ partId: null, newPartName: 'Wand Grip' });
  });

  it('send nothing when the farm knows every object', async () => {
    const upload = await receive(['WAND_HANDLE.stl_id_0_copy_0', 'purge_tower'], 'known.gcode');
    expect((await suggest(upload.id)).json().ai.state).toBe('not_used');
    expect(asked).toEqual([]);
  });

  it('say why there are none when the AI fails', async () => {
    const upload = await receive(['Tail.stl'], 'tail.gcode');
    answer = () => new Response('{}', { status: 429 });
    expect((await suggest(upload.id)).json()).toEqual({
      ai: { state: 'failed', connection: 'Tabby', reason: 'rate_limited' },
      suggestions: [],
    });
    answer = () => new Promise<Response>(() => {});
    expect((await suggest(upload.id)).json().ai.reason).toBe('timeout');
  });

  it('record how the key fared, as a check does', async () => {
    const rejectedAt = async () =>
      (await send('GET', '/api/settings/ai-connections'))
        .json()
        .find((connection: { id: string }) => connection.id === connectionId).keyRejectedAt;
    const upload = await receive(['Paw.stl'], 'paw.gcode');
    answer = () => new Response('{}', { status: 401 });
    expect((await suggest(upload.id)).json().ai.reason).toBe('key_rejected');
    expect(await rejectedAt()).not.toBeNull();
    answer = says([{ id: '1', answer: 'not_a_part' }]);
    expect((await suggest(upload.id)).json().ai.state).toBe('answered');
    expect(await rejectedAt()).toBeNull();
  });

  it('are for people who link files, about files that wait', async () => {
    const upload = await receive(['Ear.stl'], 'ear.gcode');
    expect((await suggest(upload.id, viewer)).statusCode).toBe(403);
    await uploads.discard(upload.id, whiskers);
    expect((await suggest(upload.id)).json().code).toBe('upload_decided');
    expect((await suggest('00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    expect(asked).toEqual([]);
  });
});
