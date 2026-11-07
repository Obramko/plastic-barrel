import { readFileSync } from 'node:fs';
import { type FarmNotification, rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let catTower: string;
let kittenMini: string;
const notifications: FarmNotification[] = [];

const WAND = readFileSync(
  new URL('../../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode', import.meta.url),
);
const unique = (note: string) => Buffer.concat([WAND, Buffer.from(`; ${note}\n`)]);

function send(method: 'GET' | 'POST' | 'DELETE', url: string, session: string, payload?: object) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
}

/** What OrcaSlicer sends for "Upload" and "Upload and print". */
function slicerUpload(
  segment: string,
  key: string,
  bytes: Buffer,
  fields: Record<string, string> = {},
) {
  const boundary = '----OrcaBoundary7MA4YWxkTrZu0gW';
  const parts = [
    ...Object.entries(fields).map(
      ([name, value]) =>
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    ),
  ];
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="Wand handles x4.gcode"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n${parts.join('')}--${boundary}--\r\n`),
  ]);
  return t.app.inject({
    method: 'POST',
    url: `/slicer/${segment}/api/files/local`,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, 'x-api-key': key },
    payload: body,
  });
}

async function counts() {
  const db = t.database.db;
  const uploads = await db
    .selectFrom('plate_uploads')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .executeTakeFirstOrThrow();
  const files = await db
    .selectFrom('stored_files')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .executeTakeFirstOrThrow();
  return { uploads: Number(uploads.n), files: Number(files.n) };
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const tower = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  catTower = (
    await t.models.createProfile({
      modelId: tower.id,
      name: 'Cat Tower 0.4',
      variant: '0.4',
      nozzleDiameters: [0.4],
    })
  ).id;
  const mini = await t.models.createModel({ vendor: 'Whisker Works', name: 'Kitten Mini', bed });
  kittenMini = (await t.models.createProfile({ modelId: mini.id, name: 'Kitten Mini 0.6' })).id;
  t.hooks.notification.tap('test', (notification) => {
    notifications.push(notification);
  });
});

afterAll(async () => {
  await t?.close();
});

describe('slicer endpoint management', () => {
  it('needs slicer.keys, shows the key once and lists without it', async () => {
    expect(
      (await send('POST', '/api/slicer-endpoints', operator, { printerProfileId: catTower }))
        .statusCode,
    ).toBe(403);
    const created = await send('POST', '/api/slicer-endpoints', admin, {
      printerProfileId: catTower,
    });
    expect(created.statusCode).toBe(201);
    const { endpoint, key } = created.json();
    expect(endpoint).toMatchObject({
      printerProfileId: catTower,
      lastFileAt: null,
      address: `/slicer/${endpoint.segment}/`,
    });
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const list = await send('GET', '/api/slicer-endpoints', admin);
    expect(list.json()).toHaveLength(1);
    expect(list.body).not.toContain(key);
    expect((await send('GET', '/api/slicer-endpoints', operator)).statusCode).toBe(403);
    const twice = await send('POST', '/api/slicer-endpoints', admin, {
      printerProfileId: catTower,
    });
    expect(twice.statusCode).toBe(409);
    expect(twice.json().code).toBe('slicer_endpoint_exists');
  });

  it('replacing the key makes the old one fail', async () => {
    const { endpoint, key } = (
      await send('POST', '/api/slicer-endpoints', admin, { printerProfileId: kittenMini })
    ).json();
    const version = () =>
      t.app.inject({
        method: 'GET',
        url: `/slicer/${endpoint.segment}/api/version`,
        headers: { 'x-api-key': current },
      });
    let current = key;
    expect((await version()).statusCode).toBe(200);
    const replaced = await send('POST', `/api/slicer-endpoints/${endpoint.id}/key`, admin);
    expect(replaced.statusCode).toBe(200);
    expect((await version()).statusCode).toBe(403);
    current = replaced.json().key;
    expect((await version()).statusCode).toBe(200);
    expect((await send('DELETE', `/api/slicer-endpoints/${endpoint.id}`, admin)).statusCode).toBe(
      204,
    );
    expect((await version()).statusCode).toBe(403);
  });
});

describe('the slicer endpoint', () => {
  let segment: string;
  let key: string;

  beforeAll(async () => {
    const list = (await send('GET', '/api/slicer-endpoints', admin)).json();
    const replaced = (await send('POST', `/api/slicer-endpoints/${list[0].id}/key`, admin)).json();
    segment = replaced.endpoint.segment;
    key = replaced.key;
  });

  it('answers its version like OctoPrint with a right key', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: `/slicer/${segment}/api/version`,
      headers: { 'x-api-key': key },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ api: '0.1', server: '1.10.0', text: 'OctoPrint 1.10.0' });
  });

  it('a wrong key gets 403 and stores nothing', async () => {
    const before = await counts();
    const response = await slicerUpload(segment, 'not-the-key', unique('wrong key'));
    expect(response.statusCode).toBe(403);
    expect(await counts()).toEqual(before);
    const version = await t.app.inject({ method: 'GET', url: `/slicer/${segment}/api/version` });
    expect(version.statusCode).toBe(403);
  });

  it('an upload through the endpoint takes the endpoint’s profile and sets last_file_at', async () => {
    t.clock.advance(60_000);
    const response = await slicerUpload(segment, key, unique('endpoint'), {
      select: 'false',
      print: 'false',
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      done: true,
      files: { local: { name: 'Wand handles x4.gcode', origin: 'local' } },
    });
    const [upload] = (await send('GET', '/api/uploads?state=waiting', admin)).json();
    expect(upload).toMatchObject({
      source: 'slicer',
      proposal: { profileId: catTower },
      printRequested: false,
    });
    const [endpoint] = (await send('GET', '/api/slicer-endpoints', admin)).json();
    expect(endpoint.lastFileAt).toBe(t.clock.now().toISOString());
  });

  it('print=true starts nothing, marks the upload print_requested and the notification links to the start', async () => {
    notifications.length = 0;
    const response = await slicerUpload(segment, key, unique('print'), { print: 'true' });
    expect(response.statusCode).toBe(201);
    const waiting = (await send('GET', '/api/uploads?state=waiting', admin)).json();
    expect(waiting[0]).toMatchObject({ printRequested: true });
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      kind: 'upload_waiting',
      upload: { uploadId: waiting[0].id, printRequested: true },
    });
  });

  it('a gcode the endpoint refuses answers 415', async () => {
    const response = await slicerUpload(
      segment,
      key,
      Buffer.concat([Buffer.from('GCDE'), Buffer.alloc(32, 1)]),
    );
    expect(response.statusCode).toBe(415);
    expect(response.json().code).toBe('binary_gcode');
  });

  it('a re-slice of a known plate waits for a person by default and is listed', async () => {
    await slicerUpload(segment, key, unique('first version'));
    const waiting = (await send('GET', '/api/uploads?state=waiting', admin)).json();
    const first = waiting[0];
    const detail = (await send('GET', `/api/uploads/${first.id}`, admin)).json();
    const pla = detail.candidates.filamentProfiles.find(
      (p: { printerProfileId: string }) => p.printerProfileId === catTower,
    );
    const linked = await send('POST', `/api/uploads/${first.id}/confirm`, admin, {
      profileId: catTower,
      plate: { name: 'Wand handles x4', requiredTags: [] },
      objects: detail.analysis.objects.map((o: { name: string }) => ({
        object: o.name,
        newPart: { name: 'Slicer wand handle' },
      })),
      slots: [{ slot: 0, filamentProfileId: pla.id, grams: 41.3, feed: 'tool' }],
      durationS: 8045,
      bedTempC: 60,
    });
    expect(linked.statusCode).toBe(201);
    notifications.length = 0;
    expect((await slicerUpload(segment, key, unique('re-slice'))).statusCode).toBe(201);
    const after = (await send('GET', '/api/uploads?state=waiting', admin)).json();
    expect(after[0]).toMatchObject({
      source: 'slicer',
      proposal: { plateId: linked.json().plateId },
    });
    expect(notifications.map((n) => n.kind)).toEqual(['upload_waiting']);
    const plates = (await send('GET', '/api/plates', admin)).json();
    const plate = plates.find((p: { id: string }) => p.id === linked.json().plateId);
    expect(plate.versions).toHaveLength(1);
  });

  it('the endpoint answers nothing but its two routes', async () => {
    for (const url of [
      `/slicer/${segment}/api/job`,
      `/slicer/${segment}/api/files`,
      `/slicer/${segment}/`,
    ]) {
      const response = await t.app.inject({ method: 'GET', url, headers: { 'x-api-key': key } });
      expect(response.statusCode, url).toBe(404);
    }
  });
});
