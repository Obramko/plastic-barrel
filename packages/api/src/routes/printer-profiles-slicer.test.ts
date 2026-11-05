import { rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let catTower: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const tower = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  catTower = (await t.models.createProfile({ modelId: tower.id, name: 'Cat Tower 0.4' })).id;
});

afterAll(async () => {
  await t?.close();
});

const profiles = (session: string) =>
  t.app.inject({ method: 'GET', url: '/api/printer-profiles', cookies: { pb_session: session } });

describe('printer profiles and slicer endpoints', () => {
  it('the printer profiles route hides the endpoint from a principal without slicer.keys', async () => {
    const profileOf = async (session: string) =>
      (await profiles(session)).json().find((p: { id: string }) => p.id === catTower);
    expect((await profileOf(admin)).slicerEndpoint).toBeNull();
    await t.app.inject({
      method: 'POST',
      url: '/api/slicer-endpoints',
      cookies: { pb_session: admin },
      payload: { printerProfileId: catTower },
    });
    const own = await profileOf(admin);
    expect(own.slicerEndpoint).toMatchObject({ lastFileAt: null });
    expect(typeof own.slicerEndpoint.id).toBe('string');
    expect((await profileOf(operator)).slicerEndpoint).toBeUndefined();
  });
});
