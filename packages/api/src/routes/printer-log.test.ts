import { OVERHEAT_CONFIRM_S } from '@plastic-barrel/core';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';
import { until } from '../test-until.ts';

let t: TestApp;
let sim: MoonrakerSim;
let admin: string;
let viewer: string;
let operator: string;
let id: string;

beforeAll(async () => {
  t = await createTestApp();
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('tiger', 'roar-roar', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
  operator = await t.login('tiger', 'roar-roar');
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
    await until(
      'the hotter host',
      () => t.farm.view(id)?.snapshot.health.host?.cpuTemperature === 90.5,
    );
    await t.farm.whenIdle();
    // A host counts as overheating once it has read hot for a while (F189).
    expect(t.farm.view(id)?.warnings).toEqual([]);
    t.clock.advance(OVERHEAT_CONFIRM_S * 1000);
    sim.setHost({ cpuTemp: 90.6 });
    await until('the warning', () => (t.farm.view(id)?.warnings.length ?? 0) > 0);
    expect(t.farm.view(id)?.warnings).toMatchObject([
      { condition: 'host_overheating', severity: 'warning', value: 90.6 },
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
    // The three warnings, and the check of a printer seen for the first time.
    expect(entries.map((entry: { condition: string }) => entry.condition).sort()).toEqual([
      'driver_overheated',
      'driver_overheating',
      'host_overheating',
      'needs_check',
    ]);
    expect(entries).toContainEqual({
      id: expect.any(String),
      condition: 'driver_overheated',
      subject: 'stepper_x',
      severity: 'critical',
      message: null,
      value: null,
      raisedAt: '2026-10-26T03:00:10.000Z',
      clearedAt: null,
      via: null,
      failed: false,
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
    expect(rest).toHaveLength(3);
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

describe('a light command in the log', () => {
  const SUBJECT = 'Head on 100 % (lease; held by nobody): failed';
  let entryId: string;

  beforeAll(async () => {
    entryId = await t.printerLog.addEvent(
      id,
      {
        condition: 'light_command',
        subject: SUBJECT,
        message: 'whisker_lamp not found on this printer',
      },
      t.clock.now(),
    );
  });

  const entryFor = async (session: string) => {
    const response = await log(session, '?limit=200');
    expect(response.statusCode).toBe(200);
    const entries = response.json() as Array<{ id: string; subject: string; message: string }>;
    return { body: response.body, entry: entries.find((entry) => entry.id === entryId) };
  };

  it("an admin reads the device's message", async () => {
    const { entry } = await entryFor(admin);
    expect(entry).toMatchObject({
      subject: SUBJECT,
      message: 'whisker_lamp not found on this printer',
    });
  });

  it('a viewer and an operator read the line without the message', async () => {
    for (const session of [viewer, operator]) {
      const { body, entry } = await entryFor(session);
      expect(entry).toMatchObject({ subject: SUBJECT, message: null });
      expect(body).not.toContain('whisker_lamp');
    }
  });

  it('other entries keep their message for a viewer', async () => {
    const shutdown = await t.printerLog.add(
      id,
      {
        condition: 'klipper_shutdown',
        subject: null,
        severity: 'critical',
        message: "MCU 'mcu' shutdown: Timer too close",
        value: null,
      },
      t.clock.now(),
    );
    await t.printerLog.clear(shutdown, t.clock.now());
    const response = await log(viewer, '?limit=200');
    const entries = response.json() as Array<{ id: string; message: string | null }>;
    expect(entries.find((entry) => entry.id === shutdown)?.message).toBe(
      "MCU 'mcu' shutdown: Timer too close",
    );
  });
});
