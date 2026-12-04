import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { type PrinterAdapter, PrinterUploadError, rectangleBed } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PrinterFileLookupError,
  PrinterFileService,
  VersionFileDamagedError,
} from './printer-files.ts';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let other: MoonrakerSim;
let catTower: string;
let handle: string;
let pla: string;
let luna: string;
let tiger: string;
let service: PrinterFileService;

const NEVER = new AbortController().signal;

function fixture(name: string): Buffer {
  return readFileSync(new URL(`../../core/src/printing/fixtures/${name}`, import.meta.url));
}

const WAND = fixture('orca-wand-handles-one-slot.gcode');

async function until(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function simpleVersion() {
  return {
    yields: { [handle]: 4 },
    slots: [{ slot: 0, filamentProfileId: pla, grams: 41.3 }],
  };
}

/** A plate with one version whose marked file holds `bytes`. */
async function versionOf(name: string, bytes: Buffer, plateId?: string) {
  const stored = await t.files.put(Readable.from([bytes]), GCODE_KIND);
  const plate =
    plateId === undefined
      ? await t.plates.create({ name, printerProfileId: catTower, requiredTags: [] })
      : await t.plates.get(plateId);
  if (plate === null) throw new Error('No plate');
  const version = await t.plates.addVersion(plate.id, simpleVersion());
  await t.database.db.transaction().execute(async (trx) => {
    await t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
  });
  return { plateId: plate.id, versionId: version.id, sha256: stored.sha256 };
}

/** A one-off upload whose file holds `bytes`. */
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
  return { uploadId: created.id, sha256: stored.sha256 };
}

function createService(
  overrides: Partial<ConstructorParameters<typeof PrinterFileService>[0]> = {},
) {
  return new PrinterFileService({
    ...t,
    adapters: (id) => t.farm.adapter(id),
    ...overrides,
  });
}

beforeAll(async () => {
  t = await createTestApp();
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  other = await MoonrakerSim.start({ apiKey: 'cat-key' });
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
  const add = async (name: string, baseUrl: string) => {
    const printer = await t.printers.create({
      name,
      adapter: 'moonraker',
      baseUrl,
      apiKey: 'cat-key',
      profileId: catTower,
    });
    await t.farm.reload(printer.id);
    await until(`${name} online`, () => t.farm.view(printer.id)?.snapshot.connection === 'online');
    return printer.id;
  };
  luna = await add('Luna', sim.url);
  tiger = await add('Tiger', other.url);
  service = createService();
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
  await other?.stop();
});

describe('PrinterFileService', () => {
  it('puts the marked file on the printer and records it', async () => {
    const { versionId, plateId, sha256 } = await versionOf('Laser mouse #2 "ears" 50%', WAND);
    const placed = await service.ensure(luna, versionId, NEVER);
    expect(placed).toEqual({ path: 'Laser mouse #2 "ears" 50%.gcode', uploaded: true });
    expect(sim.files.get(placed.path)).toEqual(new Uint8Array(WAND));
    expect(await t.printerFiles.forPrinter(luna)).toContainEqual(
      expect.objectContaining({
        path: placed.path,
        versionId,
        plateId,
        sha256,
        origin: 'uploaded',
      }),
    );
    expect(await service.ensure(luna, versionId, NEVER)).toEqual({
      path: placed.path,
      uploaded: false,
    });
  });

  it("a person's file at the path", async () => {
    sim.files.put('Personal wand.gcode', new Uint8Array([1, 2, 3]));
    const { versionId } = await versionOf('Personal wand', WAND);
    const placed = await service.ensure(luna, versionId, NEVER);
    expect(placed.path).toMatch(/^Personal wand v\d+\.gcode$/);
    expect(sim.files.get('Personal wand.gcode')).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("the manager's own older file", async () => {
    const first = await versionOf('Older wand', WAND);
    await service.ensure(luna, first.versionId, NEVER);
    const newer = Buffer.concat([WAND, Buffer.from('; newer\n')]);
    const second = await versionOf('Older wand', newer, first.plateId);
    const placed = await service.ensure(luna, second.versionId, NEVER);
    expect(placed).toEqual({ path: 'Older wand.gcode', uploaded: true });
    expect(sim.files.get('Older wand.gcode')).toEqual(new Uint8Array(newer));
  });

  it('the printing file', async () => {
    const first = await versionOf('Busy wand', WAND);
    await service.ensure(luna, first.versionId, NEVER);
    sim.setStatus({ print_stats: { state: 'printing', filename: 'Busy wand.gcode' } });
    sim.files.inUse = 'Busy wand.gcode';
    await until('printing', () => t.farm.view(luna)?.state === 'printing');
    const newer = Buffer.concat([WAND, Buffer.from('; busy\n')]);
    const second = await versionOf('Busy wand', newer, first.plateId);
    const placed = await service.ensure(luna, second.versionId, NEVER);
    expect(placed.path).toBe('Busy wand v2.gcode');
    expect(sim.files.get('Busy wand.gcode')).toEqual(new Uint8Array(WAND));
    sim.setStatus({ print_stats: { state: 'standby', filename: '' } });
    sim.files.inUse = null;
    await until('idle', () => t.farm.view(luna)?.state !== 'printing');
  });

  it('two uploads at once with concurrency 1 run one after the other', async () => {
    await t.settings.setFarm({ printerUploadConcurrency: 1 }, t.clock.now());
    const a = await versionOf('Queue wand A', Buffer.concat([WAND, Buffer.from('; a\n')]));
    const b = await versionOf('Queue wand B', Buffer.concat([WAND, Buffer.from('; b\n')]));
    const release = sim.files.holdUploads();
    const before = sim.httpRequests.length;
    const both = Promise.all([
      service.ensure(luna, a.versionId, NEVER),
      service.ensure(luna, b.versionId, NEVER),
    ]);
    await until('the first upload', () => sim.httpRequests.length > before);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(sim.httpRequests.slice(before)).toEqual(['POST /server/files/upload']);
    release();
    await both;
    expect(sim.files.get('Queue wand A.gcode')).not.toBeNull();
    expect(sim.files.get('Queue wand B.gcode')).not.toBeNull();
    await t.settings.setFarm({ printerUploadConcurrency: 2 }, t.clock.now());
  });

  it('one printer takes one upload at a time, whatever the farm allows', async () => {
    const plate = await versionOf('Lone wand', Buffer.concat([WAND, Buffer.from('; lone\n')]));
    const release = sim.files.holdUploads();
    const before = sim.httpRequests.length;
    // The app's own service, which also keeps the farm's service files on the printer.
    const files = t.printerFileService;
    const both = Promise.all([
      files.ensure(luna, plate.versionId, NEVER),
      files.putServiceFile(luna, {
        action: 'repair',
        name: 'Lone repair.gcode',
        bytes: new TextEncoder().encode('G28\n'),
      }),
    ]);
    await until('the first upload', () => sim.httpRequests.length > before);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(sim.httpRequests.slice(before)).toEqual(['POST /server/files/upload']);
    release();
    await both;
    expect(sim.files.get('Lone wand.gcode')).not.toBeNull();
    expect(sim.files.get('Lone repair.gcode')).not.toBeNull();
  });

  it('two printers take their uploads at the same time', async () => {
    const plate = await versionOf('Twin wand', Buffer.concat([WAND, Buffer.from('; twin\n')]));
    const releases = [sim.files.holdUploads(), other.files.holdUploads()];
    const both = Promise.all([
      service.ensure(luna, plate.versionId, NEVER),
      service.ensure(tiger, plate.versionId, NEVER),
    ]);
    await until('both uploads', () => sim.files.uploading === 1 && other.files.uploading === 1);
    for (const release of releases) release();
    await both;
  });

  it('a plate file the printer stored with other bytes is sent again', async () => {
    const { versionId } = await versionOf('Garbled wand', WAND);
    sim.files.garbleNextUpload();
    const placed = await service.ensure(luna, versionId, NEVER);
    expect(sim.files.get(placed.path)).toEqual(new Uint8Array(WAND));
  });

  describe('a service file the printer stored with other bytes', () => {
    const bytes = new TextEncoder().encode('; a repair file\nG4 P1000\n');
    const sha = (data: Uint8Array | null) =>
      createHash('sha256')
        .update(data ?? new Uint8Array())
        .digest('hex');
    const recorded = async (path: string) =>
      (await t.printerFiles.forPrinter(luna)).find((record) => record.path === path);

    it('is put again, and recorded once it holds the bytes sent', async () => {
      sim.files.garbleNextUpload();
      const placed = await service.putServiceFile(luna, {
        action: 'repair',
        name: 'Garbled repair.gcode',
        bytes,
      });
      expect(placed).toBe('upload');
      expect(sim.files.get('Garbled repair.gcode')).toEqual(bytes);
      expect((await recorded('Garbled repair.gcode'))?.sha256).toBe(sha(bytes));
    });

    it('is recorded with the bytes the printer holds when it stays wrong, so the next try replaces it', async () => {
      const file = { action: 'repair' as const, name: 'Twice garbled repair.gcode', bytes };
      sim.files.garbleNextUpload();
      sim.files.garbleNextUpload();
      await expect(service.putServiceFile(luna, file)).rejects.toMatchObject({ code: 'checksum' });
      const held = sim.files.get(file.name);
      expect((await recorded(file.name))?.sha256).toBe(sha(held));
      expect(await service.putServiceFile(luna, file)).toBe('upload');
      expect(sim.files.get(file.name)).toEqual(bytes);
    });
  });

  it('a checksum failure is tried again once', async () => {
    const { versionId } = await versionOf('Retry wand', WAND);
    sim.files.failChecksumOnce();
    const count = sim.files.uploads.length;
    const placed = await service.ensure(luna, versionId, NEVER);
    expect(sim.files.uploads.length).toBe(count + 2);
    expect(sim.files.get(placed.path)).toEqual(new Uint8Array(WAND));
  });

  it('a stopped upload leaves nothing, and the next start sends the whole file to the same path', async () => {
    const { versionId } = await versionOf('Stopped wand', WAND);
    const adapter = t.farm.adapter(luna) as PrinterAdapter;
    const upload = adapter.uploadGcode;
    if (upload === undefined) throw new Error('The simulator takes files');
    const stop = new AbortController();
    let wanted: string | null = null;
    const stopping = createService({
      adapters: () => ({
        ...adapter,
        gcodeDirectory: (dir: string) => adapter.gcodeDirectory?.(dir) ?? Promise.resolve([]),
        uploadGcode: (input) => {
          wanted = input.path;
          const open = async function* () {
            for await (const chunk of input.open()) {
              stop.abort(new Error('The cat stopped the upload'));
              yield chunk;
            }
          };
          return upload.call(adapter, { ...input, open });
        },
      }),
    });
    await expect(stopping.ensure(luna, versionId, stop.signal)).rejects.toThrow();
    const recorded = async () =>
      (await t.printerFiles.forPrinter(luna)).filter((record) => record.versionId === versionId);
    expect(wanted).not.toBeNull();
    expect(sim.files.get(wanted as unknown as string)).toBeNull();
    expect(await recorded()).toEqual([]);

    const placed = await service.ensure(luna, versionId, NEVER);
    expect(placed).toEqual({ path: wanted, uploaded: true });
    expect(sim.files.get(placed.path)).toEqual(new Uint8Array(WAND));
    expect((await recorded()).map((record) => record.path)).toEqual([placed.path]);
  });

  it('a second checksum failure gives up', async () => {
    const { versionId } = await versionOf('Broken wand', WAND);
    const adapter = t.farm.adapter(luna) as PrinterAdapter;
    let tries = 0;
    const failing = createService({
      adapters: () => ({
        ...adapter,
        gcodeDirectory: (dir: string) => adapter.gcodeDirectory?.(dir) ?? Promise.resolve([]),
        uploadGcode: async () => {
          tries += 1;
          throw new PrinterUploadError('checksum', 'other bytes');
        },
      }),
    });
    await expect(failing.ensure(luna, versionId, NEVER)).rejects.toMatchObject({
      code: 'checksum',
    });
    expect(tries).toBe(2);
  });

  it('a damaged file stops the upload with file_damaged and is not retried', async () => {
    const { versionId, sha256 } = await versionOf('Chewed wand', WAND);
    const path = t.disk.blobPath(sha256);
    const onDisk = readFileSync(path);
    onDisk[onDisk.length >> 1] = (onDisk[onDisk.length >> 1] ?? 0) ^ 0xff;
    writeFileSync(path, onDisk);
    const count = sim.files.uploads.length;
    await expect(service.ensure(luna, versionId, NEVER)).rejects.toBeInstanceOf(
      VersionFileDamagedError,
    );
    expect(sim.files.uploads.length).toBe(count);
    expect(sim.files.get('Chewed wand.gcode')).toBeNull();
  });

  it('previews the path of a printer with ASCII names and its own prefix', async () => {
    await t.settings.setOverrides(
      'printer',
      luna,
      { printerFileNamesUtf8: 'off', printerPathPrefix: 'farm' },
      t.clock.now(),
    );
    const { versionId } = await versionOf('Котяча вудка', WAND);
    expect(await service.previewPath(luna, versionId)).toBe('farm/Kotiacha vudka.gcode');
    expect(await service.previewPath(tiger, versionId)).toBe('Котяча вудка.gcode');
    await t.settings.setOverrides(
      'printer',
      luna,
      { printerFileNamesUtf8: null, printerPathPrefix: null },
      t.clock.now(),
    );
  });

  describe('a one-off file', () => {
    it('goes to the one-off folder, is recorded with its upload and is there next time', async () => {
      const { uploadId, sha256 } = await oneOffOf('Keychain cat.gcode', WAND);
      const placed = await service.ensureUpload(luna, uploadId, NEVER);
      expect(placed).toEqual({ path: 'One-off/Keychain cat.gcode', uploaded: true });
      expect(sim.files.get(placed.path)).toEqual(new Uint8Array(WAND));
      expect(await t.printerFiles.forPrinter(luna)).toContainEqual(
        expect.objectContaining({
          path: placed.path,
          versionId: null,
          plateId: null,
          uploadId,
          sha256,
          origin: 'uploaded',
        }),
      );
      const before = sim.files.uploads.length;
      expect(await service.ensureUpload(luna, uploadId, NEVER)).toEqual({
        path: placed.path,
        uploaded: false,
      });
      expect(sim.files.uploads.length).toBe(before);
    });

    it("never overwrites a person's file at the name", async () => {
      sim.files.put('One-off/Personal cat.gcode', new Uint8Array([1, 2, 3]));
      const { uploadId, sha256 } = await oneOffOf('Personal cat.gcode', WAND);
      const placed = await service.ensureUpload(luna, uploadId, NEVER);
      expect(placed.path).toBe(`One-off/Personal cat-${sha256.slice(0, 8)}.gcode`);
      expect(sim.files.get('One-off/Personal cat.gcode')).toEqual(new Uint8Array([1, 2, 3]));
    });

    it('two uploads of one name keep two files', async () => {
      const first = await oneOffOf('Twin cat.gcode', Buffer.concat([WAND, Buffer.from('; 1\n')]));
      const second = await oneOffOf('Twin cat.gcode', Buffer.concat([WAND, Buffer.from('; 2\n')]));
      const a = await service.ensureUpload(luna, first.uploadId, NEVER);
      const b = await service.ensureUpload(luna, second.uploadId, NEVER);
      expect(a.path).toBe('One-off/Twin cat.gcode');
      expect(b.path).toBe(`One-off/Twin cat-${second.sha256.slice(0, 8)}.gcode`);
      expect(sim.files.get(a.path)).not.toEqual(sim.files.get(b.path));
    });

    it("takes the folder's name from the settings and the printer's prefix and ASCII names", async () => {
      await t.settings.setFarm({ oneOffFolderName: 'Разове' }, t.clock.now());
      await t.settings.setOverrides(
        'printer',
        luna,
        { printerFileNamesUtf8: 'off', printerPathPrefix: 'farm' },
        t.clock.now(),
      );
      const { uploadId } = await oneOffOf('Котяча вудка.gcode', WAND);
      const placed = await service.ensureUpload(luna, uploadId, NEVER);
      expect(placed.path).toBe('farm/Razove/Kotiacha vudka.gcode');
      expect(sim.files.get(placed.path)).not.toBeNull();
      await t.settings.setOverrides(
        'printer',
        luna,
        { printerFileNamesUtf8: null, printerPathPrefix: null },
        t.clock.now(),
      );
      await t.settings.setFarm({ oneOffFolderName: 'One-off' }, t.clock.now());
    });

    it('is sent again when the printer no longer has it', async () => {
      const { uploadId } = await oneOffOf('Lost cat.gcode', WAND);
      const placed = await service.ensureUpload(luna, uploadId, NEVER);
      sim.files.delete(placed.path);
      expect(await service.ensureUpload(luna, uploadId, NEVER)).toEqual({
        path: placed.path,
        uploaded: true,
      });
    });

    it('an unknown upload is refused', async () => {
      await expect(
        service.ensureUpload(luna, '00000000-0000-4000-8000-000000000000', NEVER),
      ).rejects.toBeInstanceOf(PrinterFileLookupError);
    });
  });

  function exposedGc(): (() => void) | null {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc');
    return typeof gc === 'function' ? gc : null;
  }

  const gc = exposedGc();
  it.skipIf(gc === null)(
    'memory stays flat while a 400 MiB file goes to a printer',
    { timeout: 120_000 },
    async () => {
      const block = Buffer.alloc(1024 * 1024, 0x47);
      async function* big() {
        for (let i = 0; i < 400; i++) yield block;
      }
      const stored = await t.files.put(Readable.from(big()), GCODE_KIND);
      const plate = await t.plates.create({
        name: 'Big post bases',
        printerProfileId: catTower,
        requiredTags: [],
      });
      const version = await t.plates.addVersion(plate.id, simpleVersion());
      await t.database.db.transaction().execute(async (trx) => {
        await t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
      });
      let sent = 0;
      const sink: Pick<PrinterAdapter, 'gcodeDirectory' | 'uploadGcode'> = {
        gcodeDirectory: async () => [],
        uploadGcode: async ({ open, path, sizeBytes }) => {
          for await (const chunk of open()) sent += chunk.byteLength;
          return { path, sizeBytes, modifiedAt: t.clock.now() };
        },
      };
      const streaming = createService({ adapters: () => sink as PrinterAdapter });
      gc?.();
      const before = process.memoryUsage();
      let peak = 0;
      const timer = setInterval(() => {
        const now = process.memoryUsage();
        peak = Math.max(
          peak,
          now.heapUsed - before.heapUsed + (now.arrayBuffers - before.arrayBuffers),
        );
      }, 20);
      try {
        await streaming.ensure(luna, version.id, NEVER);
      } finally {
        clearInterval(timer);
      }
      expect(sent).toBe(400 * 1024 * 1024);
      // Chunks wait for the collector, so this bounds a file held whole, not the working set.
      expect(peak).toBeLessThan(128 * 1024 * 1024);
    },
  );
});
