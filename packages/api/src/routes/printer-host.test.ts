import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, SERVICE_FILES_OFF, type TestApp } from '../test-app.ts';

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
  // Every service file is on by default; these tests count what lies on the printer.
  await t.settings.setFarm(SERVICE_FILES_OFF, t.clock.now());
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sim.setConfigFiles({
    'printer.cfg': '[printer]\nkinematics: corexy\n',
    'big.cfg': 'x'.repeat(1024 * 1024 + 1),
  });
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
  await until('host details', () => {
    const host = t.farm.hostInfo(id);
    return host?.disk != null && host.versions.klipper !== null;
  });
  // The backup on connect reads the file too; the tests below count only their own reads.
  await until('the first configuration backup', () => sim.httpRequests.length > 0);
  sim.httpRequests.length = 0;
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

const get = (session: string, url: string) =>
  t.app.inject({ method: 'GET', url, cookies: { pb_session: session } });

describe('host details and config files', () => {
  it('shows the host to anyone who may see printers', async () => {
    const response = await get(viewer, `/api/printers/${id}/host`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      hostname: 'mittens',
      distribution: 'Debian GNU/Linux 12 (bookworm)',
      versions: { klipper: 'v0.12.0-sim', moonraker: 'v0.9.3-sim' },
      cpu: { model: 'Cat board 4 Rev 1.0', cores: 4, usagePercent: 12.5 },
      disk: { totalBytes: 31_000_000_000 },
      network: [{ name: 'wlan0', addresses: ['192.0.2.31', '2001:db8::31'] }],
      uptimeS: 3600,
    });
    expect(
      (await get(viewer, '/api/printers/00000000-0000-4000-8000-000000000000/host')).statusCode,
    ).toBe(404);
  });

  it('lists the config files to anyone who may see printers', async () => {
    const response = await get(viewer, `/api/printers/${id}/config-files`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([
      { path: 'big.cfg', sizeBytes: 1024 * 1024 + 1, modifiedAt: '2026-10-26T07:33:20.000Z' },
      { path: 'printer.cfg', sizeBytes: 29, modifiedAt: '2026-10-26T07:33:20.000Z' },
    ]);
  });

  it('shows a file only to those who manage printers, since it may hold secrets', async () => {
    const url = `/api/printers/${id}/config-files/content?path=printer.cfg`;
    expect((await get(viewer, url)).statusCode).toBe(403);
    const response = await get(admin, url);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      path: 'printer.cfg',
      content: '[printer]\nkinematics: corexy\n',
    });
    expect(sim.httpRequests).toEqual(['GET /server/files/config/printer.cfg']);
  });

  it('refuses a file the printer does not list or one too large to show', async () => {
    const content = (path: string) =>
      get(admin, `/api/printers/${id}/config-files/content?path=${encodeURIComponent(path)}`);
    expect((await content('../moonraker.conf')).statusCode).toBe(404);
    expect((await content('dog.cfg')).statusCode).toBe(404);
    expect((await content('big.cfg')).statusCode).toBe(413);
    expect(sim.httpRequests).toEqual(['GET /server/files/config/printer.cfg']);
  });

  it('says so when the printer cannot be asked', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: { name: 'Lynx', baseUrl: 'http://127.0.0.1:1', apiKey: 'cat-key' },
    });
    const away = created.json().id;
    expect((await get(viewer, `/api/printers/${away}/config-files`)).statusCode).toBe(503);
    expect(
      (await get(admin, `/api/printers/${away}/config-files/content?path=printer.cfg`)).statusCode,
    ).toBe(503);
    const host = await get(viewer, `/api/printers/${away}/host`);
    expect(host.json()).toMatchObject({ hostname: null, memory: null, network: [] });
  });
});
