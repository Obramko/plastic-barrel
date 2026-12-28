import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { markerLine, rectangleBed } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';
import { UploadService } from '../uploads.ts';

let t: TestApp;
let viewer: string;
let versionId: string;
let original: Buffer;

beforeAll(async () => {
  t = await createTestApp();
  const mittens = await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await t.createUser('socks', 'socks-socks', ['viewer']);
  viewer = await t.login('socks', 'socks-socks');
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  const catTower = (
    await t.models.createProfile({
      modelId: model.id,
      name: 'Cat Tower 0.4',
      variant: '0.4',
      nozzleDiameters: [0.4],
    })
  ).id;
  const customer = await t.customers.create('Cat Café');
  original = readFileSync(
    new URL(
      '../../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode',
      import.meta.url,
    ),
  );
  const uploads = new UploadService(t);
  const received = await uploads.receive(await t.files.put(Readable.from([original]), GCODE_KIND), {
    name: 'Wand handles x4.gcode',
    source: 'browser',
    by: mittens.id,
    endpoint: null,
  });
  if (received.kind !== 'waiting') throw new Error(received.kind);
  const pla = (await t.colours.listProfiles({ printerProfileId: catTower }))[0];
  const version = await uploads.confirm(
    received.upload.id,
    {
      profileId: catTower,
      plate: { name: 'Wand handles x4', requiredTags: [] },
      objects: received.upload.analysis.objects.map((o) => ({
        object: o.name,
        newPart: { name: 'Wand handle' },
      })),
      slots: [{ slot: 0, filamentProfileId: pla?.id ?? '', grams: 41.3, feed: 'tool' }],
      durationS: 8045,
      bedTempC: 60,
    },
    mittens.id,
  );
  versionId = version.id;
  const handle = Object.keys(version.yields)[0] ?? '';
  await t.products.create({
    name: 'Cat wand toy',
    customerId: customer.id,
    lines: [{ partId: handle, quantity: 1, margin: null }],
  });
});

afterAll(async () => {
  await t?.close();
});

const get = (url: string) => t.app.inject({ method: 'GET', url, cookies: { pb_session: viewer } });

describe('plate version files', () => {
  it('lists the files with their sizes and the path printers get', async () => {
    const response = await get(`/api/plate-versions/${versionId}/files`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      original: {
        sizeBytes: original.length,
        url: `/api/plate-versions/${versionId}/files/original`,
      },
      marked: { sizeBytes: original.length + markerLine(versionId).length + 1 },
      thumbnail: { url: `/api/plate-versions/${versionId}/files/thumbnail` },
      printerPath: 'Cat Café/Wand handles x4 v1.gcode',
      origin: {
        source: 'browser',
        slicer: 'OrcaSlicer',
        fileName: 'Wand handles x4.gcode',
        sentThrough: null,
        linkedBy: 'mittens',
      },
    });
    expect(typeof response.json().origin.receivedAt).toBe('string');
  });

  it('the marked file downloads with the plate’s name', async () => {
    const response = await get(`/api/plate-versions/${versionId}/files/marked`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-disposition']).toBe(
      `inline; filename*=UTF-8''${encodeURIComponent('Wand handles x4 v1.gcode')}`,
    );
    expect(response.body).toContain(markerLine(versionId));
    const originalFile = await get(`/api/plate-versions/${versionId}/files/original`);
    expect(originalFile.body).not.toContain(markerLine(versionId));
  });

  it('says which part each object of the file is', async () => {
    const response = await get(`/api/plate-versions/${versionId}/objects`);
    expect(response.statusCode).toBe(200);
    const [handle] = await t.parts.list();
    const stored = await t.plateFiles.objects(versionId);
    expect(stored.length).toBeGreaterThan(0);
    expect(response.json()).toEqual(stored.map(({ name }) => ({ name, partId: handle?.id })));
  });

  it('the objects of an unknown version answer 404', async () => {
    const response = await get('/api/plate-versions/00000000-0000-4000-8000-000000000000/objects');
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'version_not_found' });
  });

  it('an unknown version answers 404', async () => {
    const response = await get('/api/plate-versions/00000000-0000-4000-8000-000000000000/files');
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('version_not_found');
  });
});
