import { Readable } from 'node:stream';
import { IMAGE_KIND } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm } from '../print-test-support.ts';

const DAY = 24 * 3600_000;

let farm: PrintFarm;
let admin: string;
let operator: string;
let plateId: string;
const versions: string[] = [];

const get = (url: string, session: string) =>
  farm.t.app.inject({ method: 'GET', url, cookies: { pb_session: session } });
const hasFile = async () =>
  (await farm.t.plates.get(plateId))?.versions.map((version) => version.hasFile);

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('whiskers', 'purr-purr', ['admin']);
  await farm.t.createUser('mittens', 'mew-mew-mew', ['operator']);
  admin = await farm.t.login('whiskers', 'purr-purr');
  operator = await farm.t.login('mittens', 'mew-mew-mew');
  const plate = await farm.plateOf('Scratching post', Buffer.from('G1 X1 ; post 1\n'));
  plateId = plate.id;
  versions.push(plate.versionId);
  for (const n of [2, 3, 4]) {
    versions.push(await farm.versionAdded(plateId, Buffer.from(`G1 X${n} ; post ${n}\n`)));
  }
  await farm.t.database.db
    .updateTable('plate_versions')
    .set({ created_at: new Date(farm.t.clock.now().getTime() - 40 * DAY) })
    .where('plate_id', '=', plateId)
    .execute();
});

afterAll(async () => {
  await farm?.close();
});

describe('the cleanup of old plate version files', () => {
  it('needs settings.manage', async () => {
    expect((await get('/api/files/version-cleanup', operator)).statusCode).toBe(403);
  });

  it('is off, keeps three versions and 90 days, and still says what other numbers free', async () => {
    expect((await get('/api/files/version-cleanup', admin)).json()).toEqual({
      versions: 0,
      plates: 0,
      bytes: 0,
    });
    const other = (await get('/api/files/version-cleanup?keep=2&days=30', admin)).json();
    expect(other).toMatchObject({ versions: 2, plates: 1 });
    expect(other.bytes).toBeGreaterThan(0);
    for (const query of ['keep=0', 'days=0', 'keep=51']) {
      expect((await get(`/api/files/version-cleanup?${query}`, admin)).statusCode).toBe(400);
    }
  });

  it('deletes nothing while off, and follows the settings once on', async () => {
    await farm.t.settings.setFarm({ versionFilesKeepDays: 30 }, farm.t.clock.now());
    expect(await farm.t.versionCleanup.run()).toBe(0);
    expect(await hasFile()).toEqual([true, true, true, true]);
    await farm.t.settings.setFarm({ versionFilesCleanup: 'on' }, farm.t.clock.now());
    expect(await farm.t.versionCleanup.run()).toBe(1);
    expect(await hasFile()).toEqual([false, true, true, true]);
    const plate = (await get(`/api/plates/${plateId}`, admin)).json();
    expect(plate.versions[0]).toMatchObject({
      id: versions[0],
      number: 1,
      filesDeletedAt: farm.t.clock.now().toISOString(),
    });
  });

  it('a cleaned version a person deletes lets its picture go too', async () => {
    const cleaned = versions[0] as string;
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const picture = await farm.t.files.put(Readable.from([png]), IMAGE_KIND);
    await farm.t.database.db
      .transaction()
      .execute((trx) => farm.t.plateFiles.attach(trx, cleaned, 'thumbnail', picture.sha256));
    const response = await farm.t.app.inject({
      method: 'DELETE',
      url: `/api/plate-versions/${cleaned}`,
      cookies: { pb_session: admin },
    });
    expect(response.statusCode).toBe(200);
    expect((await farm.t.plateFiles.files(cleaned)).thumbnail).toBeNull();
  });
});
