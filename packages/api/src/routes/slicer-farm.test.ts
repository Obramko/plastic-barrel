import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';
import { PART_BYTES } from '../upload-sessions.ts';

let t: TestApp;
let admin: string;
/** Ginger may upload files but not confirm them. */
let ginger: string;
let gingerId: string;
let catTower: string;
let kittenMini: string;
/** Ginger's address for Cat Tower 0.4. */
let tower: { segment: string; key: string; id: string };
/** Ginger's address for Kitten Mini 0.6. */
let mini: { segment: string; key: string };

const WAND = readFileSync(
  new URL('../../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode', import.meta.url),
);
const unique = (note: string) => Buffer.concat([WAND, Buffer.from(`; ${note}\n`)]);
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function send(method: 'GET' | 'POST', url: string, session: string, payload?: object) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
}

function farm(
  method: 'GET' | 'POST' | 'PATCH',
  address: { segment: string; key: string },
  path: string,
  payload?: object | Buffer,
) {
  return t.app.inject({
    method,
    url: `/slicer/${address.segment}/farm/${path}`,
    headers: {
      'x-api-key': address.key,
      ...(Buffer.isBuffer(payload) ? { 'content-type': 'application/octet-stream' } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
}

/** Opens a session through the address and sends `bytes` in parts of `partBytes`. */
async function sendInParts(
  address: { segment: string; key: string },
  body: { name: string; plainSizeBytes: number; encoding: 'gzip' | 'identity'; print?: boolean },
  bytes: Buffer,
  partBytes: number,
) {
  const opened = await farm('POST', address, 'sessions', {
    ...body,
    sizeBytes: bytes.length,
    print: body.print ?? false,
  });
  expect(opened.statusCode).toBe(201);
  const id: string = opened.json().id;
  for (let offset = 0; offset < bytes.length; offset += partBytes) {
    const part = await farm(
      'PATCH',
      address,
      `sessions/${id}?offset=${offset}`,
      bytes.subarray(offset, offset + partBytes),
    );
    expect(part.statusCode).toBe(200);
  }
  return id;
}

/** Finishes a session and asks for it until the server is done with the file. */
async function finish(address: { segment: string; key: string }, id: string) {
  const finished = await farm('POST', address, `sessions/${id}/finish`);
  expect(finished.statusCode).toBe(202);
  for (;;) {
    const state = (await farm('GET', address, `sessions/${id}`)).json();
    if (state.state !== 'processing') return state;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function upload(id: string) {
  return t.database.db
    .selectFrom('plate_uploads')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
}

async function uploadCount() {
  const row = await t.database.db
    .selectFrom('plate_uploads')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

async function lastFileAt(segment: string) {
  return (await send('GET', '/api/slicer-endpoints', ginger))
    .json()
    .find((e: { segment: string }) => e.segment === segment).lastFileAt;
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
  await t.accounts.createRole('slicers', {
    labels: { en: 'Slicers' },
    permissions: ['files.upload', 'printers.view'],
  });
  gingerId = (await t.createUser('ginger', 'purr-purr-purr', ['slicers'])).id;
  ginger = await t.login('ginger', 'purr-purr-purr');
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  catTower = (
    await t.models.createProfile({
      modelId: model.id,
      name: 'Cat Tower 0.4',
      variant: '0.4',
      nozzleDiameters: [0.4],
    })
  ).id;
  const small = await t.models.createModel({ vendor: 'Whisker Works', name: 'Kitten Mini', bed });
  kittenMini = (await t.models.createProfile({ modelId: small.id, name: 'Kitten Mini 0.6' })).id;
  const made = (
    await send('POST', '/api/slicer-endpoints', ginger, { printerProfileId: catTower })
  ).json();
  tower = { segment: made.endpoint.segment, key: made.key, id: made.endpoint.id };
  const other = (
    await send('POST', '/api/slicer-endpoints', ginger, { printerProfileId: kittenMini })
  ).json();
  mini = { segment: other.endpoint.segment, key: other.key };
});

afterAll(async () => {
  await t?.close();
});

describe('farm/info', () => {
  it('answers the plugin version, the owner’s language, the profile and the limits', async () => {
    await t.settings.setFarm({ gcodeMaxMiB: 300 }, t.clock.now());
    await t.settings.setUser(gingerId, { language: 'uk' });
    const before = await lastFileAt(tower.segment);
    const info = await farm('GET', tower, 'info');
    expect(info.statusCode).toBe(200);
    expect(info.json()).toEqual({
      pluginVersion: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      language: 'uk',
      profile: { id: catTower, name: 'Cat Tower 0.4' },
      canConfirm: false,
      canStart: false,
      canUpload: true,
      partSizeBytes: PART_BYTES,
      maxPlainBytes: 300 * 1024 * 1024,
    });
    expect(await lastFileAt(tower.segment)).toBe(before);
    await t.settings.setUser(gingerId, { language: 'en' });
  });

  it('says whether the owner may confirm files', async () => {
    const made = (
      await send('POST', '/api/slicer-endpoints', admin, { printerProfileId: catTower })
    ).json();
    const info = await farm('GET', { segment: made.endpoint.segment, key: made.key }, 'info');
    expect(info.json().canConfirm).toBe(true);
  });

  it('refuses a wrong key', async () => {
    const info = await farm('GET', { segment: tower.segment, key: 'not-the-key' }, 'info');
    expect(info.statusCode).toBe(403);
    expect(info.json().code).toBe('invalid_slicer_key');
  });
});

describe('sessions under a slicer address', () => {
  it('a gzip session in two parts becomes an upload of the address, stored as plain gcode', async () => {
    t.clock.advance(60_000);
    const plain = unique('gzip in two parts');
    const packed = gzipSync(plain);
    const before = await lastFileAt(tower.segment);
    const id = await sendInParts(
      tower,
      { name: 'Wand handles x4.gcode', plainSizeBytes: plain.length, encoding: 'gzip' },
      packed,
      Math.ceil(packed.length / 2),
    );
    expect(await lastFileAt(tower.segment)).toBe(before);
    const done = await finish(tower, id);
    expect(done).toMatchObject({ state: 'done', result: { kind: 'waiting' } });
    const stored = await upload(done.result.uploadId);
    expect(stored).toMatchObject({
      original_name: 'Wand handles x4.gcode',
      source: 'slicer',
      sent_by: gingerId,
      slicer_endpoint_id: tower.id,
      print_requested: false,
      sha256: sha256(plain),
    });
    expect(stored.proposal).toMatchObject({ profileId: catTower });
    expect(await lastFileAt(tower.segment)).toBe(t.clock.now().toISOString());
  });

  it('an identity session does the same', async () => {
    const plain = unique('identity');
    const id = await sendInParts(
      tower,
      { name: 'Wand handles x4.gcode', plainSizeBytes: plain.length, encoding: 'identity' },
      plain,
      PART_BYTES,
    );
    const done = await finish(tower, id);
    expect(done).toMatchObject({ state: 'done', result: { kind: 'waiting' } });
    expect((await upload(done.result.uploadId)).sha256).toBe(sha256(plain));
  });

  it('an identity session must declare its plain size as the size it sends', async () => {
    const opened = await farm('POST', tower, 'sessions', {
      name: 'Wand handles x4.gcode',
      sizeBytes: 100,
      plainSizeBytes: 200,
      encoding: 'identity',
      print: false,
    });
    expect(opened.statusCode).toBe(400);
  });

  it('a plain size over gcodeMaxMiB answers 413 at the opening', async () => {
    await t.settings.setFarm({ gcodeMaxMiB: 1 }, t.clock.now());
    const opened = await farm('POST', tower, 'sessions', {
      name: 'Wand handles x4.gcode',
      sizeBytes: 1000,
      plainSizeBytes: 2 * 1024 * 1024,
      encoding: 'gzip',
      print: false,
    });
    expect(opened.statusCode).toBe(413);
    expect(opened.json().code).toBe('file_too_large');
    await t.settings.setFarm({ gcodeMaxMiB: 300 }, t.clock.now());
  });

  it('a gzip body that inflates past its plain size fails with 413 and stores nothing', async () => {
    const plain = unique('too big inside');
    const before = await uploadCount();
    const id = await sendInParts(
      tower,
      { name: 'Wand handles x4.gcode', plainSizeBytes: plain.length - 100, encoding: 'gzip' },
      gzipSync(plain),
      PART_BYTES,
    );
    const failed = await finish(tower, id);
    expect(failed).toMatchObject({
      state: 'failed',
      error: { status: 413, code: 'past_declared_size' },
    });
    expect(await uploadCount()).toBe(before);
  });

  it('bytes that are not gzip fail at the finish', async () => {
    const plain = unique('not packed');
    const id = await sendInParts(
      tower,
      { name: 'Wand handles x4.gcode', plainSizeBytes: plain.length * 4, encoding: 'gzip' },
      plain,
      PART_BYTES,
    );
    const failed = await finish(tower, id);
    expect(failed).toMatchObject({ state: 'failed', error: { status: 400, code: 'not_gzip' } });
  });

  it('a 3MF inside a gzip session fails at the finish with 415', async () => {
    const project = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(4000, 1)]);
    const id = await sendInParts(
      tower,
      { name: 'Cat wand.3mf', plainSizeBytes: project.length, encoding: 'gzip' },
      gzipSync(project),
      PART_BYTES,
    );
    const failed = await finish(tower, id);
    expect(failed).toMatchObject({ state: 'failed', error: { status: 415, code: 'three_mf' } });
  });

  it('a session is unseen under another address and under the cookie session API', async () => {
    const plain = unique('private');
    const opened = await farm('POST', tower, 'sessions', {
      name: 'Wand handles x4.gcode',
      sizeBytes: plain.length,
      plainSizeBytes: plain.length,
      encoding: 'identity',
      print: false,
    });
    const id = opened.json().id;
    expect((await farm('GET', mini, `sessions/${id}`)).statusCode).toBe(404);
    expect((await farm('PATCH', mini, `sessions/${id}?offset=0`, plain)).statusCode).toBe(404);
    expect((await farm('POST', mini, `sessions/${id}/finish`)).statusCode).toBe(404);
    expect((await send('GET', `/api/upload-sessions/${id}`, ginger)).statusCode).toBe(404);
    expect((await send('POST', `/api/upload-sessions/${id}/finish`, ginger)).statusCode).toBe(404);
    expect((await farm('GET', tower, `sessions/${id}`)).statusCode).toBe(200);
  });

  it('a session opened with the cookie API is unseen under an address', async () => {
    const opened = await send('POST', '/api/uploads/sessions', ginger, {
      name: 'Wand handles x4.gcode',
      sizeBytes: 100,
    });
    expect(opened.statusCode).toBe(201);
    expect((await farm('GET', tower, `sessions/${opened.json().id}`)).statusCode).toBe(404);
  });

  it('print=true marks the upload printRequested and starts nothing', async () => {
    const plain = unique('print');
    const id = await sendInParts(
      tower,
      {
        name: 'Wand handles x4.gcode',
        plainSizeBytes: plain.length,
        encoding: 'gzip',
        print: true,
      },
      gzipSync(plain),
      PART_BYTES,
    );
    const done = await finish(tower, id);
    expect((await upload(done.result.uploadId)).print_requested).toBe(true);
    const runs = await t.database.db
      .selectFrom('print_runs')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();
    expect(Number(runs.n)).toBe(0);
  });

  it('every route refuses a wrong key before reading a body', async () => {
    const wrong = { segment: tower.segment, key: 'not-the-key' };
    const opened = await farm('POST', wrong, 'sessions', {
      name: 'x.gcode',
      sizeBytes: 1,
      plainSizeBytes: 1,
      encoding: 'identity',
      print: false,
    });
    expect(opened.statusCode).toBe(403);
    const id = '00000000-0000-4000-8000-000000000000';
    for (const answer of [
      await farm('PATCH', wrong, `sessions/${id}?offset=0`, Buffer.from('G28\n')),
      await farm('POST', wrong, `sessions/${id}/finish`),
      await farm('GET', wrong, `sessions/${id}`),
    ]) {
      expect(answer.statusCode).toBe(403);
      expect(answer.json().code).toBe('invalid_slicer_key');
    }
  });

  it('an address whose owner lost files.upload gets 403 on a part and on the finish', async () => {
    const socks = await t.createUser('socks', 'mew-mew-socks', ['slicers']);
    const session = await t.login('socks', 'mew-mew-socks');
    const made = (
      await send('POST', '/api/slicer-endpoints', session, { printerProfileId: catTower })
    ).json();
    const address = { segment: made.endpoint.segment, key: made.key };
    const plain = unique('lost permission');
    const opened = await farm('POST', address, 'sessions', {
      name: 'Wand handles x4.gcode',
      sizeBytes: plain.length,
      plainSizeBytes: plain.length,
      encoding: 'identity',
      print: false,
    });
    const id = opened.json().id;
    await t.accounts.setUserRoles(socks.id, ['viewer']);
    expect((await farm('PATCH', address, `sessions/${id}?offset=0`, plain)).statusCode).toBe(403);
    expect((await farm('POST', address, `sessions/${id}/finish`)).statusCode).toBe(403);
  });
});

describe('the plugin download', () => {
  it('serves the plugin file to a person with files.upload', async () => {
    const response = await send('GET', '/api/slicer-plugins/orcaslicer', ginger);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-disposition']).toBe(
      'attachment; filename="plastic_barrel_orca.py"',
    );
    expect(response.body).toContain('[tool.orcaslicer.plugin]');
    const info = (await farm('GET', tower, 'info')).json();
    expect(response.body).toContain(`version = "${info.pluginVersion}"`);
  });

  it('refuses a person without files.upload', async () => {
    await t.createUser('tabby', 'mrrp-mrrp', ['viewer']);
    const viewer = await t.login('tabby', 'mrrp-mrrp');
    expect((await send('GET', '/api/slicer-plugins/orcaslicer', viewer)).statusCode).toBe(403);
  });
});
