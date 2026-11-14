import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { rectangleBed } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FilePrintingError, PrinterFileService, PrintWritesOffError } from './printer-files.ts';
import { createTestApp, SERVICE_FILES_OFF, type TestApp } from './test-app.ts';

let t: TestApp;
let whiskersSim: MoonrakerSim;
let tomSim: MoonrakerSim;
let catTower: string;
let handle: string;
let pla: string;
let whiskers: string;
let tom: string;
let felix: string;
let service: PrinterFileService;

const NEVER = new AbortController().signal;
const WAND = readFileSync(
  new URL('../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode', import.meta.url),
);

async function until(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** A plate with one version whose marked file holds `bytes`. */
async function versionOf(name: string, bytes: Buffer, plateId?: string) {
  const stored = await t.files.put(Readable.from([bytes]), GCODE_KIND);
  const plate =
    plateId === undefined
      ? await t.plates.create({ name, printerProfileId: catTower, requiredTags: [] })
      : await t.plates.get(plateId);
  if (plate === null) throw new Error('No plate');
  const version = await t.plates.addVersion(plate.id, {
    yields: { [handle]: 4 },
    slots: [{ slot: 0, filamentProfileId: pla, grams: 41.3 }],
  });
  await t.bookStore.database.transaction().execute(async (trx) => {
    await t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
  });
  return { plateId: plate.id, versionId: version.id, sha256: stored.sha256 };
}

function createService(
  overrides: Partial<ConstructorParameters<typeof PrinterFileService>[0]> = {},
) {
  return new PrinterFileService({
    ...t,
    adapters: (id) => t.farm.adapter(id),
    writesAllowed: async () => true,
    ...overrides,
  });
}

/** Makes Whiskers report a print of `path`; its own Moonraker alone would know of it. */
async function printOnWhiskers(path: string): Promise<void> {
  whiskersSim.setStatus({ print_stats: { state: 'printing', filename: path } });
  await until('printing', () => t.farm.view(whiskers)?.state === 'printing');
  // The run of a print the manager did not start comes a moment after the printer shows it. Until
  // it is there, "no open run" in stopOnWhiskers says nothing, and the run would open after it.
  await until('its run', async () => (await t.runs.open(whiskers))?.path === path);
}

async function stopOnWhiskers(): Promise<void> {
  whiskersSim.setStatus({ print_stats: { state: 'standby', filename: '' } });
  await until('idle', () => t.farm.view(whiskers)?.state !== 'printing');
  await until('its run to end', async () => (await t.runs.open(whiskers)) === null);
}

beforeAll(async () => {
  t = await createTestApp();
  whiskersSim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  tomSim = await MoonrakerSim.start({ apiKey: 'cat-key', files: whiskersSim.files });
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const tower = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  catTower = (
    await t.models.createProfile({
      modelId: tower.id,
      name: 'Cat Tower 0.4',
      variant: '0.4',
      nozzleDiameters: [0.4],
    })
  ).id;
  handle = (await t.parts.create('Wand handle')).id;
  pla = (
    await t.colours.createProfile({
      name: 'Cat PLA Black',
      printerProfileId: catTower,
      material: 'PLA',
    })
  ).id;
  // The service files stay off: they would go up to the shared folder beside the test's own files
  // while the tests count its uploads, and drawing them slows the start on a loaded machine.
  await t.settings.setFarm({ printerPathTemplate: '{plate}', ...SERVICE_FILES_OFF }, t.clock.now());
  const add = async (name: string, baseUrl: string) => {
    const printer = await t.printers.create({
      name,
      adapter: 'moonraker',
      baseUrl,
      apiKey: 'cat-key',
      profileId: catTower,
    });
    await t.farm.reload(printer.id);
    return printer.id;
  };
  whiskers = await add('Whiskers', whiskersSim.url);
  tom = await add('Tom', tomSim.url);
  // Nothing listens at this address, so Felix never answers.
  felix = await add('Felix', 'http://127.0.0.1:9');
  await until('online', () =>
    [whiskers, tom].every((id) => t.farm.view(id)?.snapshot.connection === 'online'),
  );
  await t.printers.update(tom, { filesFromPrinterId: whiskers });
  await t.printers.update(felix, { filesFromPrinterId: whiskers });
  service = createService();
  // A whole test server and three printers: building the server alone compiles every route's
  // schemas, about two seconds of CPU, and several times that on a loaded machine.
}, 30_000);

afterAll(async () => {
  await t?.close();
  await tomSim?.stop();
  await whiskersSim?.stop();
});

describe('a folder two printers share', () => {
  it('a file sent through one printer is there for the others', async () => {
    const { versionId } = await versionOf('Once wand', WAND);
    const placed = await service.ensure(tom, versionId, NEVER);
    expect(placed).toEqual({ path: 'Once wand.gcode', uploaded: true });
    expect(await service.ensure(whiskers, versionId, NEVER)).toEqual({
      path: 'Once wand.gcode',
      uploaded: false,
    });
    expect(whiskersSim.files.get('Once wand v1.gcode')).toBeNull();
  });

  it('two printers asking for one file at once send it once', async () => {
    const { versionId } = await versionOf('Twin wand', WAND);
    const count = whiskersSim.files.uploads.length;
    const placed = await Promise.all([
      service.ensure(tom, versionId, NEVER),
      service.ensure(whiskers, versionId, NEVER),
    ]);
    expect(placed.map((one) => one.path)).toEqual(['Twin wand.gcode', 'Twin wand.gcode']);
    expect(whiskersSim.files.uploads.length).toBe(count + 1);
  });

  it('every printer of the folder gets the path of the owner', async () => {
    const { versionId } = await versionOf('Prefix wand', WAND);
    await t.settings.setOverrides('printer', tom, { printerPathPrefix: 'tom' }, t.clock.now());
    await t.settings.setOverrides(
      'printer',
      whiskers,
      { printerPathPrefix: 'farm' },
      t.clock.now(),
    );
    expect(await service.previewPath(tom, versionId)).toBe('farm/Prefix wand.gcode');
    await t.settings.setOverrides('printer', tom, { printerPathPrefix: null }, t.clock.now());
    await t.settings.setOverrides('printer', whiskers, { printerPathPrefix: null }, t.clock.now());
  });

  it('the path preview says that the folder is shared', async () => {
    const { versionId } = await versionOf('Preview wand', WAND);
    await t.createUser('socks', 'meow-meow', ['viewer']);
    const answer = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${tom}/printer-path?versionId=${versionId}`,
      cookies: { pb_session: await t.login('socks', 'meow-meow') },
    });
    expect(answer.json()).toMatchObject({
      path: 'Preview wand.gcode',
      sharedFolder: { owner: { name: 'Whiskers' } },
    });
  });

  it('each printer lists the shared folder and says who shares it', async () => {
    const { versionId } = await versionOf('Listed wand', WAND);
    await service.ensure(whiskers, versionId, NEVER);
    const listed = await service.folder(tom, '');
    expect(listed.files.find((file) => file.name === 'Listed wand.gcode')?.recorded).toMatchObject({
      versionId,
    });
    const shared = {
      owner: { id: whiskers, name: 'Whiskers' },
      sharers: [
        { id: felix, name: 'Felix' },
        { id: tom, name: 'Tom' },
      ],
    };
    expect(listed.sharedFolder).toEqual(shared);
    expect(await service.sharedFolder(whiskers)).toEqual(shared);
  });

  it('a printer that does not answer sends the file through one that does', async () => {
    const { versionId } = await versionOf('Detour wand', WAND);
    const placed = await service.ensure(felix, versionId, NEVER);
    expect(placed.uploaded).toBe(true);
    expect(whiskersSim.files.get(placed.path)).toEqual(new Uint8Array(WAND));
    expect((await service.folder(felix, '')).files.map((file) => file.name)).toContain(
      'Detour wand.gcode',
    );
  });

  it('a file imported while its printer does not answer is recorded through another', async () => {
    const { versionId, sha256 } = await versionOf('Adopted wand', WAND);
    whiskersSim.files.put('Adopted wand.gcode', new Uint8Array(WAND));
    await service.adopt({ printerId: felix, path: 'Adopted wand.gcode', versionId, sha256 });
    expect((await t.printerFiles.paths(whiskers)).has('Adopted wand.gcode')).toBe(true);
  });

  it('the detour takes no printer this server may not write to', async () => {
    const { versionId } = await versionOf('Guarded detour wand', WAND);
    const guarded = createService({ writesAllowed: async (id) => id === felix });
    await expect(guarded.ensure(felix, versionId, NEVER)).rejects.toThrow();
    expect(whiskersSim.files.get('Guarded detour wand.gcode')).toBeNull();
  });

  it('a printer this server may not write to gets nothing, whoever else shares the folder', async () => {
    const { versionId } = await versionOf('Forbidden wand', WAND);
    const guarded = createService({ writesAllowed: async (id) => id === whiskers });
    await expect(guarded.ensure(tom, versionId, NEVER)).rejects.toBeInstanceOf(PrintWritesOffError);
    expect(whiskersSim.files.get('Forbidden wand.gcode')).toBeNull();
  });

  it('a new version goes beside a file another printer of the folder prints', async () => {
    const first = await versionOf('Busy wand', WAND);
    await service.ensure(whiskers, first.versionId, NEVER);
    await printOnWhiskers('Busy wand.gcode');
    const newer = Buffer.concat([WAND, Buffer.from('; busy\n')]);
    const second = await versionOf('Busy wand', newer, first.plateId);
    const placed = await service.ensure(tom, second.versionId, NEVER);
    expect(placed.path).toBe('Busy wand v2.gcode');
    expect(whiskersSim.files.get('Busy wand.gcode')).toEqual(new Uint8Array(WAND));
    await stopOnWhiskers();
  });

  it('a new version goes beside a file another printer is about to print', async () => {
    const first = await versionOf('Heating wand', WAND);
    const { path } = await service.ensure(whiskers, first.versionId, NEVER);
    const run = await t.runs.create({
      printerId: whiskers,
      printerName: 'Whiskers',
      versionId: first.versionId,
      source: 'manager',
      startedBy: null,
      path,
      state: 'preheating',
      yields: {},
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: t.clock.now(),
    });
    const newer = Buffer.concat([WAND, Buffer.from('; heating\n')]);
    const second = await versionOf('Heating wand', newer, first.plateId);
    const placed = await service.ensure(tom, second.versionId, NEVER);
    expect(placed.path).toBe('Heating wand v2.gcode');
    await t.runs.setState(run.id, 'ended', t.clock.now(), { outcome: 'cancelled' });
  });

  it('a file another printer of the folder prints neither moves nor copies', async () => {
    const { versionId } = await versionOf('Stuck wand', WAND);
    const { path } = await service.ensure(whiskers, versionId, NEVER);
    const record = (await t.printerFiles.forPrinter(tom)).find((file) => file.path === path);
    if (record === undefined) throw new Error('No record');
    await t.printerFiles.record(tom, { ...record, origin: 'adopted' }, t.clock.now());
    await t.settings.setFarm({ printerPathTemplate: 'moved/{plate}' }, t.clock.now());
    await printOnWhiskers(path);
    await expect(service.move(tom, path)).rejects.toBeInstanceOf(FilePrintingError);
    await expect(service.copy(tom, path, NEVER)).rejects.toBeInstanceOf(FilePrintingError);
    await stopOnWhiskers();
    expect(await service.move(tom, path)).toEqual({ path: 'moved/Stuck wand.gcode' });
    expect((await t.printerFiles.paths(whiskers)).has('moved/Stuck wand.gcode')).toBe(true);
    await t.settings.setFarm({ printerPathTemplate: '{plate}' }, t.clock.now());
  });
});
