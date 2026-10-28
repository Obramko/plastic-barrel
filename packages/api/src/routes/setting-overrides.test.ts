import { rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let viewer: string;
let modelId: string;
let printerId: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
  modelId = (
    await t.models.createModel({
      vendor: 'Whiskers Works',
      name: 'Mittens 220',
      bed: { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 },
    })
  ).id;
  const profile = await t.models.createProfile({ modelId, name: 'Mittens 0.4' });
  // Nothing listens on the discard port, so the printer stays offline and no real printer is asked.
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/printers',
    cookies: { pb_session: admin },
    payload: {
      name: 'Pumpkin',
      baseUrl: 'http://127.0.0.1:9',
      apiKey: null,
      profileId: profile.id,
    },
  });
  expect(created.statusCode).toBe(201);
  printerId = created.json().id;
});

afterAll(async () => {
  await t?.close();
});

function request(session: string, method: 'GET' | 'PUT', url: string, payload?: object) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
}

const printerUrl = () => `/api/printers/${printerId}/settings`;
const modelUrl = () => `/api/printer-models/${modelId}/settings`;

describe('model and printer setting overrides', () => {
  it('shows the farm values while nothing overrides them', async () => {
    const response = await request(viewer, 'GET', printerUrl());
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      coolingMin: { value: 0, from: 'farm', farm: 0, model: null, printer: null },
      offlineNotifyMin: { value: 5, from: 'farm', farm: 5, model: null, printer: null },
    });
    expect((await request(viewer, 'GET', modelUrl())).json()).toEqual({
      coolingMin: { value: 0, from: 'farm', farm: 0, model: null },
      offlineNotifyMin: { value: 5, from: 'farm', farm: 5, model: null },
    });
  });

  it('cools every printer of a model for the model’s time', async () => {
    const response = await request(admin, 'PUT', modelUrl(), { coolingMin: 30 });
    expect(response.statusCode).toBe(200);
    expect(response.json().coolingMin).toEqual({ value: 30, from: 'model', farm: 0, model: 30 });
    expect((await request(viewer, 'GET', printerUrl())).json().coolingMin).toEqual({
      value: 30,
      from: 'model',
      farm: 0,
      model: 30,
      printer: null,
    });
    expect(t.farm.view(printerId)?.coolingS).toBe(1800);
  });

  it('takes the printer’s own value over the model’s, until it is cleared', async () => {
    const set = await request(admin, 'PUT', printerUrl(), { coolingMin: 5, offlineNotifyMin: 1 });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toEqual({
      coolingMin: { value: 5, from: 'printer', farm: 0, model: 30, printer: 5 },
      offlineNotifyMin: { value: 1, from: 'printer', farm: 5, model: null, printer: 1 },
    });
    expect(t.farm.view(printerId)?.coolingS).toBe(300);

    const cleared = await request(admin, 'PUT', printerUrl(), { coolingMin: null });
    expect(cleared.json().coolingMin).toMatchObject({ value: 30, from: 'model', printer: null });
    expect(cleared.json().offlineNotifyMin).toMatchObject({ value: 1, from: 'printer' });
    expect(t.farm.view(printerId)?.coolingS).toBe(1800);
  });

  it('follows a new farm value where nothing overrides it', async () => {
    const farm = await request(admin, 'PUT', '/api/settings/farm', { offlineNotifyMin: 10 });
    expect(farm.statusCode).toBe(200);
    expect((await request(viewer, 'GET', modelUrl())).json().offlineNotifyMin).toEqual({
      value: 10,
      from: 'farm',
      farm: 10,
      model: null,
    });
  });

  it('lets only printers.manage change overrides', async () => {
    expect((await request(viewer, 'PUT', printerUrl(), { coolingMin: 1 })).statusCode).toBe(403);
    expect((await request(viewer, 'PUT', modelUrl(), { coolingMin: 1 })).statusCode).toBe(403);
  });

  it.each([
    ['a cooling time over 120 minutes', { coolingMin: 121 }, 'invalid_request'],
    ['a negative offline delay', { offlineNotifyMin: -1 }, 'invalid_request'],
    ['an offline delay over 240 minutes', { offlineNotifyMin: 241 }, 'invalid_request'],
    ['a setting a printer cannot override', { language: 'uk' }, 'not_overridable_setting'],
    ['an unknown setting', { catnipLevel: 11 }, 'unknown_setting'],
  ] as const)('refuses %s', async (_, payload, code) => {
    for (const url of [printerUrl(), modelUrl()]) {
      const response = await request(admin, 'PUT', url, payload);
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe(code);
    }
  });

  it('answers 404 for an unknown printer or model', async () => {
    const unknown = '00000000-0000-4000-8000-000000000000';
    for (const url of [
      `/api/printers/${unknown}/settings`,
      `/api/printer-models/${unknown}/settings`,
    ]) {
      expect((await request(viewer, 'GET', url)).statusCode).toBe(404);
      expect((await request(admin, 'PUT', url, { coolingMin: 1 })).statusCode).toBe(404);
    }
  });
});
