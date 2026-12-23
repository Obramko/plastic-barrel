import { Readable } from 'node:stream';
import type { SchedulerPlate } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixture, type PrintFarm, printFarm, until } from '../print-test-support.ts';

let farm: PrintFarm;
let admin: string;
let operator: string;
let plate: SchedulerPlate;

function send(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  session: string,
  payload?: unknown,
) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

const start = (printerId: string, session: string, change: Record<string, unknown> = {}) =>
  send('POST', `/api/printers/${printerId}/print`, session, {
    versionId: plate.versionId,
    spool: null,
    overrideBlock: false,
    power: 'wait',
    ...change,
  });

const once = (session: string, id: string, path: string, change: Record<string, unknown> = {}) =>
  send('POST', `/api/printers/${id}/print`, session, {
    path,
    sizeBytes: 8,
    modifiedAt: '2026-11-06T10:00:00.000Z',
    spool: null,
    overrideBlock: false,
    power: 'wait',
    ...change,
  });

const oneOff = (
  session: string,
  id: string,
  uploadId: string,
  change: Record<string, unknown> = {},
) =>
  send('POST', `/api/printers/${id}/print`, session, {
    uploadId,
    spool: null,
    overrideBlock: false,
    power: 'wait',
    ...change,
  });

/** A plate whose one object reaches `x` millimetres along the bed. */
async function plateReaching(name: string, x: number): Promise<SchedulerPlate> {
  const reaching = await farm.plateOf(name);
  await farm.t.database.db.transaction().execute(async (trx) => {
    await farm.t.plateFiles.setObjects(trx, reaching.versionId, [
      {
        name: 'Wand handle',
        outline: [
          [10, 10],
          [x, 10],
          [x, 50],
        ],
        partId: farm.handle,
      },
    ]);
  });
  return reaching;
}

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('whiskers', 'purr-purr', ['admin']);
  await farm.t.createUser('mittens', 'mew-mew-mew', ['operator']);
  admin = await farm.t.login('whiskers', 'purr-purr');
  operator = await farm.t.login('mittens', 'mew-mew-mew');
  plate = await farm.plateOf('Wand handles x4');
});

afterAll(async () => {
  await farm?.close();
});

describe('start routes', () => {
  it('the plates of Luna list only the printable ones', async () => {
    const { id } = await farm.addPrinter('Luna');
    const other = await farm.t.models.createProfile({
      modelId: (await farm.t.models.listModels())[0]?.id ?? '',
      name: 'Kitten Mini 0.6',
      variant: '0.6',
      nozzleDiameters: [0.6],
    });
    await farm.t.plates.create({
      name: 'For another printer',
      printerProfileId: other.id,
      requiredTags: [],
    });
    const answer = await send('GET', `/api/printers/${id}/plates`, operator);
    expect(answer.statusCode).toBe(200);
    expect(answer.json().printable).toEqual([
      expect.objectContaining({
        plateId: plate.id,
        plateName: 'Wand handles x4',
        versionId: plate.versionId,
        durationS: 3600,
        historyS: null,
        grams: 41.3,
        onPrinter: false,
      }),
    ]);
    expect(answer.json().hurdles).toEqual([]);
  });

  it('a plate offers the version a person marked as current, and a newer one is no refusal', async () => {
    const { id } = await farm.addPrinter('Luna chosen');
    const chosen = await farm.plateOf('Chosen wand', Buffer.from('G1 X1 ; chosen one\n'));
    const newer = await farm.versionAdded(chosen.id, Buffer.from('G1 X2 ; chosen two\n'));
    await farm.t.plates.choose(chosen.id, chosen.versionId);
    const answer = (await send('GET', `/api/printers/${id}/plates`, operator)).json();
    const offered = answer.printable.find(
      (entry: { plateId: string }) => entry.plateId === chosen.id,
    );
    expect(offered?.versionId).toBe(chosen.versionId);
    expect(
      answer.refused.filter((entry: { versionId: string | null }) => entry.versionId === newer),
    ).toEqual([]);
    await farm.t.plates.update(chosen.id, { archived: true });
  });

  it('the plates of a printer say which are service plates', async () => {
    const { id } = await farm.addPrinter('Cleaner');
    const sweep = await farm.t.plates.create({
      name: 'Bed sweep',
      printerProfileId: farm.catTower,
      requiredTags: [],
      service: true,
    });
    const version = await farm.t.plates.addVersion(sweep.id, {
      yields: {},
      slots: [{ slot: 0, filamentProfileId: farm.pla, grams: 3 }],
      bedTempC: 60,
      durationS: 300,
    });
    const stored = await farm.t.files.put(
      Readable.from([fixture('orca-wand-handles-one-slot.gcode')]),
      GCODE_KIND,
    );
    await farm.t.database.db.transaction().execute(async (trx) => {
      await farm.t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
    });
    const answer = await send('GET', `/api/printers/${id}/plates`, operator);
    expect(answer.json().printable).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ plateName: 'Wand handles x4', service: false }),
        expect.objectContaining({ plateName: 'Bed sweep', service: true, parts: [] }),
      ]),
    );
  });

  it('a start preview shows no refusal on a free printer', async () => {
    const { id } = await farm.addPrinter('Preview');
    const answer = await send(
      'GET',
      `/api/printers/${id}/start-preview?versionId=${plate.versionId}`,
      operator,
    );
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({
      warnings: [],
      block: null,
      power: null,
      hurdles: [],
      refusals: [],
    });
  });

  it('a start answers 202 with the run', async () => {
    const { id, sim } = await farm.addPrinter('Mittens');
    const answer = await start(id, operator);
    expect(answer.statusCode).toBe(202);
    const { runId } = answer.json();
    await until('the target', () => (farm.t.farm.view(id)?.snapshot.heaters[0]?.target ?? 0) > 0);
    sim.heatUp();
    await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
    const read = await send('GET', `/api/print-runs/${runId}`, operator);
    expect(read.json()).toMatchObject({
      id: runId,
      state: 'printing',
      plate: { id: plate.id, name: 'Wand handles x4', versionNumber: 1 },
      startedByName: 'mittens',
    });
  });

  it('a start from a row records the row and credits its order', async () => {
    const order = await farm.t.orders.create(
      {
        name: 'Cat wands for the shelter',
        deadline: null,
        target: { kind: 'part', partId: farm.handle, count: 40 },
        parts: [],
      },
      null,
    );
    const location = (await farm.t.locations.default()).id;
    const day = (await farm.t.queues.list({ kind: 'location', id: location })).find(
      (queue) => queue.preset === 'day',
    );
    if (day === undefined) throw new Error('no Day');
    const row = await farm.t.queues.addRow(
      day.id,
      { orderId: order.id, plateIds: [plate.id], targets: { [farm.handle]: 40 }, rules: {} },
      { newAt: 1 },
    );
    const other = await farm.plateOf('Wand handles x6');

    const { id } = await farm.addPrinter('Row cat Ginger');
    const mismatch = await start(id, operator, { versionId: other.versionId, rowId: row.id });
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json()).toMatchObject({ code: 'row_mismatch' });

    const answer = await start(id, operator, { rowId: row.id });
    expect(answer.statusCode).toBe(202);
    const run = await farm.t.runs.get(answer.json().runId);
    expect(run?.rowId).toBe(row.id);
    expect(run?.allocation).toEqual([{ orderId: order.id, partId: farm.handle, count: 4 }]);
    expect((await farm.t.queues.row(row.id)).progress[farm.handle]).toMatchObject({
      printing: 4,
      left: 36,
    });
    expect((await farm.t.orders.get(order.id))?.needs[0]).toMatchObject({ printing: 4, left: 36 });

    await farm.t.orders.setPaused(order.id, true);
    const { id: second } = await farm.addPrinter('Row cat Pumpkin');
    const closed = await start(second, operator, { rowId: row.id });
    expect(closed.statusCode).toBe(409);
    expect(closed.json()).toMatchObject({ code: 'row_closed' });
  });

  it('a one-off start answers 202 with a run that has no version', async () => {
    const { id, sim } = await farm.addPrinter('Socks');
    sim.files.put('calibration-cube.gcode', new Uint8Array(8));
    const answer = await once(operator, id, 'calibration-cube.gcode');
    expect(answer.statusCode).toBe(202);
    const run = await farm.t.runs.get(answer.json().runId);
    expect(run).toMatchObject({ versionId: null, path: 'calibration-cube.gcode' });
    await until('the end', async () => (await farm.t.runs.get(run?.id ?? ''))?.state === 'ended');
    expect((await farm.t.runs.get(run?.id ?? ''))?.reason).toBe('file_changed');
  });

  it('a one-off start of a path Luna does not list answers 404', async () => {
    const { id } = await farm.addPrinter('Empty');
    const answer = await once(operator, id, 'gone.gcode');
    expect(answer.statusCode).toBe(404);
    expect(answer.json().code).toBe('not_found');
  });

  it('a one-off preview shows the file and its nozzle against the profile', async () => {
    const { id, sim } = await farm.addPrinter('Bella');
    sim.files.put('calibration-cube.gcode', new Uint8Array(8));
    sim.files.setMetadata('calibration-cube.gcode', { nozzle_diameter: 0.4 });
    const answer = await send(
      'GET',
      `/api/printers/${id}/start-preview?path=calibration-cube.gcode`,
      operator,
    );
    expect(answer.json()).toMatchObject({
      file: { sizeBytes: 8, note: { fileNozzleMm: 0.4, profileNozzleMm: 0.4, matches: true } },
    });
  });

  describe('a one-off upload', () => {
    it('starts with no version and no allocation, and answers 202', async () => {
      const { id, sim } = await farm.addPrinter('Tiger one-off');
      const uploadId = await farm.oneOffOf('Keychain cat.gcode');
      const answer = await oneOff(operator, id, uploadId);
      expect(answer.statusCode).toBe(202);
      const { runId } = answer.json();
      await until('the target', () => (farm.t.farm.view(id)?.snapshot.heaters[0]?.target ?? 0) > 0);
      expect(farm.t.farm.view(id)?.snapshot.heaters[0]?.target).toBe(60);
      sim.heatUp();
      await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
      expect(await farm.t.runs.get(runId)).toMatchObject({
        versionId: null,
        uploadId,
        allocation: [],
        path: 'One-off/Keychain cat.gcode',
      });
      const stored = await farm.t.database.db
        .selectFrom('print_runs')
        .select('started_via')
        .where('id', '=', runId)
        .executeTakeFirstOrThrow();
      expect(stored.started_via).toBe('web');
    });

    it('previews the file’s reading with no allocation and the spool warnings', async () => {
      const { id } = await farm.addPrinter('Luna one-off');
      await send('PUT', `/api/printers/${id}/filament`, operator, {
        filament: { material: 'PLA', colour: 'black', remainingG: 20 },
      });
      const uploadId = await farm.oneOffOf('Laser mouse.gcode');
      const answer = await send(
        'GET',
        `/api/printers/${id}/start-preview?uploadId=${uploadId}`,
        operator,
      );
      expect(answer.statusCode).toBe(200);
      expect(answer.json()).toMatchObject({
        tools: [],
        refusals: [],
        hurdles: [],
        bedOverrun: null,
        warnings: [{ kind: 'may_run_short', slot: 0, remainingG: 20, neededG: 41.3 }],
        oneOff: { durationS: 8045, bedTempC: 60, grams: 41.3 },
        names: { profiles: { [farm.pla]: 'Cat PLA Black' } },
      });
    });

    it('a file that changes filament at a pause or was sliced for another profile is refused', async () => {
      const { id } = await farm.addPrinter('Mochi one-off');
      const paused = await farm.oneOffOf(
        'Laser mice.gcode',
        fixture('prusa-laser-mouse-pause-change.gcode'),
      );
      expect((await oneOff(operator, id, paused)).statusCode).toBe(409);
      const changing = await send(
        'GET',
        `/api/printers/${id}/start-preview?uploadId=${paused}`,
        operator,
      );
      // The mice also pass the edge of the 220 mm bed.
      expect(changing.json().refusals).toEqual(['bed_too_small', 'one_off_pause_change']);
      const mismatch = { slicedFor: 'Kitten Mini 0.6', sentThrough: 'Cat Tower 0.4' };
      const other = await farm.oneOffOf('Kitten cat.gcode', undefined, { mismatch });
      expect((await oneOff(operator, id, other)).json().code).toBe('other_profile');
      const preview = await send(
        'GET',
        `/api/printers/${id}/start-preview?uploadId=${other}`,
        operator,
      );
      expect(preview.json().refusals).toEqual(['other_profile']);
      expect(await farm.t.runs.open(id)).toBeNull();
    });

    it('a discarded file is refused and an unknown one is not found', async () => {
      const { id } = await farm.addPrinter('Socks one-off');
      const uploadId = await farm.oneOffOf('Gone cat.gcode');
      await farm.t.uploads.markDiscarded(uploadId, null);
      const discarded = await oneOff(operator, id, uploadId);
      expect(discarded.statusCode).toBe(409);
      expect(discarded.json().code).toBe('upload_not_one_off');
      const preview = await send(
        'GET',
        `/api/printers/${id}/start-preview?uploadId=${uploadId}`,
        operator,
      );
      expect(preview.statusCode).toBe(409);
      expect(preview.json().code).toBe('upload_not_one_off');
      const unknown = await oneOff(operator, id, '00000000-0000-4000-8000-000000000000');
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json().code).toBe('upload_not_found');
    });
  });

  it('an operator cannot override a block', async () => {
    const { id } = await farm.addPrinter('Block');
    const answer = await start(id, operator, { overrideBlock: true });
    expect(answer.statusCode).toBe(403);
    expect(answer.json().code).toBe('override_needed');
  });

  it('start now over the budget needs prints.override', async () => {
    const { id } = await farm.addPrinter('Budget');
    const answer = await start(id, operator, { power: 'over_budget' });
    expect(answer.statusCode).toBe(403);
    expect(answer.json().code).toBe('override_needed');
  });

  it('"save this compatibility" needs filaments.map', async () => {
    const { id } = await farm.addPrinter('Compat');
    await farm.t.accounts.createRole('starter', {
      labels: { en: 'Starter', uk: 'Запускач' },
      permissions: ['prints.start'],
    });
    await farm.t.createUser('socks', 'mew-mew-mew', ['starter']);
    const starter = await farm.t.login('socks', 'mew-mew-mew');
    const answer = await start(id, starter, { spool: { save: true } });
    expect(answer.statusCode).toBe(403);
    expect(answer.json().code).toBe('override_needed');
  });

  describe('links for the filament profiles of the plate', () => {
    const profile = (name: string) =>
      farm.t.colours.createProfile({
        name,
        printerProfileId: farm.catTower,
        material: 'PLA',
      });
    const linksOf = async (id: string) => (await farm.t.colours.getProfile(id))?.filamentIds;
    /** A version of the plate whose one filament has the profile. */
    async function versionOf(name: string, filamentProfileId: string) {
      const made = await farm.plateOf(name);
      const version = await farm.t.plates.addVersion(made.id, {
        yields: { [farm.handle]: 4 },
        slots: [{ slot: 0, filamentProfileId, grams: 41.3 }],
        bedTempC: 60,
        durationS: 3600,
      });
      const stored = await farm.t.files.put(
        Readable.from([Buffer.from(`G1 X4 ; ${name}\n`)]),
        GCODE_KIND,
      );
      await farm.t.database.db.transaction().execute(async (trx) => {
        await farm.t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
      });
      return version.id;
    }

    it('are saved with the start', async () => {
      const { id } = await farm.addPrinter('Linker');
      const fresh = await profile('Tabby PLA 15 December');
      const versionId = await versionOf('Linked wands', fresh.id);
      const links = [{ filamentProfileId: fresh.id, filamentIds: ['7', '9'] }];
      const answer = await start(id, admin, { versionId, spool: { save: false, links } });
      expect(answer.statusCode, answer.body).toBe(202);
      expect(await linksOf(fresh.id)).toEqual(['7', '9']);
    });

    it('answer 400 for a profile with links or of another plate, and nothing starts', async () => {
      const { id } = await farm.addPrinter('Refuser');
      const linked = await profile('Tabby PLA 16 December');
      await farm.t.colours.linkProfile(linked.id, ['7']);
      const versionId = await versionOf('Refused wands', linked.id);
      const other = await profile('Tabby PLA 17 December');
      for (const filamentProfileId of [linked.id, other.id]) {
        const links = [{ filamentProfileId, filamentIds: ['9'] }];
        const answer = await start(id, admin, { versionId, spool: { save: false, links } });
        expect(answer.statusCode).toBe(400);
        expect(answer.json().code).toBe('invalid_request');
      }
      expect(await linksOf(linked.id)).toEqual(['7']);
      expect(await linksOf(other.id)).toEqual([]);
      expect(await farm.t.runs.open(id)).toBeNull();
    });

    it('need filaments.map', async () => {
      const { id } = await farm.addPrinter('Unmapped');
      await farm.t.accounts.createRole('only_starts', {
        labels: { en: 'Only starts' },
        permissions: ['prints.start'],
      });
      await farm.t.createUser('nala', 'mew-mew-mew', ['only_starts']);
      const session = await farm.t.login('nala', 'mew-mew-mew');
      const links = [{ filamentProfileId: farm.pla, filamentIds: ['7'] }];
      const answer = await start(id, session, { spool: { save: false, links } });
      expect(answer.statusCode).toBe(403);
      expect(answer.json().code).toBe('override_needed');
    });
  });

  it('a block in force without an override answers 409', async () => {
    const { id } = await farm.addPrinter('Blocked');
    const created = await send('POST', '/api/print-blocks', admin, {
      scope: { kind: 'printer', id },
      note: 'cat nap',
      timing: { kind: 'once', until: null },
    });
    expect(created.statusCode).toBe(201);
    const answer = await start(id, operator);
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('print_blocked');
    const preview = await send(
      'GET',
      `/api/printers/${id}/start-preview?versionId=${plate.versionId}`,
      operator,
    );
    expect(preview.json().block).toMatchObject({ note: 'cat nap', endsAt: null });
  });

  it('a start on a printer that needs a check answers 409 needs_check', async () => {
    const { id } = await farm.addPrinter('Checked');
    await farm.t.farm.latchNeedsCheck(id, 'preheat_timeout');
    const answer = await start(id, operator);
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('needs_check');
  });

  it('a start on a printing printer answers 409 with the refusal', async () => {
    const { id, sim } = await farm.addPrinter('Busy');
    sim.setStatus({ print_stats: { state: 'printing', filename: 'a.gcode' } });
    await until('the print', () => farm.t.farm.view(id)?.state === 'printing');
    const answer = await start(id, operator);
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('printing');
  });
});

describe('the bed a printer really has', () => {
  let plain: string;

  beforeAll(async () => {
    ({ id: plain } = await farm.addPrinter('Plain'));
  });

  const refusalsOf = async (id: string, versionId: string) =>
    (await send('GET', `/api/printers/${id}/start-preview?versionId=${versionId}`, operator)).json()
      .refusals;

  it('a file past the catalog bed starts on a printer whose limits reach it', async () => {
    const { id, sim } = await farm.addPrinter('Widened');
    const reaching = await plateReaching('Long wand', 229);
    expect(await refusalsOf(id, reaching.versionId)).toContain('bed_too_small');
    sim.setStatus({ toolhead: { axis_maximum: [230, 230, 250, 0] } });
    await until('the wider limits', () => {
      return farm.t.farm.view(id)?.snapshot.axisLimits?.maxX === 230;
    });
    expect(await refusalsOf(id, reaching.versionId)).toEqual([]);
  });

  it('printers of one profile are checked each by its own limits', async () => {
    const wide = await farm.addPrinter('Wide');
    const narrow = await farm.addPrinter('Narrow');
    const reaching = await plateReaching('Bell wand', 210);
    wide.sim.setStatus({ toolhead: { axis_maximum: [230, 230, 250, 0] } });
    narrow.sim.setStatus({ toolhead: { axis_maximum: [200, 200, 250, 0] } });
    await until('the narrow limits', () => {
      return farm.t.farm.view(narrow.id)?.snapshot.axisLimits?.maxX === 200;
    });
    await until('the wide limits', () => {
      return farm.t.farm.view(wide.id)?.snapshot.axisLimits?.maxX === 230;
    });
    expect(await refusalsOf(wide.id, reaching.versionId)).toEqual([]);
    expect(await refusalsOf(narrow.id, reaching.versionId)).toContain('bed_too_small');
  });

  it('a plate refused on its own account says why, past the printable list', async () => {
    const id = plain;
    const reaching = await plateReaching('Too long wand', 229);
    const answer = (await send('GET', `/api/printers/${id}/plates`, operator)).json();
    expect(answer.printable.map((choice: { plateId: string }) => choice.plateId)).not.toContain(
      reaching.id,
    );
    expect(answer.refused).toContainEqual({
      plateId: reaching.id,
      plateName: 'Too long wand',
      versionId: reaching.versionId,
      refusals: ['bed_too_small'],
      bedOverrun: { axis: 'x', side: 'max', objectsMm: 229, printerMm: 220 },
    });
  });

  it('the start preview gives the same numbers', async () => {
    const id = plain;
    const reaching = await plateReaching('Another long wand', 225);
    const answer = await send(
      'GET',
      `/api/printers/${id}/start-preview?versionId=${reaching.versionId}`,
      operator,
    );
    expect(answer.json().bedOverrun).toEqual({
      axis: 'x',
      side: 'max',
      objectsMm: 225,
      printerMm: 220,
    });
  });

  it('a plate of another profile and a plate without a printable version say why', async () => {
    const id = plain;
    const other = await farm.t.models.createProfile({
      modelId: (await farm.t.models.listModels())[0]?.id ?? '',
      name: 'Kitten Mini 0.8',
      variant: '0.8',
      nozzleDiameters: [0.8],
    });
    const foreign = await farm.t.plates.create({
      name: 'Kitten plate',
      printerProfileId: other.id,
      requiredTags: [],
    });
    const empty = await farm.t.plates.create({
      name: 'Empty plate',
      printerProfileId: farm.catTower,
      requiredTags: [],
    });
    const { refused } = (await send('GET', `/api/printers/${id}/plates`, operator)).json();
    expect(refused).toContainEqual({
      plateId: foreign.id,
      plateName: 'Kitten plate',
      versionId: null,
      refusals: ['other_profile'],
      bedOverrun: null,
    });
    expect(refused).toContainEqual({
      plateId: empty.id,
      plateName: 'Empty plate',
      versionId: null,
      refusals: ['not_printable'],
      bedOverrun: null,
    });
  });

  it('a version newer than the printable one says it cannot print', async () => {
    const id = plain;
    const printable = await farm.plateOf('Wand with a bare version');
    const bare = await farm.t.plates.addVersion(printable.id, {
      yields: { [farm.handle]: 4 },
      slots: [{ slot: 0, filamentProfileId: farm.pla, grams: 41.3 }],
      bedTempC: 60,
      durationS: null,
    });
    const answer = (await send('GET', `/api/printers/${id}/plates`, operator)).json();
    expect(answer.printable).toContainEqual(
      expect.objectContaining({ plateId: printable.id, versionId: printable.versionId }),
    );
    expect(answer.refused).toContainEqual({
      plateId: printable.id,
      plateName: 'Wand with a bare version',
      versionId: bare.id,
      refusals: ['not_printable'],
      bedOverrun: null,
    });
  });
});

describe('a printer in repair', () => {
  let starter: string;

  beforeAll(async () => {
    await farm.t.accounts.createRole('just_starts', {
      labels: { en: 'Starter' },
      permissions: ['printers.view', 'prints.start'],
    });
    await farm.t.createUser('oreo', 'mew-mew-mew', ['just_starts']);
    starter = await farm.t.login('oreo', 'mew-mew-mew');
  });

  async function inRepair(name: string) {
    const printer = await farm.addPrinter(name);
    await farm.t.farm.setMode(printer.id, 'out_of_service');
    return printer;
  }

  it('refuses a start without a word to print in repair', async () => {
    const { id } = await inRepair('Pumpkin');
    const answer = await start(id, operator);
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toMatchObject({ code: 'out_of_service' });
  });

  it('an operator may print in repair: the printer stays there, the run and the log say so', async () => {
    const { id, sim } = await inRepair('Biscuit');
    const answer = await start(id, operator, { printInRepair: true });
    expect(answer.statusCode).toBe(202);
    const { runId } = answer.json() as { runId: string };
    await until('the target', () => (farm.t.farm.view(id)?.snapshot.heaters[0]?.target ?? 0) > 0);
    sim.heatUp();
    await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
    expect((await farm.t.runs.get(runId))?.overrides.inRepair).toBe(true);
    expect(farm.t.farm.view(id)?.mode).toBe('out_of_service');
    const log = await farm.t.printerLog.list(id, { limit: 10 });
    expect(log.find((entry) => entry.condition === 'start_in_repair')?.subject).toBe('mittens');
  });

  it('printing in repair needs printers.operate', async () => {
    const { id } = await inRepair('Noodle');
    const answer = await start(id, starter, { printInRepair: true });
    expect(answer.statusCode).toBe(403);
    expect(answer.json()).toMatchObject({ code: 'override_needed' });
  });

  it('a word to print in repair goes past no other refusal and records nothing in service', async () => {
    const { id, sim } = await inRepair('Pepper');
    sim.setStatus({ print_stats: { state: 'printing', filename: 'wand.gcode' } });
    await until('the job', () => farm.t.farm.view(id)?.state === 'printing');
    const busy = await start(id, operator, { printInRepair: true });
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ code: 'printing' });

    const { id: inService, sim: free } = await farm.addPrinter('Ziggy');
    const answer = await start(inService, operator, { printInRepair: true });
    expect(answer.statusCode).toBe(202);
    const { runId } = answer.json() as { runId: string };
    await until(
      'the target',
      () => (farm.t.farm.view(inService)?.snapshot.heaters[0]?.target ?? 0) > 0,
    );
    free.heatUp();
    await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
    expect((await farm.t.runs.get(runId))?.overrides.inRepair).toBeUndefined();
  });
});

describe('a printer left heating after a failed job', () => {
  const OUTER = 'heater_generic heater_bed_outer';

  /** A job that stopped in a bed mesh with both bed zones on, checked and cleared by a person. */
  async function leftHeating(name: string) {
    const printer = await farm.addPrinter(name, {}, undefined, (sim) => {
      sim.setStatus({
        [OUTER]: { temperature: 22, target: 0, power: 0 },
        configfile: { settings: { heater_bed: { max_temp: 110 }, [OUTER]: { max_temp: 110 } } },
      });
    });
    const { id, sim } = printer;
    sim.setStatus({
      print_stats: { state: 'printing', filename: 'wand.gcode' },
      heater_bed: { target: 70 },
      [OUTER]: { target: 70 },
    });
    await until('the job', () => farm.t.farm.view(id)?.snapshot.job.state === 'printing');
    sim.failPrint('Probe samples exceed samples_tolerance');
    await until('the failure', () => farm.t.farm.view(id)?.needsCheck !== null);
    await farm.t.farm.clearNeedsCheck([id], { userId: null, via: 'web' });
    await farm.t.farm.clearPlates([id], { userId: null, via: 'web' });
    await until('the heat', () => farm.t.farm.view(id)?.state === 'heating');
    return printer;
  }

  const heatersOff = (id: string, session: string) =>
    send('POST', `/api/printers/${id}/heaters-off`, session);

  it('the preview says the heat is stray and carries the printer’s words', async () => {
    const { id } = await leftHeating('Tigger');
    const preview = await send(
      'GET',
      `/api/printers/${id}/start-preview?versionId=${plate.versionId}`,
      admin,
    );
    expect(preview.json()).toMatchObject({ refusals: ['heating'], strayHeat: true });
    const printer = farm.t.farm.view(id);
    expect(printer?.snapshot.job.message).toBe('Probe samples exceed samples_tolerance');
  });

  it('turning the heaters off switches every heater off, logs who and allows a start', async () => {
    const { id, sim } = await leftHeating('Simba');
    expect((await start(id, admin)).statusCode).toBe(409);
    const answer = await heatersOff(id, operator);
    expect(answer.statusCode).toBe(204);
    expect(sim.sentScripts).toContain('TURN_OFF_HEATERS');
    await until('the idle printer', () => farm.t.farm.view(id)?.state === 'idle');
    const log = await farm.t.printerLog.list(id, { limit: 10 });
    expect(log.find((entry) => entry.condition === 'heaters_off')?.subject).toBe('mittens');
    // Every heater's command is recorded with the person and the channel (R24).
    const mittens = await farm.t.accounts.findUserByUsername('mittens');
    const recorded = await farm.t.database.db
      .selectFrom('heater_actions')
      .select(['heater', 'purpose', 'user_id', 'via', 'set_c'])
      .where('printer_id', '=', id)
      .orderBy('heater')
      .execute();
    expect(recorded.length).toBe(farm.t.farm.view(id)?.snapshot.heaters.length);
    for (const row of recorded) {
      expect(row).toMatchObject({ purpose: 'person', user_id: mittens?.id, via: 'web' });
      expect(Number(row.set_c)).toBe(0);
    }
    expect((await start(id, admin)).statusCode).toBe(202);
  });

  it('needs printers.operate', async () => {
    const { id } = await leftHeating('Salem');
    await farm.t.createUser('patches', 'purr-purr-purr', ['viewer']);
    const viewer = await farm.t.login('patches', 'purr-purr-purr');
    expect((await heatersOff(id, viewer)).statusCode).toBe(403);
  });

  it('a real print keeps its heat', async () => {
    const { id, sim } = await farm.addPrinter('Felix');
    sim.setStatus({
      print_stats: { state: 'printing', filename: 'a.gcode' },
      heater_bed: { temperature: 30, target: 60, power: 1 },
    });
    await until('the print', () => farm.t.farm.view(id)?.snapshot.job.state === 'printing');
    const answer = await heatersOff(id, admin);
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toMatchObject({ code: 'printing' });
    expect(sim.sentScripts).not.toContain('TURN_OFF_HEATERS');
    const ignored = await start(id, admin, { overrideHeat: true });
    expect(ignored.statusCode).toBe(409);
  });

  it('a cold printer has nothing to turn off', async () => {
    const { id } = await farm.addPrinter('Oliver');
    const answer = await heatersOff(id, admin);
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toMatchObject({ code: 'not_heating' });
  });

  it('ignoring it needs prints.override', async () => {
    const { id } = await leftHeating('Tom');
    const answer = await start(id, operator, { overrideHeat: true });
    expect(answer.statusCode).toBe(403);
    expect(answer.json()).toMatchObject({ code: 'override_needed' });
  });

  it('ignoring it starts as on an idle printer: the farm’s bed target replaces the one set', async () => {
    const { id, sim } = await leftHeating('Duchess');
    const answer = await start(id, admin, { overrideHeat: true });
    expect(answer.statusCode).toBe(202);
    const { runId } = answer.json() as { runId: string };
    await until('the farm’s target', () =>
      (farm.t.farm.view(id)?.snapshot.heaters ?? [])
        .filter((heater) => heater.kind === 'bed')
        .every((heater) => heater.target === 60),
    );
    sim.heatUp();
    await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
    expect((await farm.t.runs.get(runId))?.overrides.strayHeat).toBe(true);
    const log = await farm.t.printerLog.list(id, { limit: 10 });
    expect(log.find((entry) => entry.condition === 'start_over_heat')?.subject).toBe('whiskers');
  });

  it('a start under way keeps its heat, and ignoring goes past no paused job', async () => {
    const { id, sim } = await leftHeating('Figaro');
    const started = await start(id, admin, { overrideHeat: true });
    const { runId } = started.json() as { runId: string };
    await until('the run', async () => (await farm.t.runs.get(runId))?.state === 'preheating');
    const answer = await heatersOff(id, admin);
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toMatchObject({ code: 'start_in_progress' });
    expect(sim.sentScripts).not.toContain('TURN_OFF_HEATERS');
    sim.heatUp();
    await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
    sim.setStatus({ print_stats: { state: 'paused' } });
    await until('the pause', () => farm.t.farm.view(id)?.state === 'paused');
    expect((await start(id, admin, { overrideHeat: true })).statusCode).toBe(409);
  });

  it('a cancelled start over stray heat leaves no bed on', async () => {
    const { id } = await leftHeating('Lucifer');
    const started = await start(id, admin, { overrideHeat: true });
    const { runId } = started.json() as { runId: string };
    await until('the run', async () => (await farm.t.runs.get(runId))?.state === 'preheating');
    const cancel = await send('POST', `/api/print-runs/${runId}/cancel`, admin);
    expect(cancel.statusCode).toBeLessThan(300);
    await until('the beds off', () =>
      (farm.t.farm.view(id)?.snapshot.heaters ?? []).every((heater) => heater.target === 0),
    );
  });

  it('ignoring it holds a nozzle left on too', async () => {
    const { id, sim } = await leftHeating('Sylvester');
    sim.setStatus({ extruder: { target: 200 } });
    await until('the nozzle', () =>
      (farm.t.farm.view(id)?.snapshot.heaters ?? []).some((heater) => heater.target === 200),
    );
    const answer = await start(id, admin, { overrideHeat: true });
    expect(answer.statusCode).toBe(202);
    const { runId } = answer.json() as { runId: string };
    await until('the farm’s target', () =>
      (farm.t.farm.view(id)?.snapshot.heaters ?? []).some((heater) => heater.target === 60),
    );
    sim.heatUp();
    await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
  });
});

describe('what the print dialog shows', () => {
  it('names the parts, products, customers and the file of each plate', async () => {
    const { id } = await farm.addPrinter('Dialog');
    const customer = await farm.t.customers.create('Cat Café');
    const product = await farm.t.products.create({
      name: 'Cat wand',
      customerId: customer.id,
      lines: [{ partId: farm.handle, quantity: 1, margin: null }],
    });
    await farm.t.products.create({ name: 'Scratching post', customerId: null, lines: [] });
    const answer = (await send('GET', `/api/printers/${id}/plates`, operator)).json();
    const choice = answer.printable.find(
      (entry: { plateId: string }) => entry.plateId === plate.id,
    );
    expect(choice).toMatchObject({
      parts: [{ partId: farm.handle, name: 'Wand handle', count: 4 }],
      products: [{ id: product.id, name: 'Cat wand' }],
      customerIds: [customer.id],
      heldVersion: null,
      spoolFits: null,
      fit: null,
    });
    expect(answer.customers).toContainEqual({ id: customer.id, name: 'Cat Café' });
    expect(answer.withoutPlates).toContainEqual(
      expect.objectContaining({ name: 'Scratching post' }),
    );
    expect(answer.visits).toEqual([]);
  });

  it("gives each plate's time from its finished prints next to the slicer's", async () => {
    const { id } = await farm.addPrinter('Timed');
    const timed = await farm.plateOf('Wand handles, timed');
    for (const [day, printedS] of [
      [1, 3100],
      [2, 3300],
      [3, 3200],
    ] as const) {
      const at = new Date(Date.UTC(2026, 10, day, 10));
      await farm.t.runs.create({
        printerId: id,
        printerName: 'Timed',
        versionId: timed.versionId,
        source: 'manager',
        startedBy: null,
        path: 'Wand handles, timed.gcode',
        state: 'printing',
        yields: {},
        allocation: [],
        slots: [],
        overrides: { block: null, overBudget: false },
        at,
        ended: { outcome: 'complete', at, printedS },
      });
    }
    const answer = (await send('GET', `/api/printers/${id}/plates`, operator)).json();
    expect(answer.printable).toContainEqual(
      expect.objectContaining({ plateId: timed.id, durationS: 3600, historyS: 3200 }),
    );
  });

  it('lists the active orders that need parts, the oldest first', async () => {
    const { id } = await farm.addPrinter('Needs');
    const order = (
      await send('POST', '/api/orders', admin, {
        name: 'Cat wands',
        deadline: '2026-11-12T10:00:00.000Z',
        target: { kind: 'part', partId: farm.handle, count: 4 },
        parts: [],
      })
    ).json();
    const answer = (await send('GET', `/api/printers/${id}/plates`, operator)).json();
    expect(answer.needs).toContainEqual({
      orderId: order.id,
      orderName: 'Cat wands',
      customerId: null,
      deadline: '2026-11-12T10:00:00.000Z',
      spoolRefused: false,
      parts: [{ partId: farm.handle, name: 'Wand handle', remaining: 4 }],
    });
  });

  it('names the nearest date of an order that is not covered', async () => {
    const { id } = await farm.addPrinter('Dates');
    const order = (
      await send('POST', '/api/orders', admin, {
        name: 'Cat wands by dates',
        deadline: '2027-01-31T10:00:00.000Z',
        earlier: [
          { deadline: '2026-12-20T10:00:00.000Z', quantity: 2 },
          { deadline: '2026-12-28T10:00:00.000Z', quantity: 3 },
        ],
        target: { kind: 'part', partId: farm.handle, count: 9 },
        parts: [],
      })
    ).json();
    const deadline = async () =>
      (await send('GET', `/api/printers/${id}/plates`, operator))
        .json()
        .needs.find((need: { orderId: string }) => need.orderId === order.id)?.deadline;
    expect(await deadline()).toBe('2026-12-20T10:00:00.000Z');
    await send('PATCH', `/api/orders/${order.id}`, admin, { made: { [farm.handle]: 2 } });
    expect(await deadline()).toBe('2026-12-28T10:00:00.000Z');
  });

  it('gives the planned visits of the printer’s location', async () => {
    const { id } = await farm.addPrinter('Visited');
    const location = farm.t.farm.view(id)?.location.id ?? '';
    const weekly = [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, from: '00:00', to: '23:59' }));
    await send('PUT', `/api/schedules/me/${location}`, admin, { weekly });
    const answer = (await send('GET', `/api/printers/${id}/plates`, operator)).json();
    expect(answer.visits.length).toBeGreaterThan(0);
    expect(answer.visits[0]).toEqual({ at: expect.any(String), printers: expect.any(Number) });
  });

  it('names the plates of other profiles for an empty search', async () => {
    const { id } = await farm.addPrinter('Elsewhere');
    const answer = (await send('GET', `/api/printers/${id}/plates`, operator)).json();
    expect(answer.elsewhere).toContainEqual({
      plateName: 'For another printer',
      profileName: 'Kitten Mini 0.6',
    });
  });
});

describe('printers that can print a plate', () => {
  it('printers of the plate’s profile come first, each other with its reason', async () => {
    const other = await farm.t.models.createProfile({
      modelId: (await farm.t.models.getProfile(farm.catTower))?.modelId ?? '',
      name: 'Kitten Mini 0.6',
      variant: '0.6',
      nozzleDiameters: [0.6],
    });
    const socks = await farm.addPrinter('Aardvark Socks', { profileId: other.id });
    const tiger = await farm.addPrinter('Tiger');
    const body = (await send('GET', `/api/plates/${plate.id}/printers`, operator)).json();
    expect(body.versionId).toBe(plate.versionId);
    const names = body.printers.map((printer: { name: string }) => printer.name);
    expect(names.indexOf('Tiger')).toBeLessThan(names.indexOf('Aardvark Socks'));
    const away = body.printers.find((printer: { id: string }) => printer.id === socks.id);
    expect(away.refusals).toEqual(['other_profile']);
    const free = body.printers.find((printer: { id: string }) => printer.id === tiger.id);
    expect(free).toMatchObject({ refusals: [], hurdles: [], onPrinter: false });
  });

  it('a printer of the single profile prints the plates of its copy profile, not another nozzle’s', async () => {
    const own = await farm.t.models.getProfile(farm.catTower);
    if (own === null) throw new Error('No Cat Tower profile');
    const mode = (name: string, nozzle: number) =>
      farm.t.models.createProfile({
        modelId: own.modelId,
        name,
        variant: String(nozzle),
        nozzleDiameters: own.nozzleDiameters.map(() => nozzle),
        mode: 'copy',
      });
    const copy = await farm.t.models.createProfile({
      modelId: own.modelId,
      name: 'Cat Tower COPY MODE',
      variant: own.variant,
      nozzleDiameters: own.nozzleDiameters,
      mode: 'copy',
    });
    const wide = await mode('Cat Tower COPY MODE 0.9', 0.9);
    const mice = await farm.t.plates.create({
      name: 'Laser mice, copy',
      printerProfileId: copy.id,
      requiredTags: [],
    });
    const far = await farm.t.plates.create({
      name: 'Laser mice, copy 0.9',
      printerProfileId: wide.id,
      requiredTags: [],
    });
    const tiger = await farm.addPrinter('Tiger copies');
    const refusalsOf = async (plateId: string) =>
      (await send('GET', `/api/plates/${plateId}/printers`, operator))
        .json()
        .printers.find((printer: { id: string }) => printer.id === tiger.id).refusals;
    expect(await refusalsOf(mice.id)).toEqual(['not_printable']);
    expect(await refusalsOf(far.id)).toEqual(['other_profile']);
  });

  it('a printer that needs a check is listed with the check, after those ready now', async () => {
    const needy = await farm.addPrinter('Aaron');
    await farm.t.farm.latchNeedsCheck(needy.id, 'preheat_timeout');
    await until('the check', () => farm.t.farm.view(needy.id)?.needsCheck !== null);
    const body = (await send('GET', `/api/plates/${plate.id}/printers`, operator)).json();
    const listed = body.printers.find((printer: { id: string }) => printer.id === needy.id);
    expect(listed).toMatchObject({ refusals: [], hurdles: ['needs_check'] });
    const ready = body.printers.findIndex(
      (printer: { hurdles: string[]; refusals: string[] }) =>
        printer.hurdles.length === 0 && printer.refusals.length === 0,
    );
    expect(ready).toBeLessThan(body.printers.indexOf(listed));
    await farm.t.farm.clearNeedsCheck([needy.id], { userId: null, via: 'web' });
  });

  it('an unknown plate is a 404', async () => {
    const missing = '00000000-0000-4000-8000-000000000000';
    expect((await send('GET', `/api/plates/${missing}/printers`, operator)).statusCode).toBe(404);
  });
});
