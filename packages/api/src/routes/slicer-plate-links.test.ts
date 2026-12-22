import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { rectangleBed } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';
import { UploadService } from '../uploads.ts';

/** Slicer plate links through the API (OrcaSlicer plugin design, release 2, "Data and API"). */

let t: TestApp;
let service: UploadService;
let admin: string;
let adminId: string;
/** Ginger may upload files but not confirm them. */
let ginger: string;
let catTower: string;
let handle: string;
/** Whiskers's address for Cat Tower 0.4: Whiskers may confirm files. */
let whiskersAddress: { segment: string; key: string };
/** Ginger's address for Cat Tower 0.4. */
let gingerAddress: { segment: string; key: string };

const WAND = readFileSync(
  new URL('../../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode', import.meta.url),
);
const resliced = (note: string) => Buffer.concat([WAND, Buffer.from(`; re-sliced: ${note}\n`)]);
const HANDLES = [1, 2, 3, 4].map((n) => `handle_${n}`);

function send(method: 'GET' | 'POST' | 'DELETE', url: string, session: string, payload?: object) {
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

/** Sends a gcode through the address in one gzip part with the slicer plate fields, and waits. */
async function sendPlate(
  address: { segment: string; key: string },
  plain: Buffer,
  fields: object,
  name = 'Cat wand.gcode',
) {
  const packed = gzipSync(plain);
  const opened = await farm('POST', address, 'sessions', {
    name,
    sizeBytes: packed.length,
    plainSizeBytes: plain.length,
    encoding: 'gzip',
    print: false,
    ...fields,
  });
  expect(opened.statusCode).toBe(201);
  const id: string = opened.json().id;
  expect((await farm('PATCH', address, `sessions/${id}?offset=0`, packed)).statusCode).toBe(200);
  expect((await farm('POST', address, `sessions/${id}/finish`)).statusCode).toBe(202);
  for (;;) {
    const state = (await farm('GET', address, `sessions/${id}`)).json();
    if (state.state !== 'processing') return state;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The wand handles with the last object renamed to a bell. */
function withBell(note: string): Buffer {
  const text = WAND.toString('utf8').replaceAll('NAME=handle_4', 'NAME=bell_1');
  return Buffer.from(`${text}; ${note}\n`);
}

/** A plate of Cat Tower 0.4 with version 1 of the wand handles, or three and a bell. */
async function wandPlate(name: string, bell = false): Promise<string> {
  const bytes = bell ? withBell(`${name} v1`) : resliced(`${name} v1`);
  const first = await service.receive(await t.files.put(Readable.from([bytes]), GCODE_KIND), {
    name: `${name}.gcode`,
    source: 'browser',
    by: adminId,
    endpoint: null,
  });
  if (first.kind !== 'waiting') throw new Error(`answered ${first.kind}`);
  const pla = (await t.colours.listProfiles({ printerProfileId: catTower })).find(
    (profile) => profile.name === 'Cat PLA Black',
  );
  const version = await service.confirm(
    first.upload.id,
    {
      profileId: catTower,
      plate: { name, requiredTags: [] },
      objects: first.upload.analysis.objects.map(({ name: object }) => ({
        object,
        partId: object.startsWith('bell') ? null : handle,
      })),
      slots: [{ slot: 0, filamentProfileId: pla?.id ?? '', grams: 41.3, feed: 'tool' }],
      durationS: 8045,
      bedTempC: 60,
    },
    adminId,
  );
  return (await t.plates.version(version.id))?.plateId ?? '';
}

const keyOf = (projectName: string, plateKey = '#1') => ({
  printerProfileId: catTower,
  projectName,
  plateKey,
});

beforeAll(async () => {
  t = await createTestApp();
  adminId = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  admin = await t.login('whiskers', 'purr-purr');
  await t.accounts.createRole('slicers', {
    labels: { en: 'Slicers' },
    permissions: ['files.upload', 'printers.view', 'catalog.view'],
  });
  await t.createUser('ginger', 'purr-purr-purr', ['slicers']);
  ginger = await t.login('ginger', 'purr-purr-purr');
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
  handle = (await t.parts.create('Handle')).id;
  service = new UploadService(t);
  const mine = (
    await send('POST', '/api/slicer-endpoints', admin, { printerProfileId: catTower })
  ).json();
  whiskersAddress = { segment: mine.endpoint.segment, key: mine.key };
  const hers = (
    await send('POST', '/api/slicer-endpoints', ginger, { printerProfileId: catTower })
  ).json();
  gingerAddress = { segment: hers.endpoint.segment, key: hers.key };
});

afterAll(async () => {
  await t?.close();
});

describe('farm/plate-links/lookup', () => {
  it('answers the linked plate, the proposal and the profile’s plates', async () => {
    const linked = await wandPlate('Lookup wand x4');
    const named = await wandPlate('Cat wand');
    const link = await t.slicerLinks.put(keyOf('Lookup'), linked, adminId, t.clock.now());
    const answer = await farm('POST', whiskersAddress, 'plate-links/lookup', {
      projectName: 'Lookup',
      plateKey: '#1',
      fileName: 'Cat wand.gcode',
      objects: HANDLES,
    });
    expect(answer.statusCode).toBe(200);
    const body = answer.json();
    expect(body.linked).toEqual({ id: link.id, plateId: linked, plateName: 'Lookup wand x4' });
    expect(body.proposed).toEqual({ plateId: named, plateName: 'Cat wand' });
    expect(body.plates).toEqual(
      expect.arrayContaining([
        { id: linked, name: 'Lookup wand x4', newestVersion: 1 },
        { id: named, name: 'Cat wand', newestVersion: 1 },
      ]),
    );
  });

  it('proposes a plate by its objects when no name fits', async () => {
    const bells = await wandPlate('Bell wand x4', true);
    const answer = await farm('POST', whiskersAddress, 'plate-links/lookup', {
      projectName: 'Nobody linked this',
      plateKey: 'Bells',
      fileName: 'Something else.gcode',
      objects: ['handle.stl', 'handle.stl', 'bell.stl', 'handle.stl'],
    });
    expect(answer.json()).toMatchObject({
      linked: null,
      proposed: { plateId: bells, plateName: 'Bell wand x4' },
    });
    // Four handles fit every wand plate: no guess.
    const many = await farm('POST', whiskersAddress, 'plate-links/lookup', {
      projectName: 'Nobody linked this',
      plateKey: 'Handles',
      fileName: 'Something else.gcode',
      objects: ['handle.stl', 'handle.stl', 'handle.stl', 'handle.stl'],
    });
    expect(many.json().proposed).toBeNull();
  });

  it('sets a link aside for objects known as parts its plate does not print', async () => {
    const linked = await wandPlate('Aside wand x4');
    const tail = await t.parts.create('Tail');
    const version = (await t.plates.get(linked))?.versions.at(-1)?.id ?? '';
    await t.database.db
      .transaction()
      .execute((trx) =>
        t.plateFiles.setObjects(trx, version, [
          { name: 'tail_id_0_copy_0', outline: null, partId: tail.id },
        ]),
      );
    await t.slicerLinks.put(keyOf('print'), linked, adminId, t.clock.now());
    const lookup = async (objects: string[]) =>
      (
        await farm('POST', whiskersAddress, 'plate-links/lookup', {
          projectName: 'print',
          plateKey: '#1',
          fileName: 'print.gcode',
          objects,
        })
      ).json();
    expect((await lookup(['tail.stl', 'tail.stl'])).linked).toMatchObject({ plateId: linked });
    expect((await lookup(['paw.stl'])).linked).toMatchObject({ plateId: linked });
    expect((await lookup(['handle.stl'])).linked).toBeNull();
  });

  it('refuses a wrong key before reading a body', async () => {
    const answer = await farm(
      'POST',
      { segment: whiskersAddress.segment, key: 'not-the-key' },
      'plate-links/lookup',
      { projectName: 'Cat wand', plateKey: '#1', fileName: 'x.gcode', objects: [] },
    );
    expect(answer.statusCode).toBe(403);
    expect(answer.json().code).toBe('invalid_slicer_key');
  });
});

describe('a session with a slicer plate', () => {
  it('becomes a version of the picked plate and remembers it', async () => {
    const plate = await wandPlate('Session wand x4');
    const done = await sendPlate(whiskersAddress, resliced('session 2'), {
      slicerPlate: { projectName: 'Session', plateKey: '#1' },
      target: { plateId: plate },
      autoVersion: true,
      remember: true,
    });
    expect(done.result).toMatchObject({
      kind: 'version_added',
      plateName: 'Session wand x4',
      versionNumber: 2,
    });
    expect(await t.slicerLinks.find(keyOf('Session'))).toMatchObject({ plateId: plate });
  });

  it('without a slicer plate goes to the picked plate and links nothing', async () => {
    const plate = await wandPlate('Nameless wand x4');
    const done = await sendPlate(whiskersAddress, resliced('nameless 2'), {
      target: { plateId: plate },
      autoVersion: true,
      remember: true,
    });
    expect(done.result).toMatchObject({
      kind: 'version_added',
      plateName: 'Nameless wand x4',
      versionNumber: 2,
    });
    expect((await send('GET', `/api/plates/${plate}/slicer-links`, admin)).json()).toEqual([]);
  });

  it('without a slicer plate waits for the picked plate and names no slicer plate', async () => {
    const plate = await wandPlate('Nameless waiting x4');
    const done = await sendPlate(whiskersAddress, resliced('nameless waiting'), {
      target: { plateId: plate },
      autoVersion: false,
    });
    expect(done.result.kind).toBe('waiting');
    const upload = (await send('GET', `/api/uploads/${done.result.uploadId}`, admin)).json();
    expect(upload.proposal.plateId).toBe(plate);
    expect(upload.slicerPlate).toBeNull();
  });

  it('from someone without files.confirm ignores the target without a slicer plate too', async () => {
    const picked = await wandPlate('Ginger nameless x4', true);
    const done = await sendPlate(gingerAddress, resliced('ginger nameless'), {
      target: { plateId: picked },
      autoVersion: true,
    });
    expect(done.result.kind).toBe('waiting');
    const upload = (await send('GET', `/api/uploads/${done.result.uploadId}`, admin)).json();
    expect(upload.proposal.plateId).not.toBe(picked);
  });

  it('from someone without files.confirm ignores the choice and proposes the linked plate', async () => {
    const linked = await wandPlate('Ginger linked x4');
    const picked = await wandPlate('Ginger picked x4');
    await t.slicerLinks.put(keyOf('Ginger'), linked, adminId, t.clock.now());
    const done = await sendPlate(gingerAddress, resliced('ginger'), {
      slicerPlate: { projectName: 'Ginger', plateKey: '#1' },
      target: { plateId: picked },
      autoVersion: true,
      remember: true,
    });
    expect(done.result.kind).toBe('waiting');
    const upload = (await send('GET', `/api/uploads/${done.result.uploadId}`, admin)).json();
    expect(upload.proposal.plateId).toBe(linked);
    expect(upload.slicerPlate).toEqual({
      projectName: 'Ginger',
      plateKey: '#1',
      remember: false,
      newPlateName: null,
      service: false,
    });
    expect(await t.slicerLinks.find(keyOf('Ginger'))).toMatchObject({ plateId: linked });
  });
});

describe('Link the file and the plate page', () => {
  it('a waiting upload shows its slicer plate and link, and confirming remembers', async () => {
    const plate = await wandPlate('Dialog wand x4');
    const other = await wandPlate('Dialog wand x4 other');
    const link = await t.slicerLinks.put(keyOf('Dialog'), plate, adminId, t.clock.now());
    const done = await sendPlate(whiskersAddress, resliced('dialog'), {
      slicerPlate: { projectName: 'Dialog', plateKey: '#1' },
      target: { plateId: plate },
      autoVersion: false,
    });
    const id = done.result.uploadId;
    const detail = (await send('GET', `/api/uploads/${id}`, admin)).json();
    expect(detail.slicerPlate).toMatchObject({ projectName: 'Dialog', plateKey: '#1' });
    expect(detail.slicerLink).toEqual({ id: link.id, plateId: plate, plateName: 'Dialog wand x4' });
    const pla = detail.candidates.filamentProfiles.find(
      (profile: { name: string }) => profile.name === 'Cat PLA Black',
    );
    const confirmed = await send('POST', `/api/uploads/${id}/confirm`, admin, {
      profileId: catTower,
      plate: { id: other },
      objects: HANDLES.map((object) => ({ object, partId: handle })),
      slots: [{ slot: 0, filamentProfileId: pla.id, grams: 41.3, feed: 'tool' }],
      durationS: 8045,
      bedTempC: 60,
      rememberSlicerPlate: true,
    });
    expect(confirmed.statusCode).toBe(201);
    expect(await t.slicerLinks.find(keyOf('Dialog'))).toMatchObject({ plateId: other });
  });

  it('a plate lists its links for catalog.view; files.confirm removes one', async () => {
    const plate = await wandPlate('Page wand x4');
    const link = await t.slicerLinks.put(keyOf('Page', 'Handles'), plate, adminId, t.clock.now());
    const listed = await send('GET', `/api/plates/${plate}/slicer-links`, ginger);
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toEqual([
      {
        id: link.id,
        projectName: 'Page',
        plateKey: 'Handles',
        madeByName: 'whiskers',
        updatedAt: link.updatedAt.toISOString(),
      },
    ]);
    const refused = await send('DELETE', `/api/slicer-plate-links/${link.id}`, ginger);
    expect(refused.statusCode).toBe(403);
    const removed = await send('DELETE', `/api/slicer-plate-links/${link.id}`, admin);
    expect(removed.statusCode).toBe(204);
    expect((await send('DELETE', `/api/slicer-plate-links/${link.id}`, admin)).statusCode).toBe(
      404,
    );
    expect((await send('GET', `/api/plates/${plate}/slicer-links`, ginger)).json()).toEqual([]);
  });
});
