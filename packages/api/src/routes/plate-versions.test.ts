import { Readable } from 'node:stream';
import { currentVersion } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm } from '../print-test-support.ts';

let farm: PrintFarm;
let operator: string;
let viewer: string;

const call = (method: 'PUT' | 'DELETE', url: string, session = operator, payload?: object) =>
  farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
const makeCurrent = (plateId: string, versionId: string, session = operator) =>
  call('PUT', `/api/plates/${plateId}/current-version`, session, { versionId });
const remove = (versionId: string, session = operator) =>
  call('DELETE', `/api/plate-versions/${versionId}`, session);

/** A plate with two versions of its own bytes, both printable. */
async function twoVersions(name: string) {
  const plate = await farm.plateOf(name, Buffer.from(`G1 X1 ; ${name} one\n`));
  const second = await farm.versionAdded(plate.id, Buffer.from(`G1 X2 ; ${name} two\n`));
  return { plateId: plate.id, first: plate.versionId, second };
}

/** Adds a version that also yields a feather clip, with a file and a print time. */
async function withClip(plateId: string): Promise<string> {
  const plate = await farm.t.plates.get(plateId);
  const before = plate?.versions.at(-1);
  const clip = await farm.t.parts.create(`Feather clip for ${plateId}`);
  const version = await farm.t.plates.addVersion(plateId, {
    yields: { ...before?.yields, [clip.id]: 2 },
    slots: before?.slots ?? [],
    durationS: 3600,
    bedTempC: 60,
  });
  const stored = await farm.t.files.put(
    Readable.from([Buffer.from(`G1 X9 ; ${plateId}\n`)]),
    GCODE_KIND,
  );
  await farm.t.database.db.transaction().execute(async (trx) => {
    await farm.t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
  });
  return version.id;
}

/** Puts the plate into a row of the default location's Day queue. */
async function inRow(plateId: string): Promise<void> {
  const plate = await farm.t.plates.get(plateId);
  const location = await farm.t.locations.default();
  const day = (await farm.t.queues.list({ kind: 'location', id: location.id })).find(
    (queue) => queue.preset === 'day',
  );
  const targets = Object.fromEntries(
    Object.keys((plate && currentVersion(plate, plate.versions)?.yields) ?? {}).map((partId) => [
      partId,
      8,
    ]),
  );
  await farm.t.queues.addRow(
    day?.id ?? '',
    { plateIds: [plateId], targets, rules: {} },
    { newAt: 1 },
  );
}

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await farm.t.createUser('socks', 'socks-socks', ['viewer']);
  operator = await farm.t.login('mittens', 'mew-mew-mew');
  viewer = await farm.t.login('socks', 'socks-socks');
});

afterAll(async () => {
  await farm?.close();
});

describe('making a version current', () => {
  it('needs files.confirm', async () => {
    const { plateId, first } = await twoVersions('Wand handles P1');
    expect((await makeCurrent(plateId, first, viewer)).statusCode).toBe(403);
  });

  it('the plate then names it as current', async () => {
    const { plateId, first, second } = await twoVersions('Wand handles P2');
    const before = await farm.t.app.inject({
      method: 'GET',
      url: `/api/plates/${plateId}`,
      cookies: { pb_session: operator },
    });
    expect(before.json().currentVersionId).toBe(second);
    const response = await makeCurrent(plateId, first);
    expect(response.statusCode).toBe(200);
    expect(response.json().currentVersionId).toBe(first);
  });

  it('refuses a version that cannot print', async () => {
    const { plateId } = await twoVersions('Wand handles P3');
    const unsliced = await farm.t.plates.addVersion(plateId, {
      yields: (await farm.t.plates.get(plateId))?.versions[0]?.yields ?? {},
      slots: (await farm.t.plates.get(plateId))?.versions[0]?.slots ?? [],
    });
    const refused = await makeCurrent(plateId, unsliced.id);
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'version_not_printable']);
  });

  it('refuses a version of another plate', async () => {
    const one = await twoVersions('Wand handles P4');
    const other = await twoVersions('Wand handles P5');
    const refused = await makeCurrent(one.plateId, other.first);
    expect([refused.statusCode, refused.json().code]).toEqual([404, 'version_not_found']);
  });

  it('refuses a version with other parts while a queue row prints the plate', async () => {
    const { plateId } = await twoVersions('Wand handles P6');
    const clipped = await withClip(plateId);
    await farm.t.plates.choose(plateId, (await farm.t.plates.get(plateId))?.versions[0]?.id ?? '');
    await inRow(plateId);
    const refused = await makeCurrent(plateId, clipped);
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'parts_differ']);
  });
});

describe('deleting a version', () => {
  it('needs files.confirm', async () => {
    const { first } = await twoVersions('Wand handles D1');
    expect((await remove(first, viewer)).statusCode).toBe(403);
  });

  it('the only version left cannot be deleted', async () => {
    const plate = await farm.plateOf('Wand handles D2', Buffer.from('G1 X1 ; D2\n'));
    const refused = await remove(plate.versionId);
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'last_version']);
  });

  it('a version a print uses cannot be deleted', async () => {
    const { first } = await twoVersions('Wand handles D3');
    const { id } = await farm.addPrinter('Luna D3');
    const run = await farm.t.runs.create({
      printerId: id,
      printerName: 'Luna D3',
      versionId: first,
      source: 'manager',
      startedBy: null,
      path: 'Wand handles D3.gcode',
      state: 'waiting_for_power',
      yields: {},
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: farm.t.clock.now(),
    });
    const refused = await remove(first);
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'version_in_use']);
    await farm.t.runs.setState(run.id, 'ended', farm.t.clock.now(), { outcome: 'cancelled' });
  });

  it('the current version goes with its files, and the one before becomes current', async () => {
    const { plateId, first, second } = await twoVersions('Wand handles D4');
    const response = await remove(second);
    expect(response.statusCode).toBe(200);
    expect(response.json().versions.map((v: { id: string }) => v.id)).toEqual([first]);
    expect(response.json().currentVersionId).toBe(first);
    expect((await farm.t.plateFiles.files(second)).marked).toBeNull();
    expect((await farm.t.plates.version(second))?.deletedAt).toEqual(farm.t.clock.now());
    const next = await farm.versionAdded(plateId, Buffer.from('G1 X3 ; D4 three\n'));
    expect((await farm.t.plates.version(next))?.number).toBe(3);
  });

  it('a deleted version answers 404', async () => {
    const { first } = await twoVersions('Wand handles D5');
    await farm.versionAdded((await farm.t.plates.version(first))?.plateId ?? '');
    expect((await remove(first)).statusCode).toBe(200);
    const again = await remove(first);
    expect([again.statusCode, again.json().code]).toEqual([404, 'version_not_found']);
  });

  it('refuses when a version with other parts would become current under a queue row', async () => {
    const { plateId } = await twoVersions('Wand handles D6');
    const clipped = await withClip(plateId);
    await inRow(plateId);
    const refused = await remove(clipped);
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'parts_differ']);
  });
});
