import { SERVICE_ACTIONS } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let operator: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  operator = await t.login('mittens', 'mew-mew-mew');
});

afterAll(async () => {
  await t?.close();
});

function get(url: string, session: string | null = operator) {
  return t.app.inject({
    method: 'GET',
    url,
    ...(session === null ? {} : { cookies: { pb_session: session } }),
  });
}

const PNG_SIGNATURE = '89504e470d0a1a0a';
const query = (extra: Record<string, string | number> = {}) =>
  new URLSearchParams(
    Object.fromEntries(
      Object.entries({
        action: 'cleared',
        width: 300,
        height: 300,
        style: 'coloured',
        language: 'en',
        ...extra,
      }).map(([key, value]) => [key, String(value)]),
    ),
  ).toString();

describe('service file thumbnails', () => {
  it('the example is a PNG of the asked size', async () => {
    const response = await get(
      `/api/service-files/thumbnail?${query({ width: 300, height: 120 })}`,
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['cache-control']).toMatch(/max-age=\d+/);
    const bytes = response.rawPayload;
    expect(bytes.subarray(0, 8).toString('hex')).toBe(PNG_SIGNATURE);
    expect(bytes.readUInt32BE(16)).toBe(300);
    expect(bytes.readUInt32BE(20)).toBe(120);
  });

  it('the same request draws the same bytes, and the language and style change them', async () => {
    const first = await get(`/api/service-files/thumbnail?${query()}`);
    const again = await get(`/api/service-files/thumbnail?${query()}`);
    const ukrainian = await get(`/api/service-files/thumbnail?${query({ language: 'uk' })}`);
    const dark = await get(`/api/service-files/thumbnail?${query({ style: 'dark' })}`);
    expect(again.rawPayload.equals(first.rawPayload)).toBe(true);
    expect(ukrainian.rawPayload.equals(first.rawPayload)).toBe(false);
    expect(dark.rawPayload.equals(first.rawPayload)).toBe(false);
  });

  it.each(SERVICE_ACTIONS)('draws %s', async (action) => {
    const response = await get(`/api/service-files/thumbnail?${query({ action })}`);
    expect(response.statusCode).toBe(200);
  });

  it('a size above 1024 is refused', async () => {
    for (const extra of [{ width: 1025 }, { height: 1025 }]) {
      const response = await get(`/api/service-files/thumbnail?${query(extra)}`);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: 'invalid_request' });
    }
  });

  it.each([
    ['a zero width', { width: 0 }],
    ['a fractional height', { height: '10.5' }],
    ['an unknown action', { action: 'purr' }],
    ['an unknown style', { style: 'neon' }],
    ['an unknown language', { language: 'fr' }],
  ])('%s is refused', async (_name, extra) => {
    const response = await get(`/api/service-files/thumbnail?${query(extra)}`);
    expect(response.statusCode).toBe(400);
  });

  it('needs a signed-in person', async () => {
    const response = await get(`/api/service-files/thumbnail?${query()}`, null);
    expect(response.statusCode).toBe(401);
  });
});

describe('service file macros', () => {
  it('the macros name every action, Repair and Repair, all rejected last', async () => {
    const response = await get('/api/service-files/macros');
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.macros.map((macro: { action: string }) => macro.action)).toEqual([
      ...SERVICE_ACTIONS,
    ]);
    for (const action of SERVICE_ACTIONS) {
      expect(body.text).toContain(`[gcode_macro PB_${action.toUpperCase()}]`);
      expect(body.text).toContain(`action:plastic_barrel_${action}`);
    }
    // The new file sorts next to Repair (clear-to-repair spec 6.5), as All rejected follows Cleared.
    expect(body.macros.slice(-2)).toMatchObject([
      { action: 'repair', name: 'PB_REPAIR' },
      { action: 'repair_all_rejected', name: 'PB_REPAIR_ALL_REJECTED' },
    ]);
    expect(body.text).toContain('action:plastic_barrel_repair');
    expect(body.text).toContain('action:plastic_barrel_repair_all_rejected');
    expect(body.macros[0]).toMatchObject({ name: 'PB_CLEARED' });
    expect(body.macros[0].text).toContain('PB_CLEARED');
  });

  it('needs a signed-in person', async () => {
    const response = await get('/api/service-files/macros', null);
    expect(response.statusCode).toBe(401);
  });
});
