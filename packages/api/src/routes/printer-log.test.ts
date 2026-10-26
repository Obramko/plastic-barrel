import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let admin: string;
let viewer: string;
let id: string;

async function until(what: string, condition: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

beforeAll(async () => {
  t = await createTestApp();
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/printers',
    cookies: { pb_session: admin },
    payload: { name: 'Tiger', baseUrl: sim.url, apiKey: 'cat-key' },
  });
  id = created.json().id;
  await until('online', () => t.farm.view(id)?.snapshot.health.host !== null);
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

const log = (session: string, query = '') =>
  t.app.inject({
    method: 'GET',
    url: `/api/printers/${id}/log${query}`,
    cookies: { pb_session: session },
  });

describe('printer warnings and the error log', () => {
  it('follows the farm settings for how hot a host may get', async () => {
    const raised = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: { hostTemperatureLimitC: 95 },
    });
    expect(raised.statusCode).toBe(200);
    sim.setHost({ cpuTemp: 90 });
    await until('the hot host', () => t.farm.view(id)?.snapshot.health.host?.cpuTemperature === 90);
    await t.farm.whenIdle();
    expect(t.farm.view(id)?.warnings).toEqual([]);

    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: { hostTemperatureLimitC: 85 },
    });
    sim.setHost({ cpuTemp: 90.5 });
    await until('the warning', () => (t.farm.view(id)?.warnings.length ?? 0) > 0);
    expect(t.farm.view(id)?.warnings).toMatchObject([
      { condition: 'host_overheating', severity: 'warning', value: 90.5 },
    ]);
  });

  it('notifies once and shows the warning in the log and the printer', async () => {
    sim.setHost({ cpuTemp: 91 });
    sim.setDriverStatus('stepper_x', { ot: 1, otpw: 1 });
    await until('the driver', () => (t.farm.view(id)?.warnings.length ?? 0) === 3);
    await t.farm.whenIdle();
    const notifications = await t.app.inject({
      method: 'GET',
      url: '/api/notifications',
      cookies: { pb_session: admin },
    });
    expect(
      (notifications.json() as Array<{ kind: string; reason: string | null }>)
        .filter((notification) => notification.kind === 'printer_warning')
        .map((notification) => notification.reason)
        .sort(),
    ).toEqual(['driver_overheated', 'driver_overheating', 'host_overheating']);

    const response = await log(viewer);
    expect(response.statusCode).toBe(200);
    const entries = response.json();
    expect(entries).toHaveLength(3);
    expect(entries).toContainEqual({
      id: expect.any(String),
      condition: 'driver_overheated',
      subject: 'stepper_x',
      severity: 'critical',
      message: null,
      value: null,
      raisedAt: '2026-10-26T03:00:00.000Z',
      clearedAt: null,
    });
    const view = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}`,
      cookies: { pb_session: viewer },
    });
    expect(view.json().warnings).toHaveLength(3);
  });

  it('pages through the log and refuses what it cannot answer', async () => {
    const first = (await log(viewer, '?limit=1')).json();
    expect(first).toHaveLength(1);
    const rest = (await log(viewer, `?limit=10&before=${first[0].id}`)).json();
    expect(rest).toHaveLength(2);
    expect((await log(viewer, '?limit=0')).statusCode).toBe(400);
    const unknown = await t.app.inject({
      method: 'GET',
      url: '/api/printers/00000000-0000-4000-8000-000000000000/log',
      cookies: { pb_session: viewer },
    });
    expect(unknown.statusCode).toBe(404);
    const anonymous = await t.app.inject({ method: 'GET', url: `/api/printers/${id}/log` });
    expect(anonymous.statusCode).toBe(401);
  });
});
