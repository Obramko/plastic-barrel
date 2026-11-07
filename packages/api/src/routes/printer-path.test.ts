import { rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let viewer: string;
let luna: string;
let versionId: string;

function call(method: 'GET' | 'POST', cookie: string, url: string, payload?: object) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: cookie },
    ...(payload === undefined ? {} : { payload }),
  });
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const tower = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  const profile = await t.models.createProfile({
    modelId: tower.id,
    name: 'Cat Tower 0.4',
    variant: '0.4',
    nozzleDiameters: [0.4],
  });
  const printer = await t.printers.create({
    name: 'Luna',
    adapter: 'moonraker',
    baseUrl: 'http://127.0.0.1:1',
    apiKey: null,
    profileId: profile.id,
  });
  luna = printer.id;
  const plate = await t.plates.create({
    name: 'Wand handles x4',
    printerProfileId: profile.id,
    requiredTags: [],
  });
  const handle = await t.parts.create('Wand handle');
  const pla = await t.colours.createProfile({
    name: 'Cat PLA Black',
    printerProfileId: profile.id,
    material: 'PLA',
  });
  versionId = (
    await t.plates.addVersion(plate.id, {
      yields: { [handle.id]: 4 },
      slots: [{ slot: 0, filamentProfileId: pla.id, grams: 41.3 }],
    })
  ).id;
});

afterAll(async () => {
  await t?.close();
});

describe('printer path routes', () => {
  it('answers the path a version gets on a printer', async () => {
    const answer = await call(
      'GET',
      viewer,
      `/api/printers/${luna}/printer-path?versionId=${versionId}`,
    );
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toEqual({ path: 'Shared/Wand handles x4 v1.gcode', sharedFolder: null });
  });

  it('an unknown version or printer answers 404', async () => {
    const none = '00000000-0000-4000-8000-000000000000';
    const noVersion = await call(
      'GET',
      viewer,
      `/api/printers/${luna}/printer-path?versionId=${none}`,
    );
    expect(noVersion.json()).toMatchObject({ code: 'version_not_found' });
    const noPrinter = await call(
      'GET',
      viewer,
      `/api/printers/${none}/printer-path?versionId=${versionId}`,
    );
    expect(noPrinter.json()).toMatchObject({ code: 'printer_not_found' });
  });

  it('previews a template and prefix on the newest version', async () => {
    const body = { template: '{plate}/v{version}', prefix: 'farm' };
    const answer = await call('POST', admin, '/api/printer-path/preview', body);
    expect(answer.json()).toEqual({ path: 'farm/Wand handles x4/v1.gcode' });
    expect((await call('POST', viewer, '/api/printer-path/preview', body)).statusCode).toBe(403);
  });

  it('refuses a template that is not one', async () => {
    const answer = await call('POST', admin, '/api/printer-path/preview', {
      template: '{cat}',
      prefix: '',
    });
    expect(answer.statusCode).toBe(400);
  });
});
