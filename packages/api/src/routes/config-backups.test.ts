import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, SERVICE_FILES_OFF, type TestApp } from '../test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let admin: string;
let viewer: string;
let id: string;

const PRINTER_CFG = '[printer]\nkinematics: corexy\nmax_velocity: 300\n';

async function until(what: string, condition: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const get = (session: string, url: string) =>
  t.app.inject({ method: 'GET', url, cookies: { pb_session: session } });
const backUp = (session: string, printer = id) =>
  t.app.inject({
    method: 'POST',
    url: `/api/printers/${printer}/config-backups`,
    cookies: { pb_session: session },
  });

interface Listed {
  lastRun: { takenAt: string; changes: unknown[]; skipped: unknown[] } | null;
  files: Array<{ path: string; versions: Array<{ id: number; removed: boolean }> }>;
}

async function history(): Promise<Listed> {
  return (await get(viewer, `/api/printers/${id}/config-backups`)).json();
}

function versionsOf(listed: Listed, path: string) {
  return listed.files.find((file) => file.path === path)?.versions ?? [];
}

beforeAll(async () => {
  t = await createTestApp();
  // Every service file is on by default; these tests count what lies on the printer.
  await t.settings.setFarm(SERVICE_FILES_OFF, t.clock.now());
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sim.setConfigFiles({
    'printer.cfg': PRINTER_CFG,
    'macros/purr.cfg': '[gcode_macro PURR]\ngcode: M117 purr\n',
    'tabby.png': 'not really a picture',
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
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

describe('configuration backups', () => {
  it('backs a printer up when it connects, copying only text files within the limit', async () => {
    await until('the first backup', async () => (await history()).lastRun !== null);
    const listed = await history();
    expect(listed.files.map((file) => file.path)).toEqual(['macros/purr.cfg', 'printer.cfg']);
    expect(versionsOf(listed, 'printer.cfg')).toEqual([
      {
        id: expect.any(Number),
        takenAt: '2026-10-26T03:00:00.000Z',
        removed: false,
        sizeBytes: PRINTER_CFG.length,
        modifiedAt: '2026-10-26T07:33:20.000Z',
      },
    ]);
    expect(listed.lastRun?.skipped).toEqual([
      { path: 'big.cfg', reason: 'too_large' },
      { path: 'tabby.png', reason: 'binary' },
    ]);
    // Only reads, and only of the text files.
    expect(sim.httpRequests.sort()).toEqual([
      'GET /server/files/config/macros/purr.cfg',
      'GET /server/files/config/printer.cfg',
    ]);
    // The first copies are no change for the log.
    const log = (await get(viewer, `/api/printers/${id}/log`)).json();
    expect(log).toEqual([]);
  });

  it('backs up on demand for those who manage printers and logs what changed', async () => {
    expect((await backUp(viewer)).statusCode).toBe(403);
    const unchanged = await backUp(admin);
    expect(unchanged.statusCode).toBe(200);
    expect(unchanged.json().changes).toEqual([]);

    sim.setConfigFiles({
      'printer.cfg': PRINTER_CFG.replace('300', '250'),
      'tabby.png': 'not really a picture',
      'mouse.cfg': '[laser_mouse]\n',
    });
    t.clock.advance(60_000);
    const changed = await backUp(admin);
    expect(changed.json()).toEqual({
      takenAt: '2026-10-26T03:01:00.000Z',
      changes: [
        { path: 'mouse.cfg', change: 'added' },
        { path: 'printer.cfg', change: 'changed' },
        { path: 'macros/purr.cfg', change: 'removed' },
      ],
      skipped: [{ path: 'tabby.png', reason: 'binary' }],
    });
    const listed = await history();
    expect(versionsOf(listed, 'printer.cfg')).toHaveLength(2);
    expect(versionsOf(listed, 'macros/purr.cfg')[0]?.removed).toBe(true);

    const log = (await get(viewer, `/api/printers/${id}/log`)).json();
    expect(log).toEqual([
      {
        id: expect.any(String),
        condition: 'config_changed',
        subject: 'mouse.cfg, printer.cfg, macros/purr.cfg',
        severity: 'info',
        message: null,
        value: null,
        raisedAt: '2026-10-26T03:01:00.000Z',
        clearedAt: '2026-10-26T03:01:00.000Z',
        via: null,
        failed: false,
      },
    ]);
  });

  it('shows a version and a diff only to those who manage printers', async () => {
    const [newer, older] = versionsOf(await history(), 'printer.cfg');
    const versionUrl = `/api/printers/${id}/config-backups/versions/${older?.id}`;
    expect((await get(viewer, versionUrl)).statusCode).toBe(403);
    expect((await get(admin, versionUrl)).json()).toMatchObject({
      path: 'printer.cfg',
      removed: false,
      content: PRINTER_CFG,
    });

    const diffUrl = `/api/printers/${id}/config-backups/diff?from=${older?.id}&to=${newer?.id}`;
    expect((await get(viewer, diffUrl)).statusCode).toBe(403);
    const diff = await get(admin, diffUrl);
    expect(diff.statusCode).toBe(200);
    const body = diff.json();
    expect(body.from).toMatchObject({ id: older?.id, path: 'printer.cfg' });
    expect(body.to).toMatchObject({ id: newer?.id, path: 'printer.cfg' });
    expect(body.hunks).toEqual([
      {
        oldStart: 1,
        oldLines: 3,
        newStart: 1,
        newLines: 3,
        lines: [
          { kind: 'context', text: '[printer]' },
          { kind: 'context', text: 'kinematics: corexy' },
          { kind: 'removed', text: 'max_velocity: 300' },
          { kind: 'added', text: 'max_velocity: 250' },
        ],
      },
    ]);
    expect(body.unified).toContain('--- printer.cfg');
    expect(body.unified).toContain('-max_velocity: 300\n+max_velocity: 250');
  });

  it('diffs a removed file as an empty one', async () => {
    const [gone, kept] = versionsOf(await history(), 'macros/purr.cfg');
    const body = (
      await get(admin, `/api/printers/${id}/config-backups/diff?from=${kept?.id}&to=${gone?.id}`)
    ).json();
    expect(body.hunks[0].lines.map((line: { kind: string }) => line.kind)).toEqual([
      'removed',
      'removed',
    ]);
  });

  it('refuses versions of another printer or none at all', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: { name: 'Lynx', baseUrl: 'http://127.0.0.1:1', apiKey: 'cat-key' },
    });
    const lynx = created.json().id;
    const [version] = versionsOf(await history(), 'printer.cfg');
    const other = await get(admin, `/api/printers/${lynx}/config-backups/versions/${version?.id}`);
    expect(other.statusCode).toBe(404);
    expect(other.json().code).toBe('config_version_not_found');
    expect(
      (await get(admin, `/api/printers/${id}/config-backups/diff?from=${version?.id}&to=999999`))
        .statusCode,
    ).toBe(404);
    expect((await get(viewer, `/api/printers/${lynx}/config-backups`)).json()).toEqual({
      lastRun: null,
      files: [],
    });
    expect((await backUp(admin, lynx)).statusCode).toBe(503);
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect((await get(viewer, `/api/printers/${unknown}/config-backups`)).statusCode).toBe(404);
    expect((await backUp(admin, unknown)).statusCode).toBe(404);
  });

  it('answers 410 when the bytes of a version are gone', async () => {
    const [newer, older] = versionsOf(await history(), 'printer.cfg');
    const stored = await t.database.db
      .selectFrom('config_versions')
      .select('sha256')
      .where('id', '=', older?.id ?? 0)
      .executeTakeFirstOrThrow();
    await t.database.db
      .deleteFrom('stored_file_bytes')
      .where('sha256', '=', stored.sha256 ?? '')
      .execute();
    try {
      const version = await get(admin, `/api/printers/${id}/config-backups/versions/${older?.id}`);
      expect(version.statusCode).toBe(410);
      expect(version.json().code).toBe('file_missing');
      const diff = await get(
        admin,
        `/api/printers/${id}/config-backups/diff?from=${older?.id}&to=${newer?.id}`,
      );
      expect(diff.statusCode).toBe(410);
      expect(diff.json().code).toBe('file_missing');
    } finally {
      // Put the bytes back so the later tests find the backup whole.
      await t.database.db
        .insertInto('stored_file_bytes')
        .values({ sha256: stored.sha256 ?? '', bytes: Buffer.from(PRINTER_CFG) })
        .execute();
    }
  });

  it('keeps as many versions of a file as the farm setting says', async () => {
    const put = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: { configBackupKeepVersions: 1 },
    });
    expect(put.statusCode).toBe(200);
    await until('the new setting', async () => {
      await backUp(admin);
      return versionsOf(await history(), 'printer.cfg').length === 1;
    });
  });

  it('keeps the other files when the printer does not send one, and names it', async () => {
    sim.setConfigFiles({ 'printer.cfg': '[printer]\n', 'mouse.cfg': '[laser_mouse]\n' });
    t.clock.advance(60_000);
    await backUp(admin);
    sim.setConfigFiles({
      'printer.cfg': '[printer]\nmax_z: 200\n',
      'mouse.cfg': '[laser_mouse]\n',
    });
    sim.setConfigFileFailing('mouse.cfg', true);
    t.clock.advance(60_000);
    const partial = await backUp(admin);
    sim.setConfigFileFailing('mouse.cfg', false);
    expect(partial.statusCode).toBe(200);
    expect(partial.json()).toMatchObject({
      changes: [{ path: 'printer.cfg', change: 'changed' }],
      skipped: [{ path: 'mouse.cfg', reason: 'no_answer' }],
    });
    expect(versionsOf(await history(), 'mouse.cfg')[0]?.removed).toBe(false);
    expect((await get(viewer, `/api/printers/${id}/log`)).json()).toContainEqual(
      expect.objectContaining({
        condition: 'config_unread',
        subject: 'mouse.cfg',
        severity: 'info',
      }),
    );
  });
});
