import { readFileSync } from 'node:fs';
import { rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';
import { buildProject, buildZip } from '../test-project.ts';

let t: TestApp;
let operator: string;
let uploader: string;
let viewer: string;
let catTower: string;
let pla: string;

const AT = new Date('2026-11-14T09:30:00Z');
const WAND = readFileSync(
  new URL('../../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode', import.meta.url),
);

/** "Cat wand": plate 1 with four handles, plate 2 with two feather clips. */
const CAT_WAND = buildProject({
  settings: { brim_type: 'auto_brim', sparse_infill_density: '15%', layer_height: '0.2' },
});

async function version(name: string, objects: string[], density = '15%') {
  const handle = await t.parts.create(`${name} handle`);
  const plate = await t.plates.create({ name, printerProfileId: catTower, requiredTags: [] });
  const v = await t.plates.addVersion(plate.id, {
    yields: { [handle.id]: objects.length || 4 },
    slots: [{ slot: 0, filamentProfileId: pla, grams: 41.3 }],
  });
  await t.database.db.transaction().execute(async (trx) => {
    await t.plateFiles.setObjects(
      trx,
      v.id,
      objects.map((object) => ({ name: object, outline: null, partId: handle.id })),
    );
  });
  await t.versionSettings.put(
    v.id,
    {
      slicer: { name: 'OrcaSlicer', version: '2.4.1' },
      values: { sparse_infill_density: density, layer_height: '0.2' },
      cut: [],
    },
    AT,
  );
  return v;
}

const HANDLES = [0, 1, 2, 3].map((copy) => `Handle_id_0_copy_${copy}`);

function send(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  session: string,
  body?: Buffer | object,
) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(body === undefined
      ? {}
      : Buffer.isBuffer(body)
        ? { headers: { 'content-type': 'model/3mf' }, payload: body }
        : { payload: body }),
  });
}

beforeAll(async () => {
  t = await createTestApp();
  await t.accounts.createRole('sender', {
    labels: { en: 'Sender' },
    permissions: ['files.upload', 'catalog.view'],
  });
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await t.createUser('tiger', 'tiger-tiger', ['sender']);
  await t.createUser('socks', 'socks-socks', ['viewer']);
  operator = await t.login('mittens', 'mew-mew-mew');
  uploader = await t.login('tiger', 'tiger-tiger');
  viewer = await t.login('socks', 'socks-socks');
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
  pla = (
    await t.colours.createProfile({
      name: 'Cat PLA Black',
      printerProfileId: catTower,
      material: 'PLA',
    })
  ).id;
});

afterAll(async () => {
  await t?.close();
});

describe('GET /api/plates', () => {
  it('says which versions have a project and its plate', async () => {
    const v = await version('Listed handles', HANDLES);
    const read = async () => {
      const plates: Array<{ versions: Array<{ id: string; project: unknown }> }> = (
        await send('GET', '/api/plates', viewer)
      ).json();
      return plates.flatMap((plate) => plate.versions).find((listed) => listed.id === v.id)
        ?.project;
    };
    expect(await read()).toBeNull();
    const attached = await send('PUT', `/api/plate-versions/${v.id}/project`, operator, CAT_WAND);
    expect(attached.statusCode).toBe(200);
    expect(await read()).toEqual({ plate: 1, checked: true });
  });
});

describe('POST /api/plate-versions/{id}/project/check', () => {
  it('finds the plate and keeps nothing', async () => {
    const v = await version('Wand handles x4', HANDLES);
    const response = await send(
      'POST',
      `/api/plate-versions/${v.id}/project/check`,
      uploader,
      CAT_WAND,
    );
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      state: 'matched',
      plate: 1,
      differences: [],
      mismatch: false,
      slicer: { name: 'BambuStudio', version: '2.4.1' },
      plates: [
        { index: 1, objects: [{ name: 'Handle', copies: 4 }] },
        { index: 2, objects: [{ name: 'Feather clip', copies: 2 }] },
      ],
    });
    expect(
      (await send('GET', `/api/plate-versions/${v.id}/files`, viewer)).json().project,
    ).toBeNull();
  });

  it('refuses a viewer, a gcode, a plain zip and a sliced file', async () => {
    const v = await version('Wand handles x4 refusals', HANDLES);
    const url = `/api/plate-versions/${v.id}/project/check`;
    expect((await send('POST', url, viewer, CAT_WAND)).statusCode).toBe(403);
    const gcode = await send('POST', url, uploader, WAND);
    expect([gcode.statusCode, gcode.json().code]).toEqual([415, 'not_3mf']);
    const zip = await send(
      'POST',
      url,
      uploader,
      buildZip([{ name: 'laser mouse.txt', data: 'meow' }]),
    );
    expect([zip.statusCode, zip.json().code]).toEqual([415, 'not_3mf']);
    const sliced = await send('POST', url, uploader, buildProject({ objects: [], plates: [[]] }));
    expect([sliced.statusCode, sliced.json().code]).toEqual([415, 'sliced_file']);
  });
});

describe('PUT /api/plate-versions/{id}/project', () => {
  it('attaches a matching project, shows it with the files and downloads it', async () => {
    const v = await version('Wand handles x4 attach', HANDLES);
    const response = await send('PUT', `/api/plate-versions/${v.id}/project`, uploader, CAT_WAND);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ state: 'attached', check: { plate: 1 } });
    const files = (await send('GET', `/api/plate-versions/${v.id}/files`, viewer)).json();
    expect(files.project).toMatchObject({
      sizeBytes: CAT_WAND.length,
      url: `/api/plate-versions/${v.id}/project`,
      plate: 1,
      checked: true,
      differences: [],
      attachedBy: 'tiger',
    });
    const download = await send('GET', `/api/plate-versions/${v.id}/project`, viewer);
    expect(download.statusCode).toBe(200);
    expect(download.rawPayload.equals(CAT_WAND)).toBe(true);
    expect(download.headers['content-disposition']).toContain(
      'Wand%20handles%20x4%20attach%20v1.3mf',
    );
    const settings = (await send('GET', `/api/plate-versions/${v.id}/settings`, viewer)).json();
    expect(settings.objectSettings).toEqual([
      {
        name: 'Handle',
        copies: 4,
        settings: [{ key: 'brim_type', value: 'no_brim' }],
        parts: [],
        layerRanges: [],
      },
    ]);
  });

  it('asks before attaching a project that differs, and attaches it when accepted', async () => {
    const v = await version('Wand handles x4 denser', HANDLES, '20%');
    const url = `/api/plate-versions/${v.id}/project`;
    const refused = await send('PUT', url, uploader, CAT_WAND);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({
      code: 'project_mismatch',
      check: {
        state: 'matched',
        mismatch: true,
        differences: [{ key: 'sparse_infill_density', project: '15%', file: '20%' }],
      },
    });
    expect((await send('GET', url, viewer)).statusCode).toBe(404);
    const accepted = await send('PUT', `${url}?accept=mismatch`, uploader, CAT_WAND);
    expect(accepted.statusCode).toBe(200);
    const files = (await send('GET', `/api/plate-versions/${v.id}/files`, viewer)).json();
    expect(files.project.differences).toHaveLength(1);
  });

  it('asks for a plate when the file names no objects, and takes the one picked', async () => {
    const v = await version('Wand handles x4 no names', []);
    const url = `/api/plate-versions/${v.id}/project`;
    const refused = await send('PUT', url, uploader, CAT_WAND);
    expect(refused.json()).toMatchObject({ code: 'project_mismatch', check: { state: 'pick' } });
    const picked = await send('PUT', `${url}?plate=2`, uploader, CAT_WAND);
    expect(picked.json()).toMatchObject({
      state: 'attached',
      check: { state: 'picked', plate: 2 },
    });
  });

  it('needs files.confirm to replace or remove a project; the version stays', async () => {
    const v = await version('Wand handles x4 replace', HANDLES);
    const url = `/api/plate-versions/${v.id}/project`;
    expect((await send('PUT', url, uploader, CAT_WAND)).statusCode).toBe(200);
    const again = await send('PUT', url, uploader, CAT_WAND);
    expect([again.statusCode, again.json().code]).toEqual([403, 'missing_permission']);
    expect((await send('PUT', url, operator, CAT_WAND)).statusCode).toBe(200);
    expect((await send('DELETE', url, uploader)).statusCode).toBe(403);
    expect((await send('DELETE', url, operator)).statusCode).toBe(204);
    expect((await send('DELETE', url, operator)).json().code).toBe('project_not_found');
    expect(await t.plates.version(v.id)).not.toBeNull();
  });
});

describe('the project of a waiting upload', () => {
  async function waiting(note: string): Promise<string> {
    const response = await t.app.inject({
      method: 'POST',
      url: `/api/uploads?source=browser&name=${encodeURIComponent('Wand handles x4.gcode')}`,
      headers: { 'content-type': 'application/octet-stream' },
      cookies: { pb_session: operator },
      payload: Buffer.concat([WAND, Buffer.from(`; ${note}\n`)]),
    });
    return response.json().result.upload.id;
  }

  it('moves to the version when the upload is confirmed', async () => {
    const id = await waiting('with a project');
    const attached = await send('PUT', `/api/uploads/${id}/project`, uploader, CAT_WAND);
    expect(attached.json()).toMatchObject({ state: 'attached', check: { plate: 1 } });
    const detail = (await send('GET', `/api/uploads/${id}`, operator)).json();
    const confirmed = await send('POST', `/api/uploads/${id}/confirm`, operator, {
      profileId: catTower,
      plate: { name: 'Wand handles x4 from upload', requiredTags: [] },
      objects: detail.analysis.objects.map((object: { name: string }) => ({
        object: object.name,
        newPart: { name: 'Wand handle from upload' },
      })),
      slots: [{ slot: 0, filamentProfileId: pla, grams: 41.3, feed: 'tool' }],
      durationS: 8045,
      bedTempC: 60,
    });
    expect(confirmed.statusCode).toBe(201);
    const versionId = confirmed.json().id;
    const files = (await send('GET', `/api/plate-versions/${versionId}/files`, viewer)).json();
    expect(files.project).toMatchObject({ plate: 1, attachedBy: 'mittens' });
  });

  it('is released when the upload is discarded, and refused once decided', async () => {
    const id = await waiting('discarded with a project');
    expect((await send('PUT', `/api/uploads/${id}/project`, uploader, CAT_WAND)).statusCode).toBe(
      200,
    );
    expect((await send('DELETE', `/api/uploads/${id}/project`, operator)).statusCode).toBe(204);
    expect((await send('PUT', `/api/uploads/${id}/project`, uploader, CAT_WAND)).statusCode).toBe(
      200,
    );
    expect((await send('POST', `/api/uploads/${id}/discard`, operator)).statusCode).toBe(204);
    const uses = await t.database.db
      .selectFrom('file_usage')
      .selectAll()
      .where('ref_id', '=', id)
      .execute();
    expect(uses).toEqual([]);
    const late = await send('PUT', `/api/uploads/${id}/project`, uploader, CAT_WAND);
    expect([late.statusCode, late.json().code]).toEqual([409, 'upload_decided']);
  });
});

describe('POST /api/plate-versions/{id}/project/sessions', () => {
  it('attaches a project sent in parts', async () => {
    const v = await version('Wand handles x4 in parts', HANDLES);
    const opened = await send('POST', `/api/plate-versions/${v.id}/project/sessions`, uploader, {
      name: 'Cat wand.3mf',
      sizeBytes: CAT_WAND.length,
    });
    expect(opened.statusCode).toBe(201);
    const { id } = opened.json();
    const part = await t.app.inject({
      method: 'PATCH',
      url: `/api/upload-sessions/${id}?offset=0`,
      headers: { 'content-type': 'application/octet-stream' },
      cookies: { pb_session: uploader },
      payload: CAT_WAND,
    });
    expect(part.statusCode).toBe(200);
    expect((await send('POST', `/api/upload-sessions/${id}/finish`, uploader)).statusCode).toBe(
      202,
    );
    let session = (await send('GET', `/api/upload-sessions/${id}`, uploader)).json();
    for (let i = 0; i < 50 && session.state === 'processing'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      session = (await send('GET', `/api/upload-sessions/${id}`, uploader)).json();
    }
    expect(session).toMatchObject({
      state: 'done',
      result: { state: 'attached', check: { plate: 1 } },
    });
    expect(
      (await send('GET', `/api/plate-versions/${v.id}/files`, viewer)).json().project,
    ).not.toBeNull();
  });
});
