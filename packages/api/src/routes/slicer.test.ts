import { readFileSync } from 'node:fs';
import { type FarmNotification, rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
/** Ginger may upload files but not link them, so a notification reaches Ginger only as the sender. */
let slicer: string;
let gingerId: string;
let viewer: string;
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
  await t.accounts.createRole('slicers', {
    labels: { en: 'Slicers' },
    permissions: ['files.upload', 'printers.view'],
  });
  gingerId = (await t.createUser('ginger', 'purr-purr-purr', ['slicers'])).id;
  slicer = await t.login('ginger', 'purr-purr-purr');
  await t.createUser('tabby', 'mrrp-mrrp', ['viewer']);
  viewer = await t.login('tabby', 'mrrp-mrrp');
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
  it('needs files.upload, gives each person their own address and lists only their own', async () => {
    expect(
      (await send('POST', '/api/slicer-endpoints', viewer, { printerProfileId: catTower }))
        .statusCode,
    ).toBe(403);
    expect((await send('GET', '/api/slicer-endpoints', viewer)).statusCode).toBe(403);
    const created = await send('POST', '/api/slicer-endpoints', slicer, {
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
    const other = (
      await send('POST', '/api/slicer-endpoints', operator, { printerProfileId: catTower })
    ).json();
    expect(other.endpoint.segment).not.toBe(endpoint.segment);
    const list = await send('GET', '/api/slicer-endpoints', slicer);
    expect(list.json().map((e: { id: string }) => e.id)).toEqual([endpoint.id]);
    expect(list.body).not.toContain(key);
    expect(
      (await send('GET', '/api/slicer-endpoints', operator))
        .json()
        .map((e: { id: string }) => e.id),
    ).toEqual([other.endpoint.id]);
    const twice = await send('POST', '/api/slicer-endpoints', slicer, {
      printerProfileId: catTower,
    });
    expect(twice.statusCode).toBe(409);
    expect(twice.json().code).toBe('slicer_endpoint_exists');
  });

  it('a person cannot replace or delete another person’s address', async () => {
    const [own] = (await send('GET', '/api/slicer-endpoints', operator)).json();
    const replaced = (await send('POST', `/api/slicer-endpoints/${own.id}/key`, operator)).json();
    expect((await send('POST', `/api/slicer-endpoints/${own.id}/key`, slicer)).statusCode).toBe(
      404,
    );
    expect((await send('DELETE', `/api/slicer-endpoints/${own.id}`, admin)).statusCode).toBe(404);
    const version = await t.app.inject({
      method: 'GET',
      url: `/slicer/${own.segment}/api/version`,
      headers: { 'x-api-key': replaced.key },
    });
    expect(version.statusCode).toBe(200);
  });

  it('replacing the key makes the old one fail', async () => {
    const { endpoint, key } = (
      await send('POST', '/api/slicer-endpoints', slicer, { printerProfileId: kittenMini })
    ).json();
    const version = () =>
      t.app.inject({
        method: 'GET',
        url: `/slicer/${endpoint.segment}/api/version`,
        headers: { 'x-api-key': current },
      });
    let current = key;
    expect((await version()).statusCode).toBe(200);
    const replaced = await send('POST', `/api/slicer-endpoints/${endpoint.id}/key`, slicer);
    expect(replaced.statusCode).toBe(200);
    expect((await version()).statusCode).toBe(403);
    current = replaced.json().key;
    expect((await version()).statusCode).toBe(200);
    expect((await send('DELETE', `/api/slicer-endpoints/${endpoint.id}`, slicer)).statusCode).toBe(
      204,
    );
    expect((await version()).statusCode).toBe(403);
  });

  it('an address stops working when its owner loses files.upload', async () => {
    const socks = await t.createUser('socks', 'mew-mew-socks', ['operator']);
    const session = await t.login('socks', 'mew-mew-socks');
    const { endpoint, key } = (
      await send('POST', '/api/slicer-endpoints', session, { printerProfileId: kittenMini })
    ).json();
    const version = () =>
      t.app.inject({
        method: 'GET',
        url: `/slicer/${endpoint.segment}/api/version`,
        headers: { 'x-api-key': key },
      });
    expect((await version()).statusCode).toBe(200);
    await t.accounts.setUserRoles(socks.id, ['viewer']);
    expect((await version()).statusCode).toBe(403);
    const before = await counts();
    const upload = await slicerUpload(endpoint.segment, key, unique('lost permission'));
    expect(upload.statusCode).toBe(403);
    expect(upload.json().code).toBe('invalid_slicer_key');
    expect(await counts()).toEqual(before);
    await t.accounts.setUserRoles(socks.id, ['operator']);
    expect((await version()).statusCode).toBe(200);
  });
});

describe('the slicer endpoint', () => {
  let segment: string;
  let key: string;

  beforeAll(async () => {
    const list = (await send('GET', '/api/slicer-endpoints', slicer)).json();
    const replaced = (await send('POST', `/api/slicer-endpoints/${list[0].id}/key`, slicer)).json();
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
      sentByName: 'ginger',
      proposal: { profileId: catTower },
      printRequested: false,
    });
    const [endpoint] = (await send('GET', '/api/slicer-endpoints', slicer)).json();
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
    expect(notifications[0]?.recipientIds).toContain(gingerId);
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
    expect(plate.versions[0].sentByName).toBe('ginger');
  });

  it('the endpoint answers no other OctoPrint path', async () => {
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

/**
 * What a slicer with host type "Moonraker" sends to upload: a form whose fields come before the file.
 * OrcaSlicer `src/slic3r/Utils/Moonraker.cpp` (commit 3bfabc98, `Moonraker::upload`) sends `root`,
 * `plateindex` (only for a `.gcode.3mf`), `print` and then `file`; PrusaSlicer
 * `src/slic3r-shared/src/Slic3r/Biz/PrintHost/PrintHostMoonraker.cpp` (commit e6c85c50) sends `root`,
 * `path` when the name has a folder, `print` only when it is "true", and then `file`. Both send the key
 * in `X-Api-Key`.
 */
function moonrakerUpload(
  segment: string,
  key: string,
  bytes: Buffer,
  fields: Record<string, string>,
  filename = 'Wand handles x4.gcode',
) {
  const boundary = '------------------------curlMoonrakerCat42';
  const parts = Object.entries(fields).map(
    ([name, value]) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
  );
  const body = Buffer.concat([
    Buffer.from(
      `${parts.join('')}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return t.app.inject({
    method: 'POST',
    url: `/slicer/${segment}/server/files/upload`,
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'x-api-key': key,
      'user-agent': 'OrcaSlicer/2.5.1',
    },
    payload: body,
  });
}

describe('the slicer endpoint as Moonraker', () => {
  let segment: string;
  let key: string;

  const lastFileAt = async () =>
    (await send('GET', '/api/slicer-endpoints', slicer))
      .json()
      .find((e: { segment: string }) => e.segment === segment).lastFileAt;
  const get = (path: string, apiKey?: string) =>
    t.app.inject({
      method: 'GET',
      url: `/slicer/${segment}/${path}`,
      headers: apiKey === undefined ? {} : { 'x-api-key': apiKey },
    });

  beforeAll(async () => {
    const list = (await send('GET', '/api/slicer-endpoints', slicer)).json();
    const replaced = (await send('POST', `/api/slicer-endpoints/${list[0].id}/key`, slicer)).json();
    segment = replaced.endpoint.segment;
    key = replaced.key;
  });

  it('answers server/info like Moonraker with a right key and leaves the address untouched', async () => {
    t.clock.advance(60_000);
    const before = await lastFileAt();
    const response = await get('server/info', key);
    expect(response.statusCode).toBe(200);
    const { result } = response.json();
    // OrcaSlicer needs result.klippy_state; PrusaSlicer needs result.moonraker_version as a string.
    expect(result).toMatchObject({
      klippy_connected: true,
      klippy_state: 'ready',
      moonraker_version: 'v0.11.0',
      api_version: [1, 5, 0],
      api_version_string: '1.5.0',
      components: [],
      failed_components: [],
      warnings: [],
    });
    expect(await lastFileAt()).toBe(before);
    for (const wrong of [undefined, '', 'not-the-key']) {
      const refused = await get('server/info', wrong);
      expect(refused.statusCode).toBe(403);
      expect(refused.json().code).toBe('invalid_slicer_key');
    }
  });

  it('offers one writable storage root', async () => {
    const response = await get('server/files/roots', key);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      result: [{ name: 'gcodes', path: '/gcodes', permissions: 'rw' }],
    });
    expect((await get('server/files/roots', 'not-the-key')).statusCode).toBe(403);
  });

  it('an OrcaSlicer upload is stored like an OctoPrint one and answers as Moonraker does', async () => {
    t.clock.advance(60_000);
    const bytes = unique('moonraker upload');
    const response = await moonrakerUpload(segment, key, bytes, { root: 'gcodes', print: 'false' });
    expect(response.statusCode).toBe(201);
    // OrcaSlicer reads these at the top level, without Moonraker's usual `result` envelope.
    expect(response.json()).toEqual({
      item: {
        path: 'Wand handles x4.gcode',
        root: 'gcodes',
        modified: t.clock.now().getTime() / 1000,
        size: bytes.length,
        permissions: 'rw',
      },
      print_started: false,
      print_queued: false,
      action: 'create_file',
    });
    const [upload] = (await send('GET', '/api/uploads?state=waiting', admin)).json();
    expect(upload).toMatchObject({
      source: 'slicer',
      sentByName: 'ginger',
      proposal: { profileId: catTower },
      printRequested: false,
    });
    expect(await lastFileAt()).toBe(t.clock.now().toISOString());
  });

  it('"Upload and print" answers print_queued, so the slicer sends no start, and starts nothing', async () => {
    notifications.length = 0;
    const response = await moonrakerUpload(segment, key, unique('moonraker print'), {
      root: 'gcodes',
      print: 'true',
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ print_started: false, print_queued: true });
    const waiting = (await send('GET', '/api/uploads?state=waiting', admin)).json();
    expect(waiting[0]).toMatchObject({ printRequested: true });
    expect(notifications.map((n) => n.kind)).toEqual(['upload_waiting']);
  });

  it('takes PrusaSlicer’s form with a folder in path', async () => {
    const response = await moonrakerUpload(
      segment,
      key,
      unique('prusaslicer moonraker'),
      { root: 'gcodes', path: 'cat toys', print: 'true' },
      'Laser mouse shell.gcode',
    );
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      item: { path: 'Laser mouse shell.gcode', root: 'gcodes' },
      print_queued: true,
    });
  });

  it('printer/print/start answers ok and changes nothing', async () => {
    const before = await counts();
    const waiting = (await send('GET', '/api/uploads?state=waiting', admin)).json();
    const start = (apiKey: string) =>
      t.app.inject({
        method: 'POST',
        url: `/slicer/${segment}/printer/print/start`,
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
        payload: JSON.stringify({ filename: 'Wand handles x4.gcode' }),
      });
    const response = await start(key);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ result: 'ok' });
    expect((await start('not-the-key')).statusCode).toBe(403);
    expect(await counts()).toEqual(before);
    expect((await send('GET', '/api/uploads?state=waiting', admin)).json()).toEqual(waiting);
  });

  it('a .gcode.3mf from "Use 3MF instead of G-code" answers 415', async () => {
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64, 0)]);
    const response = await moonrakerUpload(
      segment,
      key,
      zip,
      { root: 'gcodes', plateindex: '1', print: 'false' },
      'Wand handles x4.gcode.3mf',
    );
    expect(response.statusCode).toBe(415);
    expect(response.json().code).toBe('three_mf');
  });

  it('a wrong key gets 403 on upload and stores nothing', async () => {
    const before = await counts();
    const response = await moonrakerUpload(segment, 'not-the-key', unique('moonraker wrong key'), {
      root: 'gcodes',
      print: 'false',
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe('invalid_slicer_key');
    expect(await counts()).toEqual(before);
  });

  it('answers no other part of Moonraker’s API', async () => {
    for (const path of [
      'printer/objects/query',
      'server/files/list',
      'server/files/gcodes/Wand handles x4.gcode',
      'websocket',
      'printer/info',
    ]) {
      const response = await get(path, key);
      expect(response.statusCode, path).toBe(404);
    }
  });
});
