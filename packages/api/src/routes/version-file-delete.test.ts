import type { SchedulerPlate } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm } from '../print-test-support.ts';

let farm: PrintFarm;
let operator: string;
let viewer: string;
let plate: SchedulerPlate;

const remove = (versionId: string, session = operator) =>
  farm.t.app.inject({
    method: 'DELETE',
    url: `/api/plate-versions/${versionId}/files`,
    cookies: { pb_session: session },
  });

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await farm.t.createUser('socks', 'socks-socks', ['viewer']);
  operator = await farm.t.login('mittens', 'mew-mew-mew');
  viewer = await farm.t.login('socks', 'socks-socks');
  plate = await farm.plateOf('Wand handles x4', Buffer.from('G1 X1 ; version one\n'));
  await farm.versionAdded(plate.id, Buffer.from('G1 X2 ; version two\n'));
});

afterAll(async () => {
  await farm?.close();
});

describe('deleting an old version’s file', () => {
  it('needs files.confirm', async () => {
    expect((await remove(plate.versionId, viewer)).statusCode).toBe(403);
  });

  it('the newest version’s file cannot be deleted', async () => {
    const stored = await farm.t.plates.get(plate.id);
    const newest = stored?.versions.at(-1)?.id ?? '';
    const refused = await remove(newest);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('newest_version');
  });

  it('a version of an open run cannot', async () => {
    const { id } = await farm.addPrinter('Luna');
    const run = await farm.t.runs.create({
      printerId: id,
      printerName: 'Luna',
      versionId: plate.versionId,
      source: 'manager',
      startedBy: null,
      path: 'Wand handles x4.gcode',
      state: 'waiting_for_power',
      yields: {},
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: farm.t.clock.now(),
    });
    const refused = await remove(plate.versionId);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('version_in_use');
    await farm.t.runs.setState(run.id, 'ended', farm.t.clock.now(), { outcome: 'cancelled' });
  });

  it('the bytes go once nothing uses them, and the version stays marked', async () => {
    const { marked } = await farm.t.plateFiles.files(plate.versionId);
    expect(marked).not.toBeNull();
    expect((await remove(plate.versionId)).statusCode).toBe(204);
    const version = await farm.t.plates.version(plate.versionId);
    expect(version?.hasFile).toBe(false);
    expect(version?.filesDeletedAt).toEqual(farm.t.clock.now());
    const files = await farm.t.plateFiles.files(plate.versionId);
    expect(files.marked).toBeNull();
    const row = await farm.t.database.db
      .selectFrom('file_usage')
      .select('sha256')
      .where('ref_id', '=', plate.versionId)
      .execute();
    expect(row).toEqual([]);
  });

  it('a version that shares its bytes keeps them', async () => {
    const shared = Buffer.from('G1 X5 ; the same bytes\n');
    const twin = await farm.plateOf('Wand handles twin', shared);
    await farm.versionAdded(twin.id, shared);
    expect((await remove(twin.versionId)).statusCode).toBe(204);
    const stored = await farm.t.plates.get(twin.id);
    const newest = stored?.versions.at(-1);
    expect(newest?.hasFile).toBe(true);
    const { marked } = await farm.t.plateFiles.files(newest?.id ?? '');
    const kept = await farm.t.database.db
      .selectFrom('stored_files')
      .select('sha256')
      .where('sha256', '=', marked ?? '')
      .executeTakeFirst();
    expect(kept).toBeDefined();
  });
});
