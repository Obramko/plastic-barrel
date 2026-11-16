import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { rectangleBed } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';
import { buildProject } from '../test-project.ts';
import { UploadService } from '../uploads.ts';

/** The project a farm plugin sends after the gcode (OrcaSlicer plugin design, release 3). */

let t: TestApp;
let service: UploadService;
let admin: string;
let adminId: string;
let catTower: string;
let handle: string;
let address: { segment: string; key: string };
let otherAddress: { segment: string; key: string };

const WAND = readFileSync(
  new URL('../../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode', import.meta.url),
);
const resliced = (note: string) => Buffer.concat([WAND, Buffer.from(`; re-sliced: ${note}\n`)]);
const HANDLES = [1, 2, 3, 4].map((n) => `handle_${n}`);
/** A project whose plate 1 holds four wand handles, as the gcode's. */
const PROJECT = buildProject({
  objects: [{ id: 2, name: 'handle' }],
  plates: [[0, 1, 2, 3].map((instance) => ({ object: 2, instance }))],
});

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
  to: { segment: string; key: string },
  path: string,
  payload?: object | Buffer,
) {
  return t.app.inject({
    method,
    url: `/slicer/${to.segment}/farm/${path}`,
    headers: {
      'x-api-key': to.key,
      ...(Buffer.isBuffer(payload) ? { 'content-type': 'application/octet-stream' } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
}

/** Opens a session at `path`, sends `bytes` in one part, finishes it and waits for its end. */
async function sendSession(
  to: { segment: string; key: string },
  path: string,
  body: object,
  bytes: Buffer,
) {
  const opened = await farm('POST', to, path, { sizeBytes: bytes.length, ...body });
  if (opened.statusCode !== 201) return { opened };
  const id: string = opened.json().id;
  expect((await farm('PATCH', to, `sessions/${id}?offset=0`, bytes)).statusCode).toBe(200);
  expect((await farm('POST', to, `sessions/${id}/finish`)).statusCode).toBe(202);
  for (;;) {
    const state = (await farm('GET', to, `sessions/${id}`)).json();
    if (state.state !== 'processing') return { opened, state };
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Sends a gcode through the address and answers the session's result. */
async function sendGcode(plain: Buffer, fields: object = {}) {
  const packed = gzipSync(plain);
  const { state } = await sendSession(
    address,
    'sessions',
    {
      name: 'Cat wand.gcode',
      plainSizeBytes: plain.length,
      encoding: 'gzip',
      print: false,
      ...fields,
    },
    packed,
  );
  return state.result;
}

/** A plate of Cat Tower 0.4 with version 1 of the wand handles, made in the browser. */
async function wandPlate(name: string): Promise<string> {
  const first = await service.receive(
    await t.files.put(Readable.from([resliced(`${name} v1`)]), GCODE_KIND),
    { name: `${name}.gcode`, source: 'browser', by: adminId, endpoint: null },
  );
  if (first.kind !== 'waiting') throw new Error(`answered ${first.kind}`);
  const pla = (await t.colours.listProfiles({ printerProfileId: catTower })).find(
    (profile) => profile.name === 'Cat PLA Black',
  );
  const version = await service.confirm(
    first.upload.id,
    {
      profileId: catTower,
      plate: { name, requiredTags: [] },
      objects: HANDLES.map((object) => ({ object, partId: handle })),
      slots: [{ slot: 0, filamentProfileId: pla?.id ?? '', grams: 41.3, feed: 'tool' }],
      durationS: 8045,
      bedTempC: 60,
    },
    adminId,
  );
  return (await t.plates.version(version.id))?.plateId ?? '';
}

beforeAll(async () => {
  t = await createTestApp();
  adminId = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  admin = await t.login('whiskers', 'purr-purr');
  await t.settings.setFarm({ plateAutoVersion: 'off' }, t.clock.now());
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
  const kitten = await t.models.createModel({ vendor: 'Whisker Works', name: 'Kitten', bed });
  const kittenProfile = (await t.models.createProfile({ modelId: kitten.id, name: 'Kitten 0.6' }))
    .id;
  handle = (await t.parts.create('Handle')).id;
  service = new UploadService(t);
  const mine = (
    await send('POST', '/api/slicer-endpoints', admin, { printerProfileId: catTower })
  ).json();
  address = { segment: mine.endpoint.segment, key: mine.key };
  const other = (
    await send('POST', '/api/slicer-endpoints', admin, { printerProfileId: kittenProfile })
  ).json();
  otherAddress = { segment: other.endpoint.segment, key: other.key };
});

afterAll(async () => {
  await t?.close();
});

describe('the project of a send', () => {
  it('goes to the version the gcode became, accepted with its differences', async () => {
    const plate = await wandPlate('Project wand x4');
    const result = await sendGcode(resliced('project 2'), {
      slicerPlate: { projectName: 'Cat wand', plateKey: '#1' },
      target: { plateId: plate },
      autoVersion: true,
    });
    expect(result).toMatchObject({ kind: 'version_added', versionId: expect.any(String) });
    const { state } = await sendSession(
      address,
      `plate-versions/${result.versionId}/project/sessions`,
      { name: 'Cat wand.3mf', accept: 'mismatch' },
      PROJECT,
    );
    expect(state).toMatchObject({ state: 'done', result: { state: 'attached' } });
    expect(await t.versionProjects.get(result.versionId)).not.toBeNull();
  });

  it('goes to a waiting upload and moves to the version when it is confirmed', async () => {
    const result = await sendGcode(resliced('project waiting'));
    expect(result.kind).toBe('waiting');
    const { state } = await sendSession(
      address,
      `uploads/${result.uploadId}/project/sessions`,
      { name: 'Cat wand.3mf', accept: 'mismatch' },
      PROJECT,
    );
    expect(state).toMatchObject({ state: 'done', result: { state: 'attached' } });
    const upload = await t.uploads.get(result.uploadId);
    expect(upload?.projectSha256).not.toBeNull();
    const pla = (await t.colours.listProfiles({ printerProfileId: catTower })).find(
      (profile) => profile.name === 'Cat PLA Black',
    );
    // Confirmed through the API, whose service reads the project it hands to the version.
    const confirmed = await send('POST', `/api/uploads/${result.uploadId}/confirm`, admin, {
      profileId: catTower,
      plate: { name: 'Waiting wand x4', requiredTags: [] },
      objects: HANDLES.map((object) => ({ object, partId: handle })),
      slots: [{ slot: 0, filamentProfileId: pla?.id ?? '', grams: 41.3, feed: 'tool' }],
      durationS: 8045,
      bedTempC: 60,
    });
    expect(confirmed.statusCode).toBe(201);
    const version = confirmed.json();
    expect(await t.versionProjects.get(version.id)).not.toBeNull();
  });

  it('goes to a one-off file, which keeps the first one', async () => {
    const plain = resliced('project one-off');
    const result = await sendGcode(plain, { oneOff: { printerId: null } });
    expect(result).toMatchObject({ kind: 'one_off', uploadId: expect.any(String) });
    const { state } = await sendSession(
      address,
      `uploads/${result.uploadId}/project/sessions`,
      { name: 'Cat wand.3mf', accept: 'mismatch' },
      PROJECT,
    );
    expect(state).toMatchObject({ state: 'done', result: { state: 'attached' } });
    const kept = (await t.uploads.get(result.uploadId))?.projectSha256;
    expect(kept).not.toBeNull();
    // The same bytes again are the same one-off file; its project stays.
    const again = await sendGcode(plain, { oneOff: { printerId: null } });
    expect(again.uploadId).toBe(result.uploadId);
    const { opened } = await sendSession(
      address,
      `uploads/${again.uploadId}/project/sessions`,
      { name: 'Other.3mf', accept: 'mismatch' },
      buildProject(),
    );
    expect(opened.statusCode).toBe(409);
    expect(opened.json().code).toBe('project_exists');
    expect((await t.uploads.get(result.uploadId))?.projectSha256).toBe(kept);
  });

  it('is refused for an upload that was discarded', async () => {
    const result = await sendGcode(resliced('project discarded'));
    expect((await send('POST', `/api/uploads/${result.uploadId}/discard`, admin)).statusCode).toBe(
      204,
    );
    const { opened } = await sendSession(
      address,
      `uploads/${result.uploadId}/project/sessions`,
      { name: 'Cat wand.3mf', accept: 'mismatch' },
      PROJECT,
    );
    expect(opened.statusCode).toBe(409);
    expect(opened.json().code).toBe('upload_decided');
  });

  it('leaves the project of a version that has one', async () => {
    const plate = await wandPlate('Kept project x4');
    const first = await sendGcode(resliced('kept 2'), {
      slicerPlate: { projectName: 'Kept', plateKey: '#1' },
      target: { plateId: plate },
      autoVersion: true,
    });
    await sendSession(
      address,
      `plate-versions/${first.versionId}/project/sessions`,
      { name: 'Cat wand.3mf', accept: 'mismatch' },
      PROJECT,
    );
    const kept = await t.versionProjects.get(first.versionId);
    // The same gcode again is that version already; its project stays.
    const again = await sendGcode(resliced('kept 2'));
    expect(again).toMatchObject({ kind: 'already', versionId: first.versionId });
    const { opened } = await sendSession(
      address,
      `plate-versions/${again.versionId}/project/sessions`,
      { name: 'Other.3mf', accept: 'mismatch' },
      buildProject(),
    );
    expect(opened.statusCode).toBe(409);
    expect(opened.json().code).toBe('project_exists');
    expect(await t.versionProjects.get(first.versionId)).toEqual(kept);
  });

  it('is refused for a version of another profile and an upload of another address', async () => {
    const plate = await wandPlate('Foreign wand x4');
    const version = (await t.plates.get(plate))?.versions.at(-1)?.id ?? '';
    const foreign = await farm('POST', otherAddress, `plate-versions/${version}/project/sessions`, {
      name: 'Cat wand.3mf',
      sizeBytes: PROJECT.length,
    });
    expect(foreign.statusCode).toBe(404);
    const waiting = await sendGcode(resliced('foreign upload'));
    const elsewhere = await farm(
      'POST',
      otherAddress,
      `uploads/${waiting.uploadId}/project/sessions`,
      { name: 'Cat wand.3mf', sizeBytes: PROJECT.length },
    );
    expect(elsewhere.statusCode).toBe(404);
  });

  it('refuses a wrong key before reading a body', async () => {
    const answer = await farm(
      'POST',
      { segment: address.segment, key: 'not-the-key' },
      'uploads/00000000-0000-4000-8000-000000000000/project/sessions',
      { name: 'Cat wand.3mf', sizeBytes: 10 },
    );
    expect(answer.statusCode).toBe(403);
  });
});
