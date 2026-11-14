import { rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let viewer: string;
let catTower: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await t.createUser('tabby', 'mrrp-mrrp', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  viewer = await t.login('tabby', 'mrrp-mrrp');
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const tower = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  catTower = (await t.models.createProfile({ modelId: tower.id, name: 'Cat Tower 0.4' })).id;
});

afterAll(async () => {
  await t?.close();
});

const profileOf = async (session: string) =>
  (
    await t.app.inject({
      method: 'GET',
      url: '/api/printer-profiles',
      cookies: { pb_session: session },
    })
  )
    .json()
    .find((p: { id: string }) => p.id === catTower);

describe('printer profiles and slicer addresses', () => {
  it('each person sees their own address, and one without files.upload sees none', async () => {
    expect((await profileOf(admin)).slicerEndpoint).toBeNull();
    expect((await profileOf(operator)).slicerEndpoint).toBeNull();
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/slicer-endpoints',
      cookies: { pb_session: operator },
      payload: { printerProfileId: catTower },
    });
    const own = await profileOf(operator);
    expect(own.slicerEndpoint).toEqual({ id: created.json().endpoint.id, lastFileAt: null });
    expect((await profileOf(admin)).slicerEndpoint).toBeNull();
    expect((await profileOf(viewer)).slicerEndpoint).toBeUndefined();
  });
});
