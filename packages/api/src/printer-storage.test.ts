import { Readable } from 'node:stream';
import { type Reservation, rectangleBed } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PrinterFileService } from './printer-files.ts';
import { PrinterStorage, sweepPrinterStorage } from './printer-storage.ts';
import { createTestApp, type TestApp } from './test-app.ts';

const MiB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
const NEVER = new AbortController().signal;

let t: TestApp;
let catTower: string;
let handle: string;
let pla: string;
const sims: MoonrakerSim[] = [];

async function until(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** A file of `mib` MiB whose bytes differ by `tag`. */
function gcode(mib: number, tag: string): Buffer {
  const bytes = Buffer.alloc(mib * MiB, 0x3b);
  bytes.write(`; ${tag}\n`);
  return bytes;
}

/** A plate with one version whose marked file holds `bytes`. */
async function versionOf(name: string, bytes: Buffer) {
  const stored = await t.files.put(Readable.from([bytes]), GCODE_KIND);
  const plate = await t.plates.create({ name, printerProfileId: catTower, requiredTags: [] });
  const version = await t.plates.addVersion(plate.id, {
    yields: { [handle]: 4 },
    slots: [{ slot: 0, filamentProfileId: pla, grams: 41.3 }],
  });
  await t.bookStore.database.transaction().execute(async (trx) => {
    await t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
  });
  return { plateId: plate.id, versionId: version.id };
}

/** A printer on a simulator with a disk of `totalMiB`, `otherMiB` of it taken by other things. */
async function printerWithDisk(name: string, totalMiB: number, otherMiB: number) {
  const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sims.push(sim);
  sim.files.setDiskSize(totalMiB * MiB, otherMiB * MiB);
  const printer = await t.printers.create({
    name,
    adapter: 'moonraker',
    baseUrl: sim.url,
    apiKey: 'cat-key',
    profileId: catTower,
  });
  await t.farm.reload(printer.id);
  await until(`${name} online`, () => t.farm.view(printer.id)?.snapshot.connection === 'online');
  // Coming online puts the farm's service files on the printer, which keeps space free first; let
  // that finish now, or it would clean up at a moment of its own in the middle of a test.
  await t.serviceFiles.sync(printer.id);
  return { id: printer.id, sim };
}

function setup(
  options: {
    queued?: Set<string>;
    reservations?: Array<Pick<Reservation, 'printerId' | 'versionId'>>;
    writesAllowed?: (printerId: string) => Promise<boolean>;
  } = {},
) {
  const errors: unknown[] = [];
  const storage = new PrinterStorage({
    ...t,
    reservations: { list: async () => (options.reservations ?? []) as Reservation[] },
    queuedVersions: async () => options.queued ?? new Set(),
    onError: (error) => errors.push(error),
  });
  const service = new PrinterFileService({
    ...t,
    adapters: (id) => t.farm.adapter(id),
    writesAllowed: options.writesAllowed ?? (async () => true),
    storage,
  });
  return { service, errors };
}

async function deletions(printerId: string) {
  const entries = await t.printerLog.list(printerId, { limit: 50 });
  return entries
    .filter((entry) => entry.condition === 'file_deleted')
    .map((entry) => ({ path: entry.subject, whose: entry.message, freeBefore: entry.value }));
}

beforeAll(async () => {
  t = await createTestApp();
  t.clock.set(new Date('2026-11-15T09:00:00Z'));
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
  await t.settings.setFarm({ printerPathTemplate: '{plate}' }, t.clock.now());
});

afterEach(async () => {
  await t.settings.setFarm(
    { printerKeepFreeMiB: 0, printerKeepFreePct: 0, printerDeleteOthersFiles: 'off' },
    t.clock.now(),
  );
});

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

describe('keeping space free on a printer', () => {
  it('an upload that would leave less than the target deletes the oldest own file first', async () => {
    const mittens = await printerWithDisk('Mittens', 8, 2);
    const { service } = setup();
    const first = await versionOf('Wand handles A', gcode(2, 'a'));
    const second = await versionOf('Wand handles B', gcode(2, 'b'));
    await service.ensure(mittens.id, first.versionId, NEVER);
    t.clock.advance(60 * 60 * 1000);
    await service.ensure(mittens.id, second.versionId, NEVER);
    t.clock.advance(3 * DAY);
    await t.settings.setOverrides('printer', mittens.id, { printerKeepFreeMiB: 2 }, t.clock.now());
    const third = await versionOf('Laser mouse shell', gcode(1, 'c'));
    const freeBefore = mittens.sim.files.disk()?.free;
    await service.ensure(mittens.id, third.versionId, NEVER);
    expect(mittens.sim.files.get('Wand handles A.gcode')).toBeNull();
    expect(mittens.sim.files.get('Wand handles B.gcode')).not.toBeNull();
    expect(mittens.sim.files.get('Laser mouse shell.gcode')).not.toBeNull();
    const paths = (await t.printerFiles.forPrinter(mittens.id)).map((record) => record.path);
    expect(paths).not.toContain('Wand handles A.gcode');
    expect(await deletions(mittens.id)).toEqual([
      { path: 'Wand handles A.gcode', whose: 'own', freeBefore },
    ]);
  });

  describe('a one-off file', () => {
    async function oneOffOf(name: string, bytes: Buffer) {
      const stored = await t.files.put(Readable.from([bytes]), GCODE_KIND);
      const created = await t.uploads.create({
        originalName: name,
        source: 'browser',
        sentBy: null,
        slicerEndpointId: null,
        sha256: stored.sha256,
        thumbnailSha256: null,
        printRequested: false,
        analysis: {} as never,
        proposal: {} as never,
        reasons: [],
      });
      await t.uploads.makeOneOff(created.id, null);
      return created.id;
    }

    it('is a file of the farm: it goes oldest first, as an uploaded file does', async () => {
      const mittens = await printerWithDisk('Mittens one-off', 8, 2);
      const { service } = setup();
      const keychain = await oneOffOf('Keychain cat.gcode', gcode(2, 'k'));
      await service.ensureUpload(mittens.id, keychain, NEVER);
      t.clock.advance(3 * DAY);
      await t.settings.setFarm({ printerKeepFreeMiB: 5 }, t.clock.now());
      const freeBefore = mittens.sim.files.disk()?.free;
      await service.keepFree(mittens.id);
      expect(mittens.sim.files.get('One-off/Keychain cat.gcode')).toBeNull();
      expect(
        (await t.printerFiles.forPrinter(mittens.id)).map((record) => record.path),
      ).not.toContain('One-off/Keychain cat.gcode');
      expect(await deletions(mittens.id)).toEqual([
        { path: 'One-off/Keychain cat.gcode', whose: 'own', freeBefore },
      ]);
    });

    it('stays while a run of its upload is open', async () => {
      const socks = await printerWithDisk('Socks one-off', 8, 2);
      const { service } = setup();
      const keychain = await oneOffOf('Laser mouse.gcode', gcode(2, 'm'));
      await service.ensureUpload(socks.id, keychain, NEVER);
      // The run names no path, so only its upload keeps the file.
      const run = await t.runs.create({
        printerId: socks.id,
        printerName: 'Socks one-off',
        versionId: null,
        uploadId: keychain,
        source: 'manager',
        startedBy: null,
        path: null,
        state: 'printing',
        yields: {},
        allocation: [],
        slots: [],
        overrides: { block: null, overBudget: false },
        at: t.clock.now(),
      });
      t.clock.advance(3 * DAY);
      await t.settings.setFarm({ printerKeepFreeMiB: 5 }, t.clock.now());
      expect(await service.keepFree(socks.id)).toBe(0);
      expect(socks.sim.files.get('One-off/Laser mouse.gcode')).not.toBeNull();
      await t.runs.setState(run.id, 'ended', t.clock.now(), { outcome: 'complete' });
      t.clock.advance(3 * DAY);
      expect(await service.keepFree(socks.id)).toBe(1);
      expect(socks.sim.files.get('One-off/Laser mouse.gcode')).toBeNull();
    });
  });

  it('deletes nothing while it is off, and the upload goes ahead', async () => {
    const socks = await printerWithDisk('Socks', 6, 2);
    const { service } = setup();
    const old = await versionOf('Old scratching post', gcode(2, 'old'));
    await service.ensure(socks.id, old.versionId, NEVER);
    t.clock.advance(3 * DAY);
    const next = await versionOf('Next scratching post', gcode(1, 'next'));
    await service.ensure(socks.id, next.versionId, NEVER);
    expect(socks.sim.files.get('Old scratching post.gcode')).not.toBeNull();
    expect(await deletions(socks.id)).toEqual([]);
  });

  it('keeps the printing, reserved, queued and recent files and a person’s file', async () => {
    const tiger = await printerWithDisk('Tiger', 12, 2);
    const printing = await versionOf('Printing wand', gcode(1, 'p'));
    const reserved = await versionOf('Reserved wand', gcode(1, 'r'));
    const queued = await versionOf('Queued wand', gcode(1, 'q'));
    const spare = await versionOf('Spare wand', gcode(1, 's'));
    const { service } = setup({
      queued: new Set([queued.versionId]),
      reservations: [{ printerId: tiger.id, versionId: reserved.versionId }],
    });
    for (const version of [printing, reserved, queued, spare]) {
      await service.ensure(tiger.id, version.versionId, NEVER);
    }
    tiger.sim.files.put('Person’s mouse.gcode', new Uint8Array(MiB), 1_790_000_000);
    t.clock.advance(3 * DAY);
    const recent = await versionOf('Recent wand', gcode(1, 'n'));
    await service.ensure(tiger.id, recent.versionId, NEVER);
    tiger.sim.setStatus({ print_stats: { state: 'printing', filename: 'Printing wand.gcode' } });
    tiger.sim.files.inUse = 'Printing wand.gcode';
    await until('printing', () => t.farm.view(tiger.id)?.state === 'printing');
    // 2 MiB of other things and 6 files of about 1 MiB leave less than 4 MiB free.
    await t.settings.setFarm({ printerKeepFreeMiB: 10 }, t.clock.now());
    const freeBefore = tiger.sim.files.disk()?.free;
    await service.keepFree(tiger.id);
    expect(await deletions(tiger.id)).toEqual([
      { path: 'Spare wand.gcode', whose: 'own', freeBefore },
    ]);
    await t.settings.setFarm({ printerDeleteOthersFiles: 'on' }, t.clock.now());
    // Entries of one moment come back in no set order.
    t.clock.advance(60_000);
    const freeAfterFirst = tiger.sim.files.disk()?.free;
    await service.keepFree(tiger.id);
    expect(tiger.sim.files.get('Person’s mouse.gcode')).toBeNull();
    expect((await deletions(tiger.id))[0]).toEqual({
      path: 'Person’s mouse.gcode',
      whose: 'others',
      freeBefore: freeAfterFirst,
    });
    for (const kept of ['Printing', 'Reserved', 'Queued', 'Recent']) {
      expect(tiger.sim.files.get(`${kept} wand.gcode`), kept).not.toBeNull();
    }
    tiger.sim.setStatus({ print_stats: { state: 'standby', filename: '' } });
    tiger.sim.files.inUse = null;
  });

  it('a printer this server may not write to is not touched', async () => {
    const luna = await printerWithDisk('Luna', 4, 3);
    luna.sim.files.put('Person’s wand.gcode', new Uint8Array(MiB / 2), 1_790_000_000);
    await t.settings.setFarm(
      { printerKeepFreeMiB: 2, printerDeleteOthersFiles: 'on' },
      t.clock.now(),
    );
    const { service } = setup({ writesAllowed: async () => false });
    await service.keepFree(luna.id);
    expect(luna.sim.files.get('Person’s wand.gcode')).not.toBeNull();
  });

  it('a percentage of the storage counts when it is the larger target', async () => {
    const ginger = await printerWithDisk('Ginger', 10, 2);
    ginger.sim.files.put('Old laser mouse.gcode', new Uint8Array(2 * MiB), 1_790_000_000);
    ginger.sim.files.put('Older laser mouse.gcode', new Uint8Array(2 * MiB), 1_789_000_000);
    await t.settings.setFarm(
      { printerKeepFreeMiB: 1, printerKeepFreePct: 50, printerDeleteOthersFiles: 'on' },
      t.clock.now(),
    );
    const { service } = setup();
    await service.keepFree(ginger.id);
    expect(ginger.sim.files.get('Older laser mouse.gcode')).toBeNull();
    expect(ginger.sim.files.get('Old laser mouse.gcode')).not.toBeNull();
  });

  it('the sweep asks each folder owner that answers, once', async () => {
    const owner = await printerWithDisk('Pumpkin', 4, 1);
    const sharer = await printerWithDisk('Pepper', 4, 1);
    await t.printers.update(sharer.id, { filesFromPrinterId: owner.id });
    const offline = await t.printers.create({
      name: 'Shadow',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: 'cat-key',
      profileId: catTower,
    });
    const asked: string[] = [];
    await sweepPrinterStorage({
      printers: t.printers,
      farm: t.farm,
      files: {
        keepFree: async (printerId) => {
          asked.push(printerId);
          return 0;
        },
      },
      onError: () => {},
    });
    expect(asked).toContain(owner.id);
    expect(asked).not.toContain(sharer.id);
    expect(asked).not.toContain(offline.id);
  });
});
